"use client";

import { useEffect, useRef, useState } from "react";
import FlayMarker from "../../_components/FlayMarker";
import { Grid, GridControl, useGridColumn } from "../../_components/GridControl";
import { useLibraryEvent } from "../../_lib/events";
import { useTags } from "../../_lib/hooks";
import { getFlayListByTagId } from "../../_lib/query";
import { readStored, writeStored } from "../../_lib/storage";
import type { Flay } from "../../_lib/types";
import styles from "./flay-tag.module.css";

const STORAGE_KEY = "flay-tag-zones";
const EXCLUDE_GROUPS = ["grade", "screen", "etc"];

/** 태그를 끌어다 놓는 상자. `and` 는 모든 태그가, `or` 는 하나라도 붙은 작품만 남긴다 */
interface Zone {
  type: "and" | "or";
  tags: number[];
}

interface Result {
  flays: Flay[];
  rank: number | null;
  actress: string | null;
}
const EMPTY: Result = { flays: [], rank: null, actress: null };

/** 모든 상자를 통과한 작품을 최근 발매 순으로 */
function filterByZones(flays: Flay[], zones: Zone[]): Flay[] {
  const unique = [...new Map(flays.map((flay) => [flay.opus, flay])).values()];
  return unique
    .filter(({ video }) => {
      const has = (id: number) => video.tags.some((tag) => tag.id === id);
      return zones.every(({ type, tags }) => (type === "and" ? tags.every(has) : tags.some(has)));
    })
    .sort((a, b) => b.release.localeCompare(a.release));
}

/** 값마다 몇 번 나오는지 */
function countBy<T>(values: T[]): Map<T, number> {
  const counts = new Map<T, number>();
  values.forEach((value) => counts.set(value, (counts.get(value) ?? 0) + 1));
  return counts;
}

/** 등급·배우별 작품 수 줄. 고른 것을 다시 누르면 풀린다 */
function Stats<T extends string | number>({
  items,
  selected,
  prefix = "",
  onSelect,
}: {
  items: [T, number][];
  selected: T | null;
  prefix?: string;
  onSelect: (value: T | null) => void;
}) {
  if (items.length < 2) return null;
  return (
    <div className={styles.stats}>
      {items.map(([value, count]) => (
        <button
          key={value}
          type="button"
          aria-pressed={value === selected}
          onClick={() => onSelect(value === selected ? null : value)}
        >
          {prefix}
          {value} <small>{count}</small>
        </button>
      ))}
    </div>
  );
}

/** 태그를 and·or 상자에 끌어다 놓아 작품을 거르고, 등급·배우로 더 좁혀 보는 화면 */
export default function FlayTagView() {
  const { groups, tags } = useTags();
  const grid = useGridColumn();
  const [zones, setZones] = useState<Zone[]>(() => {
    const saved = readStored<Zone[]>(STORAGE_KEY, []);
    return saved.length > 0 ? saved : [{ type: "and", tags: [] }];
  });
  const [over, setOver] = useState<number | null>(null);
  const [result, setResult] = useState<Result>(EMPTY);
  const cache = useRef(new Map<number, Promise<Flay[]>>());

  useLibraryEvent(({ type }) => {
    if (type === "FLAY" || type === "VIDEO" || type === "TAG") cache.current.clear();
  });

  const tagGroups = groups.filter((group) => !EXCLUDE_GROUPS.includes(group.id));
  const groupIds = new Set(tagGroups.map((group) => group.id));
  const tagMap = new Map(tags.filter((tag) => groupIds.has(tag.group)).map((tag) => [tag.id, tag]));
  const used = new Set(zones.flatMap((zone) => zone.tags));

  // 지워진 태그와 빈 상자는 거르는 데 쓰지 않는다
  const query = JSON.stringify(
    zones
      .map((zone) => ({ ...zone, tags: zone.tags.filter((id) => tagMap.has(id)) }))
      .filter((zone) => zone.tags.length > 0)
  );
  useEffect(() => {
    const filters = JSON.parse(query) as Zone[];
    const ids = [...new Set(filters.flatMap((zone) => zone.tags))];
    let live = true;
    const load = (id: number) => {
      const list = cache.current.get(id) ?? getFlayListByTagId(id);
      cache.current.set(id, list);
      list.catch(() => cache.current.delete(id));
      return list;
    };
    Promise.all(ids.map(load))
      .then((lists) => {
        if (live) setResult({ ...EMPTY, flays: filterByZones(lists.flat(), filters) });
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, [query]);

  const change = (next: Zone[]) => {
    setZones(next);
    writeStored(STORAGE_KEY, next);
  };
  const drop = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    setOver(null);
    const id = Number(e.dataTransfer.getData("text/plain"));
    if (!tagMap.has(id) || zones[index].tags.includes(id)) return;
    change(
      zones.map((zone, i) => {
        const rest = zone.tags.filter((tag) => tag !== id);
        return { ...zone, tags: i === index ? [...rest, id] : rest };
      })
    );
  };

  const { flays, rank, actress } = result;
  const shown = flays.filter(
    (flay) =>
      (rank === null || flay.video.rank === rank) &&
      (actress === null || flay.actressList.includes(actress))
  );

  return (
    <>
      <header className={styles.header}>
        <div className={styles.tags}>
          {tagGroups.map((group) => (
            <div key={group.id} title={group.name}>
              {tags
                .filter((tag) => tag.group === group.id)
                .map((tag) => (
                  <span
                    key={tag.id}
                    title={tag.description}
                    draggable={!used.has(tag.id)}
                    data-used={used.has(tag.id) || undefined}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "copy";
                      e.dataTransfer.setData("text/plain", String(tag.id));
                    }}
                  >
                    {tag.name}
                  </span>
                ))}
            </div>
          ))}
        </div>
        <div className={styles.zones}>
          {zones.map((zone, index) => (
            <div
              key={index}
              className={styles.zone}
              title={zone.type === "and" ? "모두 붙은 작품" : "하나라도 붙은 작품"}
              data-type={zone.type}
              data-over={over === index || undefined}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(index);
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(e) => drop(e, index)}
            >
              {zone.tags.map((id) => {
                const tag = tagMap.get(id);
                return (
                  tag && (
                    <span key={id} title={tag.description}>
                      {tag.name}
                      <button
                        type="button"
                        title="태그 빼기"
                        onClick={() =>
                          change(
                            zones.map((z) => ({ ...z, tags: z.tags.filter((tag) => tag !== id) }))
                          )
                        }
                      >
                        ✕
                      </button>
                    </span>
                  )
                );
              })}
              <button
                type="button"
                title="상자 지우기"
                className={styles.removeZone}
                onClick={() => change(zones.filter((_, i) => i !== index))}
              >
                ✕
              </button>
            </div>
          ))}
          <div className={styles.addZone}>
            {(["and", "or"] as const).map((type) => (
              <button
                key={type}
                type="button"
                title="상자 추가"
                onClick={() => change([...zones, { type, tags: [] }])}
              >
                {type.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
        <Stats
          prefix="Rank "
          items={[...countBy(flays.map((flay) => flay.video.rank))].sort((a, b) => a[0] - b[0])}
          selected={rank}
          onSelect={(value) => setResult({ ...result, rank: value })}
        />
        <Stats
          items={[...countBy(flays.flatMap((flay) => flay.actressList))].sort((a, b) =>
            a[0].localeCompare(b[0])
          )}
          selected={actress}
          onSelect={(value) => setResult({ ...result, actress: value })}
        />
      </header>
      <main>
        <Grid column={grid.column} className={styles.list}>
          {shown.map((flay) => (
            <FlayMarker key={flay.opus} flay={flay} cover />
          ))}
        </Grid>
      </main>
      <footer className={styles.footer}>
        <span>{shown.length}</span>
        <GridControl {...grid} />
      </footer>
    </>
  );
}
