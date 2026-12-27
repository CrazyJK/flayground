"use client";

import { useEffect, useState } from "react";
import { popupTag } from "../../_lib/popup";
import { getFlayAll, getTags } from "../../_lib/query";
import type { Tag } from "../../_lib/types";
import styles from "./tags.module.css";

interface HotTag {
  tag: Tag;
  total: number;
  liked: number;
  rate: number;
  score: number;
}

/** 태그마다 작품 수와 shot 이 있는 작품 수를 세어 점수 `ln(1 + shot 작품 수) × 비율` 이 높은 순으로 */
async function loadHotTags(): Promise<{ flayCount: number; list: HotTag[] }> {
  const [flays, tags] = await Promise.all([getFlayAll(), getTags()]);
  const counts = new Map<number, { total: number; liked: number }>();
  for (const { video } of flays) {
    for (const { id } of video.tags) {
      const { total, liked } = counts.get(id) ?? { total: 0, liked: 0 };
      counts.set(id, { total: total + 1, liked: liked + (video.likes.length > 0 ? 1 : 0) });
    }
  }
  const list = tags.map((tag) => {
    const { total, liked } = counts.get(tag.id) ?? { total: 0, liked: 0 };
    const rate = total > 0 ? liked / total : 0;
    return { tag, total, liked, rate, score: Math.log(1 + liked) * rate };
  });
  return { flayCount: flays.length, list: list.sort((a, b) => b.score - a.score) };
}

/** 많이 찾는 태그 순위. 이름을 누르면 태그 창이 열린다 */
export default function TagsView() {
  const [data, setData] = useState<Awaited<ReturnType<typeof loadHotTags>> | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    loadHotTags()
      .then((loaded) => {
        if (live) setData(loaded);
      })
      .catch((error) => {
        console.error(error);
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  if (!data) {
    return (
      <main className={styles.main}>
        <p className={styles.message}>{failed ? "데이터를 불러오지 못했습니다" : "로딩 중..."}</p>
      </main>
    );
  }
  return (
    <main className={styles.main}>
      <header>
        <h1>Hot Tags</h1>
        <p>
          전체 Flay {data.flayCount}개 · {data.list.length}개 태그
        </p>
      </header>
      <ul>
        {data.list.map(({ tag, total, liked, rate, score }) => (
          <li key={tag.id}>
            <button type="button" onClick={() => popupTag(tag.id)}>
              {tag.name}
            </button>
            <span className={styles.group}>{tag.group}</span>
            <span className={styles.desc} title={tag.description}>
              {tag.description}
            </span>
            <span className={styles.number}>
              {total}
              <small>개</small>
            </span>
            <span className={styles.number} data-kind="liked">
              {liked} ♥
            </span>
            <span className={styles.number}>{Math.round(rate * 100)}%</span>
            <span className={styles.number} data-kind="score" title="점수">
              🔥 {score.toFixed(2)}
            </span>
          </li>
        ))}
      </ul>
    </main>
  );
}
