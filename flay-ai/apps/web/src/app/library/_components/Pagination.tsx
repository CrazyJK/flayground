"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { coverUrl } from "../_lib/client";
import type { OpusNavigator } from "../_lib/hooks";
import { useWindowSize } from "../_lib/hooks";
import { useLayer } from "../_lib/layer";
import styles from "./Pagination.module.css";

const FLOW_SECONDS = 10;
const HORIZONTAL_WHEEL_MS = 150;
const TYPING_MS = 1000;

/** 글자를 넣는 칸에서 누른 키인지 */
const isTyping = (e: KeyboardEvent): boolean =>
  e.target instanceof HTMLElement &&
  e.target.closest(
    'input:not([type="checkbox"], [type="radio"]), textarea, select, [contenteditable]'
  ) !== null;

/** 한 줄에 보일 번호 개수 */
const rangeOf = ({ width, height }: { width: number; height: number }): number =>
  width <= 1440 ? 15 : height >= 1900 ? 20 : 30;

/** 아무 작품이나 여러 창으로 차례로 띄우는 버튼. 마우스를 올리고 숫자를 누르면 개수가 바뀐다 */
function RandomPopups({ nav }: { nav: OpusNavigator }) {
  const [count, setCount] = useState(6);
  const [remain, setRemain] = useState<number | null>(null);
  const [opened, setOpened] = useState(0);
  const windows = useRef<(Window | null)[]>([]);
  const hover = useRef(false);
  const typedAt = useRef(0);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    const onKey = (e: KeyboardEvent) => {
      if (!hover.current || !/^\d$/.test(e.key)) return;
      const more = Date.now() - typedAt.current < TYPING_MS;
      typedAt.current = Date.now();
      setCount((prev) => Number(more ? `${prev}${e.key}` : e.key));
    };
    window.addEventListener("keyup", onKey);
    return () => {
      live.current = false;
      window.removeEventListener("keyup", onKey);
    };
  }, []);

  const open = (i: number) => {
    const opus = nav.pick();
    if (!opus) return;
    windows.current[i] = window.open(
      `/library/popup/flay?opus=${encodeURIComponent(opus)}&popupNo=${i + 1}`,
      `randomPopup.${i}`,
      "width=800,height=1280"
    );
  };
  const openAll = async () => {
    const total = Math.min(count, nav.list.length);
    setOpened(0);
    for (let i = 0; i < total && live.current; i++) {
      open(i);
      setRemain(total - i);
      setOpened(i + 1);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    setRemain(null);
  };
  const mark = (i: number, over: boolean) =>
    windows.current[i]?.postMessage(over ? "over" : "out", location.origin);

  return (
    <>
      <button
        type="button"
        title="아무 작품이나 여러 창으로 열기(숫자 키로 개수를 정한다)"
        className={`${styles.side} ${styles.popup}`}
        disabled={remain !== null}
        onMouseEnter={() => (hover.current = true)}
        onMouseLeave={() => (hover.current = false)}
        onClick={() => void openAll()}
      >
        {remain ?? count}
      </button>
      {opened > 0 && (
        <aside className={styles.opened}>
          {Array.from({ length: opened }, (_, i) => (
            <button
              key={i}
              type="button"
              title="이 창에 다른 작품 열기"
              onMouseEnter={() => mark(i, true)}
              onMouseLeave={() => mark(i, false)}
              onClick={() => open(i)}
            >
              {i + 1}
            </button>
          ))}
        </aside>
      )}
    </>
  );
}

/** 정한 시간마다 아무 작품으로나 넘기는 버튼 */
function RandomFlow({ onTurn }: { onTurn: () => void }) {
  const [remain, setRemain] = useState<number | null>(null);
  const turn = useEffectEvent(onTurn);
  const flowing = remain !== null;

  useEffect(() => {
    if (!flowing) return;
    let left = FLOW_SECONDS;
    const timer = setInterval(() => {
      left -= 1;
      if (left === 0) {
        turn();
        left = FLOW_SECONDS;
      }
      setRemain(left);
    }, 1000);
    return () => clearInterval(timer);
  }, [flowing]);

  return (
    <button
      type="button"
      title="아무 작품으로나 저절로 넘기기"
      aria-pressed={flowing}
      className={`${styles.side} ${styles.flow}`}
      onClick={() => setRemain(flowing ? null : FLOW_SECONDS)}
    >
      {remain ?? "F"}
    </button>
  );
}

/**
 * 작품을 한 편씩 넘기는 줄.
 * 휠·좌우 화살표(앞뒤), 위 화살표(전에 본 것), 스페이스·가운데 버튼(아무거나), Home·End, PageUp·PageDown,
 * 마우스 옆 버튼으로도 넘긴다. `data-nowheel` 이 붙은 곳에서 굴린 휠과 겹쳐 재생하는 동안은 듣지 않는다.
 * @param nav 품번 목록과 보고 있는 자리
 * @param active 넘길 수 있는지 — 작품을 불러오는 동안은 끈다
 */
export default function Pagination({
  nav,
  active = true,
}: {
  nav: OpusNavigator;
  active?: boolean;
}) {
  const { list, index } = nav;
  const range = rangeOf(useWindowSize());
  const { open: playing } = useLayer();
  const enabled = active && !playing;
  const [preview, setPreview] = useState<{ opus: string; rect: DOMRect } | null>(null);
  const wheeledAt = useRef(0);

  const onWheel = useEffectEvent((e: WheelEvent) => {
    if (!enabled || e.ctrlKey) return;
    if (e.target instanceof Element && e.target.closest("[data-nowheel]")) return;
    const { deltaX, deltaY } = e;
    if (Math.abs(deltaX) > Math.abs(deltaY)) {
      // 가로 휠은 한 번 밀어도 여러 번 오므로 간격을 둔다
      if (Date.now() - wheeledAt.current < HORIZONTAL_WHEEL_MS) return;
      wheeledAt.current = Date.now();
      nav.move(deltaX > 0 ? 1 : -1);
    } else if (deltaY !== 0) {
      nav.move(deltaY > 0 ? 1 : -1);
    }
  });
  const onKeyUp = useEffectEvent((e: KeyboardEvent) => {
    if (!enabled || isTyping(e)) return;
    const moves: Record<string, () => void> = {
      ArrowRight: () => nav.move(1),
      ArrowLeft: () => nav.move(-1),
      ArrowUp: nav.back,
      Space: nav.random,
      Home: () => nav.go(0),
      End: () => nav.go(list.length - 1),
      PageUp: () => nav.move(-range),
      PageDown: () => nav.move(range),
    };
    moves[e.code]?.();
  });
  const onMouseUp = useEffectEvent((e: MouseEvent) => {
    const moves: Record<number, () => void> = {
      1: nav.random,
      3: () => nav.move(1),
      4: () => nav.move(-1),
    };
    if (!moves[e.button]) return;
    // 옆 버튼이 브라우저의 뒤로·앞으로 가기로 이어지지 않게 한다
    e.preventDefault();
    if (enabled) moves[e.button]();
  });
  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    window.addEventListener("wheel", (e) => onWheel(e), { signal, passive: true });
    window.addEventListener("keyup", (e) => onKeyUp(e), { signal });
    window.addEventListener("mouseup", (e) => onMouseUp(e), { signal });
    return () => abort.abort();
  }, []);

  const last = list.length - 1;
  const start = Math.floor(Math.max(index, 0) / range) * range;
  const pages = Array.from({ length: range }, (_, i) => start + i);
  if (start > 0) pages.unshift(0);
  if (start + range <= last) pages.push(last);

  return (
    <div className={styles.pagination}>
      {list.length > 0 && (
        <div className={styles.pages}>
          {pages.map((i) => (
            <button
              key={i}
              type="button"
              disabled={i > last}
              aria-current={i === index ? "page" : undefined}
              onClick={() => {
                nav.go(i);
                setPreview(null);
              }}
              onMouseEnter={(e) => {
                if (i !== index) {
                  setPreview({ opus: list[i], rect: e.currentTarget.getBoundingClientRect() });
                }
              }}
              onMouseLeave={() => setPreview(null)}
            >
              {i + 1}
            </button>
          ))}
          <div
            className={styles.progress}
            style={{ width: `${((index + 1) / list.length) * 100}%` }}
          />
        </div>
      )}
      {preview && (
        <div
          className={styles.preview}
          style={{
            width: preview.rect.width * 6,
            left: preview.rect.x + preview.rect.width / 2 - preview.rect.width * 3,
            bottom: window.innerHeight - preview.rect.y,
            backgroundImage: `url("${coverUrl(preview.opus)}")`,
          }}
        />
      )}
      <RandomPopups nav={nav} />
      <RandomFlow onTurn={nav.random} />
    </div>
  );
}
