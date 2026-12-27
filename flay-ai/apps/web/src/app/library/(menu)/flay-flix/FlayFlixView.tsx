"use client";

import { useCallback, useEffect, useState } from "react";
import { randomInt } from "../../_lib/format";
import {
  getFlayAll,
  getHistoriesByAction,
  getOpusList,
  getTagGroups,
  getTagsWithCount,
} from "../../_lib/query";
import type { Flay } from "../../_lib/types";
import { BasketRow, SkeletonRow, TagRow, type TagSummary } from "./FlixRow";
import FlixStage from "./FlixStage";
import styles from "./flay-flix.module.css";

const SKELETON_ROWS = 5;
/** 태그 차례를 고를 때 보는 재생 이력 기간 */
const RECENT_DAYS = 30;

interface Library {
  flays: Map<string, Flay>;
  /** 좋아요가 많고 그 비율도 높은 순 */
  tags: TagSummary[];
  /** 최근 본 작품들의 태그별 횟수 */
  recentTags: Map<number, number>;
}

/** 모든 작품을 불러와 태그별로 센다 */
async function loadLibrary(): Promise<Library> {
  const [groups, tags, histories, all] = await Promise.all([
    getTagGroups(),
    getTagsWithCount(),
    getHistoriesByAction("PLAY", RECENT_DAYS),
    getFlayAll(),
  ]);
  const flays = new Map(all.map((flay) => [flay.opus, flay]));
  const groupNames = new Map(groups.map((group) => [group.id, group.name]));

  const counts = new Map<number, { total: number; liked: number }>();
  for (const { video } of all) {
    for (const { id } of video.tags) {
      const count = counts.get(id) ?? { total: 0, liked: 0 };
      count.total += 1;
      if (video.likes.length > 0) count.liked += 1;
      counts.set(id, count);
    }
  }
  const recentTags = new Map<number, number>();
  for (const { opus } of histories) {
    for (const { id } of flays.get(opus)?.video.tags ?? []) {
      recentTags.set(id, (recentTags.get(id) ?? 0) + 1);
    }
  }

  const summaries = tags
    .filter((tag) => (tag.count ?? 0) > 0)
    .map(({ id, name, group }) => {
      const { total, liked } = counts.get(id) ?? { total: 0, liked: 0 };
      const rate = total > 0 ? liked / total : 0;
      const score = Math.log(1 + liked) * rate;
      return { id, name, group: groupNames.get(group) ?? "", total, liked, rate, score };
    })
    .sort((a, b) => b.score - a.score);
  return { flays, tags: summaries, recentTags };
}

/** 위에서는 아무 작품이나 재생하고, 아래에서는 바구니와 태그별 작품을 줄지어 보이는 화면 */
export default function FlayFlixView() {
  const [opusList, setOpusList] = useState<string[]>([]);
  const [current, setCurrent] = useState<{ opus: string } | null>(null);
  const [library, setLibrary] = useState<Library | null>(null);
  const [failed, setFailed] = useState(false);

  const play = useCallback((opus: string) => setCurrent({ opus }), []);
  const playRandom = useCallback((list: string[]) => {
    if (list.length > 0) setCurrent({ opus: list[randomInt(0, list.length)] });
  }, []);

  useEffect(() => {
    let live = true;
    const load = async () => {
      // 품번만 먼저 받아 곧바로 재생하고, 나머지는 그 사이에 불러온다
      const list = await getOpusList({});
      if (!live) return;
      setOpusList(list);
      playRandom(list);
      const loaded = await loadLibrary();
      if (live) setLibrary(loaded);
    };
    load().catch((error) => {
      if (!live) return;
      console.error(error);
      setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [playRandom]);

  if (failed) {
    return (
      <main className={styles.failed}>
        <h1>flay flix</h1>
        <p>작품을 불러오지 못했습니다</p>
      </main>
    );
  }
  return (
    <main className={styles.main}>
      <FlixStage current={current} onNext={() => playRandom(opusList)} />
      <div className={styles.rows}>
        {library ? (
          <>
            <BasketRow flays={library.flays} onPlay={play} />
            {library.tags.map((tag, i) => (
              <TagRow
                key={tag.id}
                tag={tag}
                delay={i * 80}
                recentTags={library.recentTags}
                onPlay={play}
              />
            ))}
          </>
        ) : (
          Array.from({ length: SKELETON_ROWS }, (_, i) => <SkeletonRow key={i} />)
        )}
      </div>
    </main>
  );
}
