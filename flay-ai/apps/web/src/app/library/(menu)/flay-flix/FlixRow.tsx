"use client";

import { memo, useEffect, useRef, useState } from "react";
import { useBasket } from "../../_lib/basket";
import { coverUrl } from "../../_lib/client";
import { getFlayListByTagId } from "../../_lib/query";
import type { Flay } from "../../_lib/types";
import styles from "./flay-flix.module.css";

/** 한 줄에 보일 빈 커버 수 */
const SKELETON_COVERS = 8;
/** 이보다 적게(px) 움직이면 끌기가 아니라 누르기로 본다 */
const DRAG_THRESHOLD = 5;
/** 끈 거리보다 이만큼 더 넘긴다 */
const DRAG_SPEED = 1.5;

/** 태그 한 줄의 제목에 보일 값 */
export interface TagSummary {
  id: number;
  name: string;
  group: string;
  total: number;
  liked: number;
  /** 좋아요가 있는 작품의 비율(0~1) */
  rate: number;
  score: number;
}

/** 작품 커버 — 누르면 위에서 재생하고, 마우스를 올리면 제목·품번·배우가 보인다 */
const Cover = memo(function Cover({
  flay,
  delay,
  onPlay,
}: {
  flay: Flay;
  /** 나타나는 효과를 이만큼(ms) 늦춘다. 없으면 효과 없이 바로 보인다 */
  delay?: number;
  onPlay: (opus: string) => void;
}) {
  return (
    <button
      type="button"
      className={styles.cover}
      data-appear={delay === undefined ? undefined : ""}
      style={delay === undefined ? undefined : { animationDelay: `${delay}ms` }}
      onClick={() => onPlay(flay.opus)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- 다른 서버의 원본 그림이라 최적화하지 않는다 */}
      <img
        src={coverUrl(flay.opus)}
        alt={flay.title}
        loading="lazy"
        decoding="async"
        draggable={false}
      />
      <span className={styles.caption}>
        <strong>{flay.title}</strong>
        <span>
          {flay.opus} {flay.actressList.join(", ")}
        </span>
      </span>
    </button>
  );
});

const skeletonCovers = Array.from({ length: SKELETON_COVERS }, (_, i) => (
  <div key={i} className={styles.skeleton} />
));

/** 불러오는 동안 보이는 빈 줄 */
export function SkeletonRow() {
  return (
    <div className={styles.row}>
      <h2>
        <span className={styles.skeletonText} />
      </h2>
      <div className={styles.covers}>{skeletonCovers}</div>
    </div>
  );
}

/** 커버를 가로로 늘어놓는 상자. 마우스로 끌어 넘기고, 양쪽 버튼으로 처음과 끝으로 간다 */
function Covers({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef({ down: false, moved: false, x: 0, left: 0 });

  const release = () => {
    drag.current.down = false;
    box.current?.removeAttribute("data-dragging");
  };
  const scrollTo = (left: number) => box.current?.scrollTo({ left, behavior: "smooth" });

  return (
    <div className={styles.shelf}>
      <button type="button" title="처음으로" onClick={() => scrollTo(0)}>
        ❮
      </button>
      <div
        ref={box}
        className={styles.covers}
        onMouseDown={(e) => {
          e.preventDefault();
          const left = e.currentTarget.scrollLeft;
          drag.current = { down: true, moved: false, x: e.pageX, left };
        }}
        onMouseMove={(e) => {
          const { down, moved, x, left } = drag.current;
          const distance = e.pageX - x;
          if (!down || (!moved && Math.abs(distance) <= DRAG_THRESHOLD)) return;
          drag.current.moved = true;
          e.currentTarget.setAttribute("data-dragging", "");
          e.currentTarget.scrollLeft = left - distance * DRAG_SPEED;
        }}
        onMouseUp={release}
        onMouseLeave={() => {
          release();
          drag.current.moved = false;
        }}
        onClickCapture={(e) => {
          // 끌고 나서 놓은 것은 누른 것으로 치지 않는다
          if (drag.current.moved) e.stopPropagation();
          drag.current.moved = false;
        }}
      >
        {children}
      </div>
      <button type="button" title="끝으로" onClick={() => scrollTo(box.current?.scrollWidth ?? 0)}>
        ❯
      </button>
    </div>
  );
}

/** 최근 본 작품과 태그가 많이 겹칠수록 뒤쪽에 놓일 가능성이 큰 무작위 차례 */
function shuffleByTaste(flays: Flay[], tagId: number, recentTags: Map<number, number>): Flay[] {
  return flays
    .map((flay) => {
      const weight = flay.video.tags
        .filter((tag) => tag.id !== tagId)
        .reduce((sum, tag) => sum + (recentTags.get(tag.id) ?? 0), 1);
      return { flay, key: Math.random() ** (1 / weight) };
    })
    .sort((a, b) => a.key - b.key)
    .map(({ flay }) => flay);
}

/**
 * 태그 한 줄 — 화면에 가까워지면 그 태그의 작품을 불러온다
 * @param delay 나타나는 효과를 늦출 시간(ms)
 * @param recentTags 최근 본 작품들의 태그별 횟수
 */
export const TagRow = memo(function TagRow({
  tag,
  delay,
  recentTags,
  onPlay,
}: {
  tag: TagSummary;
  delay: number;
  recentTags: Map<number, number>;
  onPlay: (opus: string) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [flays, setFlays] = useState<Flay[] | null>(null);

  useEffect(() => {
    if (!row.current) return;
    let live = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        getFlayListByTagId(tag.id)
          .then((list) => {
            if (live) setFlays(shuffleByTaste(list, tag.id, recentTags));
          })
          .catch((error) => {
            console.error(error);
            if (live) setFlays([]);
          });
      },
      { root: row.current.parentElement, rootMargin: "200px 0px" }
    );
    observer.observe(row.current);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [tag.id, recentTags]);

  return (
    <div ref={row} className={styles.row} data-appear style={{ animationDelay: `${delay}ms` }}>
      <h2>
        {tag.name} <small>{tag.group}</small> <small>({tag.total})</small>{" "}
        <small className={styles.liked}>♥{tag.liked}</small>{" "}
        <small>{Math.round(tag.rate * 100)}%</small>{" "}
        <small className={styles.score}>🔥{tag.score.toFixed(2)}</small>
      </h2>
      <Covers>
        {flays?.map((flay) => <Cover key={flay.opus} flay={flay} onPlay={onPlay} />) ??
          skeletonCovers}
      </Covers>
    </div>
  );
});

/**
 * 바구니에 담긴 작품 줄 — 처음에는 섞어서 보이고, 새로 담은 작품은 맨 앞에 놓는다
 * @param flays 품번으로 찾는 모든 작품
 */
export const BasketRow = memo(function BasketRow({
  flays,
  onPlay,
}: {
  flays: Map<string, Flay>;
  onPlay: (opus: string) => void;
}) {
  const basket = useBasket();
  const [first] = useState(() => [...basket].sort(() => Math.random() - 0.5));
  const added = basket.filter((opus) => !first.includes(opus)).reverse();
  const shown = [...added, ...first.filter((opus) => basket.includes(opus))].flatMap(
    (opus) => flays.get(opus) ?? []
  );
  if (shown.length === 0) return null;
  return (
    <div className={styles.row} data-basket>
      <h2>
        Basket <small>({shown.length})</small>
      </h2>
      <Covers>
        {shown.map((flay, i) => (
          <Cover key={flay.opus} flay={flay} delay={i * 60} onPlay={onPlay} />
        ))}
      </Covers>
    </div>
  );
});
