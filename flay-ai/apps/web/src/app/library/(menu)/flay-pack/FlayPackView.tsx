"use client";

import { useEffect, useRef, useState } from "react";
import FlayMarker from "../../_components/FlayMarker";
import { randomInt } from "../../_lib/format";
import { useWindowSize } from "../../_lib/hooks";
import { getFlayAll } from "../../_lib/query";
import type { Flay } from "../../_lib/types";
import { findSpot, PACK_STRATEGIES, type PackStrategy, type Square } from "./pack";
import styles from "./flay-pack.module.css";

const INTERVAL_MS = 10;

interface Item {
  flay: Flay;
  size: number;
}

const COMPARE: ((a: Flay, b: Flay) => number)[] = [
  (a, b) => a.studio.localeCompare(b.studio),
  (a, b) => (a.actressList[0] ?? "").localeCompare(b.actressList[0] ?? ""),
  (a, b) => a.release.localeCompare(b.release),
  (a, b) => b.video.likes.length - a.video.likes.length,
];

const pick = <T,>(list: readonly T[]): T => list[randomInt(0, list.length)];

/** 아무 기준으로나 늘어놓고, 모두 놓았을 때 화면이 알맞게 차도록 크기를 정한다. shot 이 많을수록 크다 */
function arrange(flays: Flay[], strategy: PackStrategy): Item[] {
  const total = flays.reduce((sum, { video }) => sum + (video.likes.length + 1) ** 2, 0);
  const area = window.innerWidth * window.innerHeight * (strategy === "circle" ? 0.33 : 0.75);
  const unit = Math.round(Math.sqrt(area / total));
  const items = flays
    .sort(pick(COMPARE))
    .map((flay) => ({ flay, size: (flay.video.likes.length + 1) * unit }));
  return strategy === "circle" ? items.sort((a, b) => b.size - a.size) : items;
}

/** 모든 작품의 커버를 화면에 빈틈없이 채우는 화면. 채우는 방향과 순서는 열 때마다 바뀐다 */
export default function FlayPackView() {
  const [strategy] = useState(() => pick(PACK_STRATEGIES));
  const [items, setItems] = useState<Item[]>([]);
  const { width, height } = useWindowSize();
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    let live = true;
    getFlayAll()
      .then((flays) => {
        if (live) setItems(arrange(flays, strategy));
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, [strategy]);

  // 천 개가 넘는 표시를 하나씩 놓으므로 다시 그리지 않고 요소의 자리만 바꾼다
  useEffect(() => {
    const markers = Array.from(main.current?.children ?? []) as HTMLElement[];
    markers.forEach((marker, i) => {
      const { size } = items[i];
      const circle = strategy === "circle";
      delete marker.dataset.placed;
      marker.style.left = `${circle ? (width - size) / 2 : (size * i) % width}px`;
      marker.style.top = `${circle ? height / 2 : strategy === "topLeft" ? height : 0}px`;
    });
    const placed: Square[] = [];
    const timer = setInterval(() => {
      const marker = markers[placed.length];
      if (!marker) return clearInterval(timer);
      const { size } = items[placed.length];
      const { x, y } = findSpot(strategy, placed, size, width, height, items.length);
      marker.style.left = `${x}px`;
      marker.style.top = `${y}px`;
      marker.dataset.placed = "true";
      placed.push({ x, y, size });
    }, INTERVAL_MS);
    return () => clearInterval(timer);
  }, [items, strategy, width, height]);

  return (
    <main ref={main} className={styles.main}>
      {items.map(({ flay, size }) => (
        <FlayMarker
          key={flay.opus}
          flay={flay}
          cover
          className={styles.marker}
          data-shot={undefined}
          style={
            {
              "--marker-size": `${size}px`,
              // shot 이 없는 작품은 등급이 낮을수록 흐리게 보인다
              filter: flay.video.likes.length === 0 ? `blur(${6 - flay.video.rank}px)` : undefined,
            } as React.CSSProperties
          }
        />
      ))}
    </main>
  );
}
