"use client";

import { Fragment, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { popupActress, popupFlay } from "../../_lib/popup";
import { getArchiveAll, getFlayAll, getFlayScores } from "../../_lib/query";
import { readStored, writeStored } from "../../_lib/storage";
import type { Flay } from "../../_lib/types";
import styles from "./flay-all.module.css";

const PAGE_SIZE = 100;
const SEARCH_DELAY_MS = 300;
const RANKS = [0, 1, 2, 3, 4, 5];

const KEYS = {
  keyword: "flayAll.filter.searchTerm",
  ranks: "flayAll.filter.selectedRanks",
  archive: "flayAll.filter.showArchive",
  column: "flayAll.sort.column",
  direction: "flayAll.sort.direction",
};

type Compare = (a: Flay, b: Flay) => number;
const { compare } = new Intl.Collator();
const byText =
  (get: (flay: Flay) => string): Compare =>
  (a, b) =>
    compare(get(a), get(b));
const byNumber =
  (get: (flay: Flay) => number): Compare =>
  (a, b) =>
    get(a) - get(b);

/** 표의 열과 정렬 기준. 순서를 저장해 두므로 바꾸지 않는다 */
const COLUMNS: { label: string; compare: Compare }[] = [
  { label: "Studio", compare: byText((f) => f.studio) },
  { label: "Opus", compare: byText((f) => f.opus) },
  { label: "Title", compare: byText((f) => f.title) },
  { label: "Actress", compare: byText((f) => (f.actressList[0] ?? "").toLowerCase()) },
  { label: "Release", compare: byText((f) => f.release) },
  { label: "Rank", compare: byNumber((f) => f.video.rank) },
  { label: "Likes", compare: byNumber((f) => f.video.likes.length) },
  { label: "Score", compare: byNumber((f) => f.score) },
];

/** 작품과, 검색어를 한 번에 견줄 소문자 글 */
interface Item {
  flay: Flay;
  text: string;
}

/** 보유 작품과 보관 작품을 합친다. 품번이 겹치면 보유 작품을 남긴다 */
async function loadItems(): Promise<Item[]> {
  const [flays, archives, scores] = await Promise.all([
    getFlayAll(),
    getArchiveAll(),
    getFlayScores(),
  ]);
  const owned = new Set(flays.map((flay) => flay.opus));
  return [...flays, ...archives.filter(({ opus }) => !owned.has(opus))].map((found) => {
    const flay = { ...found, score: scores.get(found.opus) ?? -1 };
    const { studio, opus, title, actressList, video, score } = flay;
    const words = [studio, opus, title, ...actressList, video.rank || "", score || ""];
    return { flay, text: words.join("\n").toLowerCase() };
  });
}

/** 보일 쪽 번호 — 처음·끝과 지금 쪽의 앞뒤. 건너뛴 자리는 null */
function pageNumbers(current: number, total: number): (number | null)[] {
  if (total <= 5) return Array.from({ length: total }, (_, i) => i + 1);
  const around = [current - 1, current, current + 1].filter((n) => n > 1 && n < total);
  return [
    1,
    ...(current > 3 ? [null] : []),
    ...around,
    ...(current < total - 2 ? [null] : []),
    total,
  ];
}

/** 보유·보관 작품 전체를 거르고 정렬해 100편씩 보는 표 */
export default function FlayAllView() {
  const [items, setItems] = useState<Item[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [version, setVersion] = useState(0);
  const [filter, setFilter] = useState(() => ({
    keyword: localStorage.getItem(KEYS.keyword) ?? "",
    ranks: (localStorage.getItem(KEYS.ranks) ?? "").split(",").filter(Boolean).map(Number),
    archive: readStored(KEYS.archive, false),
  }));
  const [sort, setSort] = useState(() => ({
    column: readStored(KEYS.column, 4),
    direction: readStored(KEYS.direction, -1),
  }));
  const [page, setPage] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const searchTimer = useRef<number>(undefined);

  useEffect(() => {
    let live = true;
    loadItems()
      .then((list) => {
        if (!live) return;
        setItems(list);
        setPage(0);
        setStatus("ready");
      })
      .catch((error) => {
        console.error(error);
        if (live) setStatus("failed");
      });
    return () => {
      live = false;
    };
  }, [version]);

  useEffect(() => {
    localStorage.setItem(KEYS.keyword, filter.keyword);
    localStorage.setItem(KEYS.ranks, filter.ranks.join(","));
    writeStored(KEYS.archive, filter.archive);
    writeStored(KEYS.column, sort.column);
    writeStored(KEYS.direction, sort.direction);
  }, [filter, sort]);

  useEffect(() => () => clearTimeout(searchTimer.current), []);

  // 검색어를 칠 때마다 다시 정렬하지 않도록 정렬한 뒤에 거른다
  const sorted = useMemo(() => {
    const { compare } = COLUMNS[sort.column];
    return items.toSorted((a, b) => sort.direction * compare(a.flay, b.flay));
  }, [items, sort]);
  const found = useMemo(() => {
    const keyword = filter.keyword.toLowerCase().trim();
    return sorted.filter(
      ({ flay, text }) =>
        (filter.archive || !flay.archive) &&
        (filter.ranks.length === 0 || filter.ranks.includes(flay.video.rank)) &&
        text.includes(keyword)
    );
  }, [sorted, filter]);
  const totalPages = Math.ceil(found.length / PAGE_SIZE);

  const changeFilter = (next: Partial<typeof filter>) => {
    setFilter((prev) => ({ ...prev, ...next }));
    setPage(0);
  };
  const onSearch = (keyword: string) => {
    clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => changeFilter({ keyword }), SEARCH_DELAY_MS);
  };
  const changeSort = (column: number) => {
    setSort({ column, direction: column === sort.column ? -sort.direction : 1 });
    setPage(0);
  };
  /** 쪽을 옮기고 표의 처음으로 올라간다. 없는 쪽이면 그대로 둔다 */
  const go = (next: number) => {
    if (next < 0 || next >= totalPages) return;
    setPage(next);
    tableRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
    if (e.key === "F5") {
      e.preventDefault();
      setStatus("loading");
      setVersion((v) => v + 1);
    } else if (e.ctrlKey && e.key === "f") {
      e.preventDefault();
      searchRef.current?.focus();
    } else if (!e.ctrlKey && !e.altKey && !e.metaKey && e.target !== searchRef.current) {
      if (e.key === "ArrowLeft") go(page - 1);
      if (e.key === "ArrowRight") go(page + 1);
    }
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKeyDown(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <main className={styles.main}>
      <header>
        <div className={styles.filter}>
          <div>
            <input
              ref={searchRef}
              type="text"
              placeholder="검색어"
              spellCheck={false}
              autoComplete="off"
              defaultValue={filter.keyword}
              onChange={(e) => onSearch(e.target.value)}
            />
          </div>
          <div>
            <span>Rank:</span>
            {RANKS.map((rank) => (
              <Fragment key={rank}>
                <input
                  type="checkbox"
                  id={`rank-${rank}`}
                  checked={filter.ranks.includes(rank)}
                  onChange={(e) =>
                    changeFilter({
                      ranks: RANKS.filter((r) =>
                        r === rank ? e.target.checked : filter.ranks.includes(r)
                      ),
                    })
                  }
                />
                <label htmlFor={`rank-${rank}`}>{rank}</label>
              </Fragment>
            ))}
          </div>
          <div>
            <input
              type="checkbox"
              id="show-archive"
              checked={filter.archive}
              onChange={(e) => changeFilter({ archive: e.target.checked })}
            />
            <label htmlFor="show-archive">Archive</label>
          </div>
        </div>
        <p>
          Total <strong>{found.length}</strong> items
        </p>
      </header>

      <table ref={tableRef}>
        <thead>
          <tr>
            {COLUMNS.map(({ label }, i) => (
              <th
                key={label}
                aria-sort={
                  i !== sort.column ? undefined : sort.direction === 1 ? "ascending" : "descending"
                }
              >
                <button type="button" onClick={() => changeSort(i)}>
                  {label}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {found.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(({ flay }) => (
            <tr key={flay.opus} data-archive={flay.archive || undefined}>
              <td>{flay.studio}</td>
              <td>
                <button type="button" onClick={() => popupFlay(flay.opus)}>
                  {flay.opus}
                </button>
              </td>
              <td>{flay.title}</td>
              <td>
                {flay.actressList.map((name, i) => (
                  <Fragment key={i}>
                    {i > 0 && ", "}
                    <button type="button" onClick={() => popupActress(name)}>
                      {name}
                    </button>
                  </Fragment>
                ))}
              </td>
              <td>{flay.release}</td>
              <td>{flay.video.rank}</td>
              <td>{flay.video.likes.length}</td>
              <td>{flay.score}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {status !== "ready" && (
        <div role="status" className={styles.status} data-failed={status === "failed" || undefined}>
          {status === "loading" ? "불러오는 중입니다" : "불러오지 못했습니다"}
        </div>
      )}

      <footer>
        <button type="button" disabled={page === 0} onClick={() => go(page - 1)}>
          Prev
        </button>
        <div>
          {pageNumbers(page + 1, totalPages).map((n, i) =>
            n === null ? (
              <span key={`gap-${i}`}>...</span>
            ) : (
              <button
                key={n}
                type="button"
                aria-current={n === page + 1 ? "page" : undefined}
                onClick={() => go(n - 1)}
              >
                {n}
              </button>
            )
          )}
        </div>
        <button type="button" disabled={page >= totalPages - 1} onClick={() => go(page + 1)}>
          Next
        </button>
      </footer>
    </main>
  );
}
