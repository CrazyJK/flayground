"use client";

import { memo, useEffect, useMemo, useState } from "react";
import FlayMarker from "../../_components/FlayMarker";
import { FavoriteIcon } from "../../_components/icons";
import { coverUrl } from "../../_lib/client";
import { popupActress, popupFlay } from "../../_lib/popup";
import { getFullyFlayList } from "../../_lib/query";
import {
  isSortBy,
  sortActresses,
  summarizeActresses,
  type ActressSummary,
  type SortBy,
} from "./actresses";
import styles from "./girls.module.css";

/** 정렬 기준은 따옴표 없는 글자 그대로 저장한다 */
const SORT_KEY = "actress-flay-summary.sortBy";

const COLUMNS: { key: SortBy; label: React.ReactNode; title: string }[] = [
  { key: "name", label: "Name", title: "이름" },
  { key: "favorite", label: <FavoriteIcon />, title: "즐겨찾기" },
  { key: "age", label: "Age", title: "나이" },
  { key: "count", label: "Total", title: "총 개수" },
  { key: "likes", label: "Shot", title: "좋아요 개수" },
  { key: "likes-sum", label: "Shots", title: "좋아요 합계" },
  { key: "hot-score", label: "Hot", title: "최근 좋아요 점수" },
  { key: "rank", label: "Rank", title: "평균 랭크" },
  { key: "score", label: "Score", title: "점수 합계" },
];

/** 0 은 빈칸으로 둔다 */
const count = (value: number) => (value > 0 ? value.toLocaleString() : "");

/**
 * 배우 한 줄. 이름을 누르면 배우 창, 커버를 누르면 대표 작품 창이 열린다.
 * @param cover 대표 작품의 커버를 이름 아래에 보일지
 */
const ActressRow = memo(function ActressRow({
  actress,
  cover,
}: {
  actress: ActressSummary;
  cover: boolean;
}) {
  const { name, favorite, flays } = actress;
  return (
    <li>
      <div data-col="name">
        <button type="button" onClick={() => popupActress(name)}>
          {name}
        </button>
        {cover && (
          // eslint-disable-next-line @next/next/no-img-element -- 라이브러리 서버의 원본 그림
          <img
            src={coverUrl(flays[0].opus)}
            alt={`${name} 대표 작품`}
            loading="lazy"
            onClick={() => popupFlay(flays[0].opus)}
          />
        )}
      </div>
      <span data-col="favorite" data-on={favorite || undefined}>
        <FavoriteIcon />
      </span>
      <span>{count(actress.age)}</span>
      <span>{count(actress.count)}</span>
      <span>{count(actress.likes)}</span>
      <span>{count(actress.likesSum)}</span>
      <span>{count(Math.round(actress.hotScore * 100))}</span>
      <span>{actress.rank > 0 && actress.rank.toFixed(1)}</span>
      <span data-col="score">{count(actress.score)}</span>
      <div data-col="flay">
        {flays.map((flay) => (
          <FlayMarker key={flay.opus} flay={flay} />
        ))}
      </div>
    </li>
  );
});

/** 배우마다 작품 수·좋아요·점수를 세어 고른 기준으로 늘어놓는 화면 */
export default function GirlsView() {
  const [list, setList] = useState<ActressSummary[]>([]);
  const [failed, setFailed] = useState(false);
  const [cover, setCover] = useState(false);
  const [sortBy, setSortBy] = useState<SortBy>(() => {
    const saved = localStorage.getItem(SORT_KEY);
    return isSortBy(saved) ? saved : "count";
  });

  useEffect(() => {
    let live = true;
    getFullyFlayList()
      .then((loaded) => {
        if (live) setList(summarizeActresses(loaded));
      })
      .catch((error) => {
        console.error(error);
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  const sorted = useMemo(() => sortActresses(list, sortBy), [list, sortBy]);
  const sort = (key: SortBy) => {
    setSortBy(key);
    localStorage.setItem(SORT_KEY, key);
  };

  return (
    <main className={styles.main} data-cover={cover || undefined}>
      <div className={styles.head}>
        {COLUMNS.map(({ key, label, title }) => (
          <div key={key} data-col={key} title={`${title} 기준 정렬`}>
            <input
              type="radio"
              name="sorting"
              id={`sort-${key}`}
              aria-label={title}
              checked={sortBy === key}
              onChange={() => sort(key)}
            />
            <label htmlFor={`sort-${key}`}>{label}</label>
            {key === "name" && (
              <button type="button" aria-pressed={cover} onClick={() => setCover(!cover)}>
                Cover
              </button>
            )}
          </div>
        ))}
        <div data-col="flay">Flay</div>
      </div>
      {failed && (
        <p className="p-8 text-center text-destructive">데이터를 불러오는데 실패했습니다.</p>
      )}
      <ul>
        {sorted.map((actress) => (
          <ActressRow key={actress.name} actress={actress} cover={cover} />
        ))}
      </ul>
    </main>
  );
}
