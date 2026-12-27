"use client";

import { useState } from "react";
import styles from "./SnapLayouts.module.css";

/** 화면 너비별로 고를 수 있는 배치 [열, 행] */
const LAYOUTS: Record<number, [number, number][]> = {
  1080: [
    [2, 2],
    [2, 3],
  ],
  1440: [
    [2, 2],
    [2, 3],
    [2, 4],
  ],
  1920: [
    [3, 1],
    [3, 2],
  ],
  2560: [
    [3, 1],
    [3, 2],
    [4, 1],
    [4, 2],
    [4, 3],
  ],
};

/** 화면을 `cols`×`rows` 로 나눈 한 칸에 창을 맞춘다 */
function snap(cols: number, rows: number, col: number, row: number) {
  const { availWidth, availHeight } = window.screen;
  const { availLeft = 0, availTop = 0 } = window.screen as {
    availLeft?: number;
    availTop?: number;
  };
  const [width, height] = [availWidth / cols, availHeight / rows];
  window.resizeTo(width, height);
  window.moveTo(availLeft + width * col, availTop + height * row);
}

/** 창을 모니터의 한 칸에 맞추는 배치판 — 오른쪽 위에 마우스를 올리면 나온다(팝업 창에서만 동작) */
export default function SnapLayouts() {
  const [active, setActive] = useState("");
  const wide = window.screen.width > window.screen.height;
  return (
    <div className={styles.layouts} data-wide={wide || undefined}>
      {(LAYOUTS[window.screen.width] ?? []).map(([cols, rows]) => (
        <div
          key={`${cols}x${rows}`}
          className={styles.layout}
          style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}
        >
          {Array.from({ length: cols * rows }, (_, i) => {
            const id = `${cols}x${rows}:${i}`;
            return (
              <button
                key={id}
                type="button"
                aria-label={`${cols}열 ${rows}행 중 ${i + 1}번째 칸에 맞추기`}
                aria-pressed={active === id}
                onClick={() => {
                  snap(cols, rows, i % cols, Math.floor(i / cols));
                  setActive(id);
                }}
              />
            );
          })}
        </div>
      ))}
    </div>
  );
}
