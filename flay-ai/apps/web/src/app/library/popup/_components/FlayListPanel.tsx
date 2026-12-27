"use client";

import { useEffect, useId, useRef, useState } from "react";
import FlayCardByOpus, { type CardPart } from "../../_components/FlayCard";
import { Grid, GridControl, useGridColumn } from "../../_components/GridControl";
import type { Flay } from "../../_lib/types";
import styles from "./flay-list.module.css";

/** 화면 가까이 왔을 때 정보를 불러오는 카드 자리 */
function LazyCard({
  opus,
  exclude,
  ...props
}: { opus: string; exclude?: readonly CardPart[] } & React.ComponentProps<"div">) {
  const [near, setNear] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (near || !ref.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: "100%" }
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near]);
  return (
    <div ref={ref} className={styles.slot} {...props}>
      {near && <FlayCardByOpus opus={opus} exclude={exclude} />}
    </div>
  );
}

/**
 * 작품 카드 격자와 오른쪽 아래의 열 수 조절. 걸러진 카드는 감추기만 해서 다시 보일 때 새로 불러오지 않는다.
 * @param flays 모든 카드의 작품
 * @param shown 보일 작품
 * @param exclude 카드에서 뺄 조각
 * @param byShot shot 이 많은 순으로 보일지(같으면 목록 순서)
 */
export function FlayListPanel({
  flays,
  shown,
  exclude,
  byShot = false,
}: {
  flays: Flay[];
  shown: Flay[];
  exclude?: readonly CardPart[];
  byShot?: boolean;
}) {
  const grid = useGridColumn();
  const visible = new Set(shown);
  return (
    <>
      <article className={styles.list}>
        <Grid column={grid.column}>
          {flays.map((flay) => (
            <LazyCard
              key={flay.opus}
              opus={flay.opus}
              exclude={exclude}
              hidden={!visible.has(flay)}
              style={{ order: byShot ? -flay.video.likes.length : undefined }}
            />
          ))}
        </Grid>
      </article>
      <footer className={styles.footer}>
        <GridControl {...grid} />
      </footer>
    </>
  );
}

/** 여러 개를 고르는 체크박스 줄 */
export function CheckList<T extends string | number>({
  items,
  checked,
  onChange,
  className = "",
}: {
  items: { value: T; label: string; title?: string }[];
  checked: T[];
  onChange: (checked: T[]) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={`${styles.checks} ${className}`}>
      {items.map(({ value, label, title }) => {
        const on = checked.includes(value);
        return (
          <span key={value}>
            <input
              type="checkbox"
              id={`${id}${value}`}
              checked={on}
              onChange={() =>
                onChange(on ? checked.filter((v) => v !== value) : [...checked, value])
              }
            />
            <label htmlFor={`${id}${value}`} title={title}>
              {label}
            </label>
          </span>
        );
      })}
    </div>
  );
}
