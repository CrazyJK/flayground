/** 제작사·배우·태그 창이 함께 쓰는 작품 목록 불러오기와 집계 */
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useLibraryEvent, type LibraryEvent } from "../../_lib/events";
import type { Flay, Tag } from "../../_lib/types";

/** 관심 있는 알림이 온 횟수. 다시 불러올 때를 정하는 데 쓴다 */
export function useVersion(changed: (event: LibraryEvent) => boolean): number {
  const [version, setVersion] = useState(0);
  useLibraryEvent((event) => {
    if (changed(event)) setVersion((v) => v + 1);
  });
  return version;
}

/**
 * 창 위쪽에 보일 정보를 불러온다.
 * @param load 불러오는 함수
 * @param version 바뀌면 다시 불러온다
 * @returns 마지막으로 불러온 정보. 없는 대상이면 앞의 것을 그대로 둔다
 */
export function useInfo<T>(load: () => Promise<T | null>, version: number): T | null {
  const [info, setInfo] = useState<T | null>(null);
  const run = useEffectEvent(load);
  useEffect(() => {
    let live = true;
    run()
      .then((found) => {
        if (live && found) setInfo(found);
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, [version]);
  return info;
}

/**
 * 작품 목록을 불러온다. 창을 보는 동안 바뀐 등급·shot·태그는 따로 모아 두었다가 `sync` 때 반영한다.
 * 카드에서 값을 바꾸자마자 거르기에 걸려 그 카드가 사라지지 않게 하기 위해서다.
 * @param load 불러오는 함수
 * @param version 바뀌면 다시 불러온다
 */
export function useFlayList(load: () => Promise<Flay[]>, version = 0) {
  const [flays, setFlays] = useState<Flay[]>([]);
  const latest = useRef<Flay[]>([]);
  const run = useEffectEvent(load);

  useEffect(() => {
    let live = true;
    run()
      .then((list) => {
        if (!live) return;
        latest.current = list;
        setFlays(list);
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, [version]);

  useLibraryEvent((event) => {
    if (event.type !== "VIDEO") return;
    const { data } = event;
    latest.current = latest.current.map((flay) =>
      flay.opus === data.opus ? { ...flay, video: { ...flay.video, ...data } } : flay
    );
  });

  /** 거르는 조건을 바꿀 때 부른다 */
  const sync = () => setFlays(latest.current);
  return { flays, sync };
}

/** 보유 작품과 보관 작품을 최근 발매 순으로 합친다. 양쪽에 있으면 보유 작품만 남긴다 */
export const mergeFlays = (instance: Flay[], archive: Flay[]): Flay[] =>
  [...new Map([...archive, ...instance].map((flay) => [flay.opus, flay])).values()].sort((a, b) =>
    b.release.localeCompare(a.release)
  );

/** 발매일이 두 날짜 사이인지. 하나라도 비면 모두 통과 */
export const inPeriod = (flay: Flay, start: string | null, end: string | null): boolean =>
  !start || !end || (start < flay.release && flay.release < end);

/** 고른 태그가 하나라도 붙었는지. 고른 것이 없으면 모두 통과 */
export const hasAnyTag = (flay: Flay, tagIds: number[]): boolean =>
  tagIds.length === 0 || flay.video.tags.some((tag) => tagIds.includes(tag.id));

/** 작품들에 붙은 태그를 이름 순으로 */
export const tagsOf = (flays: Flay[]): Tag[] =>
  [...new Map(flays.flatMap((flay) => flay.video.tags).map((tag) => [tag.id, tag])).values()].sort(
    (a, b) => a.name.localeCompare(b.name)
  );

export const RANKS = [-1, 0, 1, 2, 3, 4, 5];

/** 등급별 보유·보관 작품 수와 평균 등급(1 이상만 셈) */
export function summarizeRank(flays: Flay[]) {
  const count = (list: Flay[]) => {
    const archive = list.filter((flay) => flay.archive).length;
    return { instance: list.length - archive, archive };
  };
  const rated = flays.filter((flay) => flay.video.rank > 0);
  const sum = rated.reduce((total, flay) => total + flay.video.rank, 0);
  return {
    byRank: RANKS.map((rank) => ({
      rank,
      ...count(flays.filter((flay) => flay.video.rank === rank)),
    })),
    total: count(flays),
    rated: rated.length,
    average: rated.length > 0 ? (sum / rated.length).toFixed(1) : "0",
  };
}
