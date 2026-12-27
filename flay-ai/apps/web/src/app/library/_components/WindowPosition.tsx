"use client";

import { useEffect, useSyncExternalStore } from "react";
import { readStored, writeStored } from "../_lib/storage";

const KEY = "flay.position.info";
const SETTLE_MS = 300;

/** 모니터 전체 좌표에서 창 하나의 자리 */
export interface WindowPlace {
  left: number;
  top: number;
  width: number;
  height: number;
}
/** 창 제목별 자리 */
type Places = Record<string, WindowPlace>;

const listeners = new Set<() => void>();
let cache: { raw: string | null; places: Places } = { raw: null, places: {} };

/** 떠 있는 창들의 자리. 바뀌지 않으면 같은 객체를 돌려준다 */
function getPlaces(): Places {
  const raw = localStorage.getItem(KEY);
  if (raw !== cache.raw) cache = { raw, places: readStored<Places>(KEY, {}) };
  return cache.places;
}
function save(places: Places) {
  writeStored(KEY, places);
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** 떠 있는 창들의 자리. 다른 창이 움직여도 따라 바뀐다 */
export const useWindowPlaces = (): Places => useSyncExternalStore(subscribe, getPlaces);

/** 모든 창의 자리 기록을 지운다 */
export const clearWindowPlaces = (): void => save({});

/**
 * 이 창의 자리와 크기를 창 제목으로 기록해 모니터 그림이 모든 창을 보일 수 있게 한다.
 * 창을 옮긴 것은 알 수 없으므로 마우스가 창을 벗어날 때도 기록하고, 창이 가려지거나 닫히면 지운다.
 */
export default function WindowPosition() {
  useEffect(() => {
    let name = document.title;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const record = (visible: boolean) => {
      clearTimeout(timer);
      const places = { ...getPlaces() };
      // 제목이 바뀌었으면 지난 제목으로 남긴 기록도 지운다
      delete places[name];
      name = document.title;
      delete places[name];
      if (visible && window.outerWidth > 0) {
        places[name] = {
          left: window.screenLeft,
          top: window.screenTop,
          width: window.outerWidth,
          height: window.outerHeight,
        };
      }
      save(places);
    };
    const recordSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => record(!document.hidden), SETTLE_MS);
    };

    const abort = new AbortController();
    const { signal } = abort;
    window.addEventListener("resize", recordSoon, { signal });
    window.addEventListener("pagehide", () => record(false), { signal });
    window.addEventListener(
      "mouseout",
      (e) => {
        if (!e.relatedTarget) record(true);
      },
      { signal }
    );
    document.addEventListener(
      "visibilitychange",
      () => (document.hidden ? record(false) : recordSoon()),
      { signal }
    );
    const titleObserver = new MutationObserver(() => {
      if (document.title !== name && !document.hidden) record(true);
    });
    titleObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
    record(!document.hidden);

    return () => {
      abort.abort();
      titleObserver.disconnect();
      record(false);
    };
  }, []);
  return null;
}
