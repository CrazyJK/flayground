"use client";

import { useEffect, useMemo, useState } from "react";
import EChart, { type ChartOption } from "../../_components/EChart";
import { popupActress, popupStudio } from "../../_lib/popup";
import { getActressAll, getArchiveAll, getFlayAll, getHistoriesByAction } from "../../_lib/query";
import type { Flay } from "../../_lib/types";
import {
  actressNames,
  countMonths,
  countRanks,
  monthBars,
  nameTreemap,
  rankPie,
  topNames,
} from "./charts";

interface Loaded<T> {
  data?: T;
  failed?: boolean;
}

/**
 * 화면이 뜰 때 한 번 불러온다.
 * @param load 불러오는 함수(모듈에 둔 고정 함수)
 */
function useLoaded<T>(load: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({});
  useEffect(() => {
    let live = true;
    load()
      .then((data) => {
        if (live) setState({ data });
      })
      .catch((error) => {
        console.error(error);
        if (live) setState({ failed: true });
      });
    return () => {
      live = false;
    };
  }, [load]);
  return state;
}

/** 지난 날수를 `N년 M개월 전` 으로 적는다 */
function formatSince(days: number): string {
  if (days < 1) return "오늘";
  if (days < 30) return `${days}일 전`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}개월 전`;
  const rest = months % 12;
  return `${Math.floor(months / 12)}년${rest > 0 ? ` ${rest}개월` : ""} 전`;
}

/** 마지막으로 재생한 때와 재생 기록이 시작된 때 */
async function loadPlayHistory(): Promise<Row[]> {
  const list = await getHistoriesByAction("PLAY");
  if (list.length === 0) {
    return [
      ["마지막 플레이", "-"],
      ["히스토리 시작", "-"],
    ];
  }
  const started = new Date(list[list.length - 1].date.replace(" ", "T")).getTime();
  return [
    ["마지막 플레이", list[0].date.slice(0, 16)],
    ["히스토리 시작", formatSince(Math.floor((Date.now() - started) / 86_400_000))],
  ];
}

type Row = [label: string, value: string];

/** 작품마다 뽑은 값의 평균 */
const average = (list: Flay[], pick: (flay: Flay) => number) =>
  list.length > 0 ? list.reduce((sum, flay) => sum + pick(flay), 0) / list.length : 0;

/** 보유 작품 요약 */
const instanceRows = (list: Flay[]): Row[] => [
  ["Total", list.length.toLocaleString()],
  ["Liked", list.filter((f) => f.video.likes.length > 0).length.toLocaleString()],
  ["평균 Score", average(list, (f) => f.score).toFixed(1)],
  [
    "평균 Rank",
    average(
      list.filter((f) => f.video.rank > 0),
      (f) => f.video.rank
    ).toFixed(1),
  ],
  ["총 용량", `${(list.reduce((sum, f) => sum + f.length, 0) / 1024 ** 4).toFixed(2)} TB`],
  ["자막 보유", list.filter((f) => f.files.subtitles.length > 0).length.toLocaleString()],
];

/** 보관 작품 요약 */
const archiveRows = (list: Flay[]): Row[] => {
  const years = list.map((f) => parseInt(f.release.slice(0, 4))).filter((year) => !isNaN(year));
  const range = years.length > 0 ? `${Math.min(...years)} ~ ${Math.max(...years)}` : "-";
  return [
    ["Total", list.length.toLocaleString()],
    ["Release 범위", range],
    ["평균 재생", `${average(list, (f) => f.video.play).toFixed(1)}회`],
  ];
};

/** 제목이 붙은 카드 */
function Card({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-[18px] border border-border bg-card px-6 py-5">
      <h2 className="mb-2 font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

/** 불러오는 동안 자리를 채우는 막대 */
const Bone = ({ className }: { className: string }) => (
  <div className={`animate-pulse rounded-md bg-muted ${className}`} />
);

/**
 * 이름과 값을 한 줄씩 적은 목록. 값이 아직 없으면 자리만 보인다.
 * @param count 자리만 보일 때의 줄 수
 */
function Rows({ rows, failed, count }: { rows?: Row[]; failed?: boolean; count: number }) {
  if (failed) return <p className="text-sm text-destructive">데이터를 불러오지 못했습니다</p>;
  if (!rows) {
    return Array.from({ length: count }, (_, i) => (
      <div key={i} className="flex h-6 items-center justify-between">
        <Bone className="h-3 w-[35%]" />
        <Bone className={i % 2 === 0 ? "h-3 w-1/5" : "h-3 w-[12%]"} />
      </div>
    ));
  }
  return (
    <dl className="text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between py-[0.15rem]">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 제목이 붙은 차트 한 칸 */
function ChartCell({
  title,
  option,
  onClick,
}: {
  title: string;
  option: ChartOption;
  onClick?: (name: string) => void;
}) {
  return (
    <div className="min-w-0">
      <h3 className="mb-1.5 text-center text-xs font-semibold text-muted-foreground">{title}</h3>
      <EChart
        option={option}
        onClick={({ name }) => name && onClick?.(name)}
        className="h-[300px] w-full text-xs"
      />
    </div>
  );
}

const CHART_ROW = "mt-3 grid grid-cols-3 gap-3 border-t border-dashed border-border pt-2";

/** 랭크·스튜디오·배우 차트 세 칸 */
function FlayCharts({ list }: { list: Flay[] }) {
  const { ranks, studios, actresses } = useMemo(
    () => ({
      ranks: rankPie(countRanks(list)),
      studios: nameTreemap(topNames(list.map((flay) => flay.studio))),
      actresses: nameTreemap(topNames(actressNames(list))),
    }),
    [list]
  );
  return (
    <div className={CHART_ROW}>
      <ChartCell title="Rank 분포" option={ranks} />
      <ChartCell title="상위 스튜디오" option={studios} onClick={(name) => popupStudio(name)} />
      <ChartCell title="상위 배우" option={actresses} onClick={(name) => popupActress(name)} />
    </div>
  );
}

/** 작품 목록 하나의 요약과 차트 */
function FlaySummary({
  title,
  loaded: { data, failed },
  summarize,
  count,
}: {
  title: string;
  loaded: Loaded<Flay[]>;
  summarize: (list: Flay[]) => Row[];
  count: number;
}) {
  return (
    <Card title={title}>
      <Rows rows={data && summarize(data)} failed={failed} count={count} />
      {data && <FlayCharts list={data} />}
      {!data && !failed && (
        <div className={CHART_ROW}>
          {[0, 1, 2].map((i) => (
            <Bone key={i} className="h-[300px]" />
          ))}
        </div>
      )}
    </Card>
  );
}

/** 보유·보관 작품과 배우, 재생 기록을 한눈에 보는 첫 화면. 불러온 것부터 보인다 */
export default function DashboardView() {
  const instance = useLoaded(getFlayAll);
  const archive = useLoaded(getArchiveAll);
  const actress = useLoaded(getActressAll);
  const history = useLoaded(loadPlayHistory);
  const flayFailed = instance.failed || archive.failed;

  const actressRows = useMemo((): Row[] | undefined => {
    if (!instance.data || !archive.data || !actress.data) return undefined;
    const held = new Set(instance.data.flatMap((flay) => flay.actressList));
    const archived = new Set(archive.data.flatMap((flay) => flay.actressList));
    const all = actress.data;
    const count = (test: (name: string) => boolean) => all.filter((a) => test(a.name)).length;
    return [
      ["전체 배우", all.length.toLocaleString()],
      ["선호 배우", all.filter((a) => a.favorite).length.toLocaleString()],
      ["보유 중", count((name) => held.has(name)).toLocaleString()],
      ["아카이브", count((name) => !held.has(name) && archived.has(name)).toLocaleString()],
    ];
  }, [instance.data, archive.data, actress.data]);

  const release = useMemo(() => {
    if (!instance.data || !archive.data) return undefined;
    const list = [...instance.data, ...archive.data];
    return { total: list.length, option: monthBars(countMonths(list)) };
  }, [instance.data, archive.data]);

  return (
    <main className="mx-auto w-[1000px] px-3 pb-3">
      <h1 className="border-b border-border pt-4 pb-3 text-xl font-semibold tracking-tight">
        Flay Dashboard
      </h1>
      <div className="grid gap-3 py-3">
        <FlaySummary title="Instance" loaded={instance} summarize={instanceRows} count={6} />
        <FlaySummary title="Archive" loaded={archive} summarize={archiveRows} count={3} />
        <div className="grid grid-cols-2 gap-3">
          <Card title="Actress">
            <Rows rows={actressRows} failed={flayFailed || actress.failed} count={4} />
          </Card>
          <Card title="History">
            <Rows rows={history.data} failed={history.failed} count={2} />
          </Card>
        </div>
        <Card
          title={
            <>
              Release{" "}
              {release && (
                <small className="ml-1 text-muted-foreground">
                  {release.total.toLocaleString()}건
                </small>
              )}
            </>
          }
        >
          {release ? (
            <EChart option={release.option} className="h-[200px] w-full text-xs" />
          ) : flayFailed ? (
            <Rows failed count={0} />
          ) : (
            <Bone className="h-[200px]" />
          )}
        </Card>
      </div>
    </main>
  );
}
