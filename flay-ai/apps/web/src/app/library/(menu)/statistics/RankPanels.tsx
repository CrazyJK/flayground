/** 작품을 랭크별로 나누어 작은 표시로 늘어놓는 탭들 */
import { memo, useMemo } from "react";
import FlayMarker from "../../_components/FlayMarker";
import { prettySize } from "../../_lib/format";
import type { Flay } from "../../_lib/types";
import styles from "./statistics.module.css";

const RANKS = [-1, 0, 1, 2, 3, 4, 5];

const totalSize = (list: Flay[]) => prettySize(list.reduce((sum, { length }) => sum + length, 0));

/** 작품 표시들. 한 묶음에 같은 작품이 두 번 들 수 있어 순서로 구분한다 */
const markers = (list: Flay[]) => list.map((flay, i) => <FlayMarker key={i} flay={flay} />);

/** 랭크마다 작품 수와 용량, 작품들 */
export const RankGroup = memo(function RankGroup({ list }: { list: Flay[] }) {
  return (
    <ul className="grid gap-4">
      {RANKS.toReversed().map((rank) => {
        const flays = list.filter((flay) => flay.video.rank === rank);
        const [size, unit] = totalSize(flays);
        return (
          <li key={rank}>
            <h2 className="flex items-baseline gap-4 text-xl font-semibold">
              Rank {rank}
              {flays.length > 0 && (
                <>
                  <span className="ml-auto text-[0.9rem]">{flays.length} Flay</span>
                  <span className="w-20 text-right text-[0.9rem]">
                    {size} <small>{unit}</small>
                  </span>
                </>
              )}
            </h2>
            <div className="flex flex-wrap items-baseline pt-2 pl-4">{markers(flays)}</div>
          </li>
        );
      })}
    </ul>
  );
});

/**
 * 줄마다 작품을 랭크별 칸에 나누어 담은 표
 * @param head 첫 칸의 제목
 * @param rows 줄 이름과 그 줄의 작품들
 */
function RankGrid({ head, rows }: { head: string; rows: [name: string, list: Flay[]][] }) {
  return (
    <div className={styles.rankGrid}>
      <div>{head}</div>
      {RANKS.map((rank) => (
        <div key={rank}>Rank {rank}</div>
      ))}
      {rows.map(([name, list]) => [
        <div key={name} className="flex justify-between">
          {name}
          <small>
            ({list.filter((flay) => flay.video.likes.length > 0).length}/{list.length})
          </small>
        </div>,
        ...RANKS.map((rank) => {
          const flays = list.filter((flay) => flay.video.rank === rank);
          const title =
            flays.length > 0 ? `${flays.length} Flay, ${totalSize(flays).join(" ")}` : undefined;
          return (
            <div key={`${name}/${rank}`} title={title} className="flex flex-wrap content-start">
              {markers(flays)}
            </div>
          );
        }),
      ])}
    </div>
  );
}

/** `yyyy.MM` 을 이어진 번호로 바꾼다 */
const monthIndex = (release: string) =>
  Number(release.slice(0, 4)) * 12 + Number(release.slice(5, 7)) - 1;

/** 발매한 달마다 랭크별 작품. 최근 달이 위이고 작품이 없는 달도 보인다 */
export const Timeline = memo(function Timeline({ list }: { list: Flay[] }) {
  const rows = useMemo(() => {
    if (list.length === 0) return [];
    const byMonth = Map.groupBy(list, ({ release }) => monthIndex(release));
    const last = monthIndex(list[list.length - 1].release);
    const count = last - monthIndex(list[0].release) + 1;
    return Array.from({ length: count }, (_, i): [string, Flay[]] => {
      const index = last - i;
      const month = String((index % 12) + 1).padStart(2, "0");
      return [`${Math.floor(index / 12)}.${month}`, byMonth.get(index) ?? []];
    });
  }, [list]);
  return <RankGrid head="Date" rows={rows} />;
});

/**
 * 발매한 해의 배우 나이마다 랭크별 작품. 태어난 해를 모르면 0
 * @param births 배우 이름 → 태어난 해
 */
export const ActressAge = memo(function ActressAge({
  list,
  births,
}: {
  list: Flay[];
  births: Map<string, number>;
}) {
  const rows = useMemo(() => {
    const byAge = new Map<number, Flay[]>();
    for (const flay of list) {
      const year = parseInt(flay.release);
      for (const name of flay.actressList) {
        const age = year - (births.get(name) ?? NaN) + 1 || 0;
        const flays = byAge.get(age);
        if (flays) flays.push(flay);
        else byAge.set(age, [flay]);
      }
    }
    return [...byAge]
      .sort(([a], [b]) => a - b)
      .map(([age, flays]): [string, Flay[]] => [String(age), flays]);
  }, [list, births]);
  return <RankGrid head="Age" rows={rows} />;
});
