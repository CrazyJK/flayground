"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { getJson, libraryUrl } from "../_lib/client";
import { randomInt } from "../_lib/format";
import { notify } from "../_lib/notify";
import styles from "./SideNavFacade.module.css";

const VOLUME = 0.3;
const NOTE_MS = 3000;
const CLICK_MS = 250;
const WHEEL_MS = 300;

interface TodayPick {
  uuid: string;
  fileName: string;
}

/** 글자를 넣는 칸에서 누른 키인지 */
const isTyping = (target: EventTarget | undefined): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.matches('input:not([type="checkbox"], [type="radio"]), textarea, select'));

/**
 * 오늘의 영상을 아무거나 골라 화면 가운데 원 안에서 재생한다. 끝나면 닫힌다.
 * 누르기·M(소리 끄기), 두 번 누르기·F(전체 화면), C(원에 가득 채우기),
 * 휠 위아래(소리 크기), 휠 오른쪽(다음 영상), 휠 왼쪽(되풀이)
 * @param onEnd 영상이 끝났거나 재생할 것이 없을 때 부를 함수
 */
export default function SideNavFacade({ onEnd }: { onEnd: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const picks = useRef<{ all: TodayPick[]; rest: TodayPick[]; name: string }>({
    all: [],
    rest: [],
    name: "",
  });
  const [shown, setShown] = useState(false);
  const [cover, setCover] = useState(false);
  const [note, setNote] = useState({ text: "", shown: false });
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const clickTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** 파일 이름과 소리·되풀이 상태를 잠깐 보인다 */
  const describe = () => {
    const { volume, muted, loop } = video.current!;
    const flags = [`Vol. ${Math.round(volume * 100)}`, muted && "muted", loop && "loop"];
    setNote({ text: `${picks.current.name}\n${flags.filter(Boolean).join(", ")}`, shown: true });
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote((prev) => ({ ...prev, shown: false })), NOTE_MS);
  };
  /** 아직 안 나온 영상 중 아무거나 재생한다. 다 나왔으면 처음부터 다시 고른다 */
  const playNext = () => {
    const { current } = picks;
    if (current.all.length === 0) return;
    if (current.rest.length === 0) current.rest = [...current.all];
    const [pick] = current.rest.splice(randomInt(0, current.rest.length), 1);
    current.name = pick.fileName;
    video.current!.src = libraryUrl(`/today-picks/stream/${pick.uuid}`);
  };
  const toggleMuted = () => {
    video.current!.muted = !video.current!.muted;
    describe();
  };
  const toggleFullscreen = () => {
    const work = document.fullscreenElement
      ? document.exitFullscreen()
      : video.current!.requestFullscreen();
    work.catch(console.error);
  };

  const onLoaded = useEffectEvent((all: TodayPick[]) => {
    if (all.length > 0) {
      picks.current.all = all;
      playNext();
    } else {
      notify("재생할 영상이 없습니다", true);
      onEnd();
    }
  });
  const onFailed = useEffectEvent((error: unknown) => {
    console.error(error);
    notify("영상 목록을 불러오지 못했습니다", true);
    onEnd();
  });
  const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
    if (isTyping(e.composedPath()[0])) return;
    const key = e.key.toLowerCase();
    if (key === "f") toggleFullscreen();
    else if (key === "m") toggleMuted();
    else if (key === "c") setCover(!cover);
  });
  const onWheel = useEffectEvent((x: number, y: number) => {
    const element = video.current!;
    if (x > 0) {
      playNext();
    } else if (x < 0) {
      element.loop = !element.loop;
      if (element.paused) element.play().catch(console.error);
    } else {
      element.volume = Math.min(1, Math.max(0, element.volume - Math.sign(y) * 0.1));
    }
    describe();
  });

  useEffect(() => {
    const element = video.current!;
    const abort = new AbortController();
    const { signal } = abort;
    element.volume = VOLUME;
    getJson<TodayPick[]>("/today-picks", signal)
      .then((all) => {
        if (!signal.aborted) onLoaded(all ?? []);
      })
      .catch((error) => {
        if (!signal.aborted) onFailed(error);
      });
    document.addEventListener("keydown", (e) => onKeyDown(e), { signal });

    // 이어서 굴린 휠은 모아 두었다가 멈추면 한 번만 처리한다
    let wheel = { x: 0, y: 0 };
    let wheelTimer: ReturnType<typeof setTimeout> | undefined;
    element.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        wheel = { x: wheel.x + e.deltaX, y: wheel.y + e.deltaY };
        clearTimeout(wheelTimer);
        wheelTimer = setTimeout(() => {
          const { x, y } = wheel;
          wheel = { x: 0, y: 0 };
          onWheel(x, y);
        }, WHEEL_MS);
      },
      { signal, passive: false }
    );
    return () => {
      abort.abort();
      clearTimeout(wheelTimer);
      clearTimeout(noteTimer.current);
      clearTimeout(clickTimer.current);
      element.removeAttribute("src");
      element.load();
    };
  }, []);

  return (
    <div
      data-nowheel
      className={styles.facade}
      data-shown={shown || undefined}
      data-cover={cover || undefined}
    >
      <video
        ref={video}
        autoPlay
        playsInline
        onLoadStart={(e) => {
          e.currentTarget.loop = false;
          setShown(true);
          describe();
        }}
        onEnded={onEnd}
        onError={() => notify(`영상을 재생하지 못했습니다: ${picks.current.name}`, true)}
        onClick={() => {
          // 두 번 누르기와 구별하려고 잠깐 기다린다
          clearTimeout(clickTimer.current);
          clickTimer.current = setTimeout(toggleMuted, CLICK_MS);
        }}
        onDoubleClick={() => {
          clearTimeout(clickTimer.current);
          toggleFullscreen();
        }}
      />
      <p data-shown={note.shown || undefined}>{note.text}</p>
    </div>
  );
}
