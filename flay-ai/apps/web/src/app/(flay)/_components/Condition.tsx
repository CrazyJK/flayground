"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { showAlert } from "../_lib/notify";
import { getFlayList, getOpusList } from "../_lib/query";
import { readStored, writeStored } from "../_lib/storage";
import { SORTS, type FlaySort, type SearchCondition } from "../_lib/types";
import { FavoriteIcon, LikeIcon, NoFavoriteIcon, RankIcon, SubtitlesIcon } from "./icons";
import styles from "./Condition.module.css";

const STORAGE_KEY = "FlayCondition.condition";
const RANKS = [0, 1, 2, 3, 4, 5];

type Condition = Pick<
  SearchCondition,
  "search" | "withSubtitles" | "withFavorite" | "withNoFavorite" | "withLikes" | "rank" | "sort"
>;

const DEFAULT: Condition = {
  search: "",
  withSubtitles: false,
  withFavorite: false,
  withNoFavorite: false,
  withLikes: false,
  rank: [0],
  sort: "RELEASE",
};

/** 찾은 작품들의 배우와 태그 이름 — 검색어 자동 완성에 쓴다 */
async function wordsOf(opusList: string[]): Promise<string[]> {
  const list = await getFlayList(opusList);
  const actresses = new Set(list.flatMap((flay) => flay.actressList));
  const tags = new Set(list.flatMap((flay) => flay.video.tags.map((tag) => tag.name)));
  return [...new Set([...actresses, ...tags])];
}

/**
 * 작품 검색 조건 줄. 처음 뜰 때와 조건을 바꿀 때마다 찾아서 품번 목록을 넘긴다.
 * 검색어를 뺀 조건은 기억해 두고, 모든 화면이 함께 쓴다.
 * @param onFetch 찾은 품번 목록을 받을 함수
 */
export default function Condition({ onFetch }: { onFetch: (opusList: string[]) => void }) {
  const [condition, setCondition] = useState<Condition>(() => ({
    ...DEFAULT,
    ...readStored<Partial<Condition>>(STORAGE_KEY, {}),
    search: "",
  }));
  const [words, setWords] = useState<string[]>([]);
  const [empty, setEmpty] = useState(false);
  const receive = useRef(onFetch);
  useEffect(() => {
    receive.current = onFetch;
  });

  useEffect(() => {
    let live = true;
    getOpusList(condition)
      .then(async (opusList) => {
        if (!live) return;
        writeStored(STORAGE_KEY, condition);
        setEmpty(opusList.length === 0);
        receive.current(opusList);
        if (opusList.length === 0) void showAlert("검색 결과가 없습니다.");
        const found = await wordsOf(opusList);
        if (live) setWords(found);
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, [condition]);

  const change = (next: Partial<Condition>) => setCondition({ ...condition, ...next });
  // 글자마다가 아니라 Enter·목록에서 고르기·칸을 떠날 때 한 번만 찾도록 DOM 의 change 를 듣는다
  const onSearchChange = useCallback((input: HTMLInputElement) => {
    const apply = () => setCondition((prev) => ({ ...prev, search: input.value }));
    input.addEventListener("change", apply);
    return () => input.removeEventListener("change", apply);
  }, []);
  const flag = (
    key: "withSubtitles" | "withFavorite" | "withNoFavorite" | "withLikes",
    label: string,
    icon: React.ReactNode
  ) => (
    <button
      type="button"
      title={label}
      aria-pressed={condition[key]}
      onClick={() => change({ [key]: !condition[key] })}
    >
      {icon}
    </button>
  );

  return (
    <div className={styles.condition} data-empty={empty || undefined}>
      <div>
        <input
          type="search"
          list="flay-condition-words"
          placeholder="Search"
          spellCheck={false}
          autoComplete="off"
          ref={onSearchChange}
          onKeyUp={(e) => e.stopPropagation()}
        />
        <datalist id="flay-condition-words">
          {words.map((word) => (
            <option key={word} value={word} />
          ))}
        </datalist>
      </div>
      <div>{flag("withSubtitles", "자막 있는 작품만", <SubtitlesIcon />)}</div>
      <div>
        {flag("withFavorite", "즐겨찾는 배우의 작품", <FavoriteIcon />)}
        {flag("withNoFavorite", "즐겨찾지 않는 배우의 작품", <NoFavoriteIcon />)}
      </div>
      <div>{flag("withLikes", "좋아요 있는 작품만", <LikeIcon />)}</div>
      <div>
        {RANKS.map((rank) => {
          const on = condition.rank.includes(rank);
          return (
            <button
              key={rank}
              type="button"
              title={`Rank ${rank}`}
              aria-pressed={on}
              onClick={() =>
                change({
                  rank: on
                    ? condition.rank.filter((r) => r !== rank)
                    : [...condition.rank, rank].sort(),
                })
              }
            >
              <RankIcon rank={rank} />
            </button>
          );
        })}
      </div>
      <div>
        <select
          title="정렬"
          value={condition.sort}
          onChange={(e) => change({ sort: e.target.value as FlaySort })}
        >
          {SORTS.map((sort) => (
            <option key={sort} value={sort}>
              {sort.replace("LAST", "LAST ").toLowerCase()}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
