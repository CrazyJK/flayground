/** 라이브러리 서버의 실시간 알림. 여러 창 중 하나만 서버에 연결하고 나머지에 전달한다. */
import { useEffect, useEffectEvent } from "react";
import { libraryUrl } from "./client";
import { clearTagCache } from "./query";
import type { Actress, Flay, Studio, Tag, Video } from "./types";

/** 진행 알림. `type` 이 Batch·Notice·CURL 이 아니면 대화상자로 보일 내용이다 */
export interface LibraryMessage {
  type?: string;
  message?: string;
  [key: string]: unknown;
}

export type LibraryEvent =
  | { type: "FLAY"; data: Flay }
  | { type: "VIDEO"; data: Video }
  | { type: "STUDIO"; data: Studio }
  | { type: "ACTRESS"; data: Actress }
  | { type: "TAG"; data: Tag }
  | { type: "MESSAGE"; data: LibraryMessage };

const EVENT_TYPES = ["FLAY", "VIDEO", "STUDIO", "ACTRESS", "TAG", "MESSAGE"] as const;
const LOCK_NAME = "flay-library-sse-leader";
const CHANNEL_NAME = "flay-library-sse";

const listeners = new Set<(event: LibraryEvent) => void>();

function dispatch(event: LibraryEvent) {
  // 받는 쪽이 태그를 다시 부르기 전에 지난 목록을 버린다
  if (event.type === "TAG") clearTagCache();
  listeners.forEach((listener) => listener(event));
}

/**
 * 알림을 받기 시작한다. 서버 연결은 잠금을 얻은 창 하나가 맡고, 그 창이 닫히면 다른 창이 이어받는다.
 * @returns 그만 받는 함수
 */
export function connectLibraryEvents(): () => void {
  const abort = new AbortController();
  const channel = new BroadcastChannel(CHANNEL_NAME);
  channel.onmessage = (e: MessageEvent<LibraryEvent>) => dispatch(e.data);

  const lead = () =>
    new Promise<void>((resolve) => {
      const source = new EventSource(libraryUrl("/sse"));
      for (const type of EVENT_TYPES) {
        source.addEventListener(type, (e: MessageEvent<string>) => {
          const event = { type, data: JSON.parse(e.data) } as LibraryEvent;
          dispatch(event);
          channel.postMessage(event);
        });
      }
      const close = () => {
        source.close();
        resolve();
      };
      if (abort.signal.aborted) close();
      else abort.signal.addEventListener("abort", close);
    });

  navigator.locks.request(LOCK_NAME, { signal: abort.signal }, lead).catch((error) => {
    if (!abort.signal.aborted) console.error("실시간 알림 연결 실패", error);
  });
  return () => {
    abort.abort();
    channel.close();
  };
}

/**
 * 화면이 떠 있는 동안 실시간 알림을 받는다.
 * @param onEvent 알림을 받을 함수(항상 최신 값을 본다)
 */
export function useLibraryEvent(onEvent: (event: LibraryEvent) => void): void {
  const handle = useEffectEvent(onEvent);
  useEffect(() => {
    const listener = (event: LibraryEvent) => handle(event);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
}
