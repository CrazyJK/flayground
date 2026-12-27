import { memo, useMemo, useState } from "react";
import { popupActress, popupStudio } from "../../_lib/popup";
import type { Flay } from "../../_lib/types";
import styles from "./statistics.module.css";

interface Row {
  name: string;
  size: number;
  shot: number;
  avg: number;
  sum: number;
}

const COLUMNS = [
  { key: "name", label: "Name", title: "이름" },
  { key: "size", label: "Flay", title: "작품 수" },
  { key: "shot", label: "Shot", title: "좋아요가 있는 작품 수" },
  { key: "avg", label: "Avg", title: "평균 랭크" },
] as const;
type SortKey = (typeof COLUMNS)[number]["key"];
type Direction = "none" | "asc" | "desc";

/** 제목을 누를 때마다 바뀌는 차례 */
const NEXT = { none: "asc", asc: "desc", desc: "none" } as const;
const ARROW = { none: "↕", asc: "↑", desc: "↓" } as const;
const ARIA = { none: "none", asc: "ascending", desc: "descending" } as const;

/**
 * 이름별로 작품을 세어 평균 랭크가 높은 순으로 늘어놓는다.
 * @param namesOf 작품에서 이름을 꺼내는 함수
 */
function countByName(list: Flay[], namesOf: (flay: Flay) => string[]): Row[] {
  const rows = new Map<string, Row>();
  for (const flay of list) {
    for (const name of namesOf(flay)) {
      const row = rows.get(name) ?? { name, size: 0, shot: 0, avg: 0, sum: 0 };
      row.size += 1;
      row.sum += flay.video.rank;
      if (flay.video.likes.length > 0) row.shot += 1;
      rows.set(name, row);
    }
  }
  return [...rows.values()]
    .map((row) => ({ ...row, avg: row.sum / row.size }))
    .sort((a, b) => b.avg - a.avg || b.sum - a.sum);
}

/** 정렬할 수 있는 이름별 표. 처음에는 Shot 이 많은 순 */
function NameTable({
  title,
  rows,
  onOpen,
}: {
  title: string;
  rows: Row[];
  onOpen: (name: string) => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; direction: Direction }>({
    key: "shot",
    direction: "desc",
  });
  const sorted = useMemo(() => {
    const { key, direction } = sort;
    if (direction === "none") return rows;
    const sign = direction === "asc" ? 1 : -1;
    return rows.toSorted((a, b) =>
      key === "name" ? sign * a.name.localeCompare(b.name) : sign * (a[key] - b[key])
    );
  }, [rows, sort]);

  return (
    <section>
      <h2 className="text-2xl font-semibold tracking-tight">{title}</h2>
      <table className={styles.names}>
        <thead>
          <tr>
            {COLUMNS.map(({ key, label, title: hint }) => {
              const direction = sort.key === key ? sort.direction : "none";
              return (
                <th key={key} title={hint} aria-sort={ARIA[direction]}>
                  <button
                    type="button"
                    onClick={() => setSort({ key, direction: NEXT[direction] })}
                  >
                    {label}
                    <span>{ARROW[direction]}</span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map(({ name, size, shot, avg }) => (
            <tr key={name}>
              <td>
                <button type="button" onClick={() => onOpen(name)}>
                  {name}
                </button>
              </td>
              <td>{size}</td>
              <td>{shot}</td>
              <td>{avg.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/**
 * 제작사별·배우별 작품 수와 평균 랭크. 이름을 누르면 정한 기간으로 창을 연다.
 * @param start 발매일 시작(`yyyy.MM.dd`, 없으면 빈 문자열)
 * @param end 발매일 끝
 */
export default memo(function StudioActress({
  list,
  start,
  end,
}: {
  list: Flay[];
  start: string;
  end: string;
}) {
  const studios = useMemo(() => countByName(list, (flay) => [flay.studio]), [list]);
  const actresses = useMemo(() => countByName(list, (flay) => flay.actressList), [list]);
  return (
    <div className="mx-auto grid max-w-[1080px] grid-cols-2">
      <NameTable title="Studio" rows={studios} onOpen={(name) => popupStudio(name, start, end)} />
      <NameTable
        title="Actress"
        rows={actresses}
        onOpen={(name) => popupActress(name, start, end)}
      />
    </div>
  );
});
