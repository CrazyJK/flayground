"use client";

import { useEffect, useRef, useState } from "react";
import FlayMarker from "../../_components/FlayMarker";
import { getFlayAll } from "../../_lib/query";
import type { Flay } from "../../_lib/types";
import { findSpot, type Square } from "../flay-pack/pack";
import Hero from "./Hero";
import styles from "./history-shot.module.css";

const UNIT = 20;
const MAX_UNITS = 8;
const GAP = 2;

interface Year {
  year: number;
  /** shot 한 작품(출시일 순) */
  flays: Flay[];
  shots: number;
}

/** shot 한 작품을 출시 연도로 묶는다(최근 연도부터) */
function groupByYear(all: Flay[]): Year[] {
  const years = new Map<number, Year>();
  for (const flay of all) {
    const shots = flay.video.likes.length;
    const year = new Date(flay.release).getFullYear();
    if (shots === 0 || Number.isNaN(year)) continue;
    const group = years.get(year) ?? { year, flays: [], shots: 0 };
    years.set(year, group);
    group.flays.push(flay);
    group.shots += shots;
  }
  for (const { flays } of years.values()) {
    flays.sort((a, b) => a.release.localeCompare(b.release));
  }
  return [...years.values()].sort((a, b) => b.year - a.year);
}

/** 출시 연도별 shot 기록. 위의 연도를 누르면 그 연도로 간다 */
export default function ReleasePanel() {
  const [years, setYears] = useState<Year[] | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    getFlayAll()
      .then((all) => {
        if (live) setYears(groupByYear(all));
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, []);
  if (!years) return null;

  const peak = years.reduce((best, year) => (year.shots > best.shots ? year : best), {
    year: 0,
    shots: 0,
  });
  const goTo = (year: number) =>
    panel.current
      ?.querySelector(`[data-year="${year}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });

  return (
    <div ref={panel} className={styles.panel}>
      <Hero
        title="Shot Constellation"
        description="출시 연도별 샷의 별자리 — 마커 크기는 좋아요 수에 비례"
        stats={[
          [years.reduce((sum, { shots }) => sum + shots, 0), "총 샷"],
          [years.reduce((sum, { flays }) => sum + flays.length, 0), "샷한 작품"],
          [years.length, "활동 연도"],
          [String(peak.year || "-"), `최다 연도(${peak.shots})`],
        ]}
        className={styles.releaseHero}
      >
        <nav className={styles.years} aria-label="연도로 가기">
          {years.map(({ year, flays, shots }) => (
            <button
              key={year}
              type="button"
              title={`${year}년 · ${flays.length}작품 · ${shots}샷`}
              onClick={() => goTo(year)}
            >
              {year} <small>{shots}</small>
            </button>
          ))}
        </nav>
      </Hero>
      {years.map(({ year, flays, shots }) => {
        const ratio = Math.round((shots / peak.shots) * 100);
        return (
          <section key={year} data-year={year} className={styles.year}>
            <aside>
              <h3>{year}</h3>
              <span className={styles.badge}>{flays.length} 작품</span>
              <span className={styles.badge} data-active>
                {shots} 샷
              </span>
              <span className={styles.gauge} title={`최다 연도 대비 ${ratio}%`}>
                <i style={{ width: `${ratio}%` }} />
              </span>
            </aside>
            <Markers flays={flays} />
          </section>
        );
      })}
    </div>
  );
}

/** 작품 표시를 왼쪽 위부터 빈틈없이 채운다. shot 이 많을수록 크다 */
function Markers({ flays }: { flays: Flay[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const placed: Square[] = [];
  if (width > 0) {
    for (const { video } of flays) {
      const size = Math.min(video.likes.length * 2, MAX_UNITS) * UNIT + GAP;
      placed.push({
        ...findSpot("topLeft", placed, size, width, Infinity, flays.length),
        size,
      });
    }
  }
  const height = Math.max(0, ...placed.map(({ y, size }) => y + size));

  return (
    <div ref={box} className={styles.markers} style={{ height }}>
      {placed.map(({ x, y, size }, i) => (
        <FlayMarker
          key={flays[i].opus}
          flay={flays[i]}
          cover
          data-shot={undefined}
          style={{ "--marker-size": `${size - GAP}px`, left: x, top: y } as React.CSSProperties}
        />
      ))}
    </div>
  );
}
