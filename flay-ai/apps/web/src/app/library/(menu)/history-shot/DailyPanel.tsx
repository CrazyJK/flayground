"use client";

import { useEffect, useState } from "react";
import FlayCardByOpus, { FlayCard } from "../../_components/FlayCard";
import { useLibraryEvent } from "../../_lib/events";
import { dayOfWeek, formatDate } from "../../_lib/format";
import { getFullyFlay } from "../../_lib/query";
import type { FullyFlay } from "../../_lib/types";
import { getPlaysByDay, refDate } from "../history-play/plays";
import Hero from "./Hero";
import styles from "./history-shot.module.css";

const PAGE_DAYS = 14;
const HEATMAP_DAYS = 84;
const EXCLUDE = ["tag", "comment", "files"] as const;
const NONE: string[] = [];

/** 오늘에서 `days` 일 전 날짜(yyyy-MM-dd) */
function dateBefore(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return formatDate(date, "yyyy-MM-dd");
}

/** 오늘(아직 없으면 어제)까지 하루도 빠지지 않고 재생한 날 수 */
function streakOf(plays: Map<string, string[]>): number {
  const start = plays.has(dateBefore(0)) ? 0 : 1;
  let days = 0;
  while (plays.has(dateBefore(start + days))) days++;
  return days;
}

/** 하루 재생 수를 다섯 단계로 나눈다 */
const levelOf = (count: number): number =>
  count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 6 ? 3 : 4;

/** 날짜별 재생·shot 기록. 최근 14일부터 보이고 버튼을 누르면 14일씩 더 거슬러 간다 */
export default function DailyPanel() {
  const [plays, setPlays] = useState<Map<string, string[]> | null>(null);
  const [days, setDays] = useState(PAGE_DAYS);

  useEffect(() => {
    let live = true;
    getPlaysByDay()
      .then((loaded) => {
        if (live) setPlays(loaded);
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, []);
  if (!plays) return null;

  let total = 0;
  let [bestDate, bestCount] = ["-", 0];
  for (const [date, { length }] of plays) {
    total += length;
    if (length > bestCount) [bestDate, bestCount] = [date, length];
  }
  const heatmap = Array.from({ length: HEATMAP_DAYS }, (_, i) => dateBefore(HEATMAP_DAYS - 1 - i));

  return (
    <div className={styles.panel}>
      <Hero
        title="Shot Diary"
        description="매일의 플레이 흔적을 따라가는 일지"
        stats={[
          [total, "누적 플레이"],
          [plays.size, "활동일"],
          [bestCount, `최다 ${bestDate}`],
          [streakOf(plays), "현재 스트릭(일)"],
        ]}
        className={styles.dailyHero}
      >
        <div className={styles.heatmap} aria-label={`최근 ${HEATMAP_DAYS}일 활동`}>
          <div className={styles.cells}>
            {heatmap.map((date) => {
              const count = plays.get(date)?.length ?? 0;
              return <i key={date} data-level={levelOf(count)} title={`${date} · ${count}편`} />;
            })}
          </div>
          <div className={styles.legend}>
            <span>적음</span>
            {[0, 1, 2, 3, 4].map((level) => (
              <i key={level} data-level={level} />
            ))}
            <span>많음</span>
          </div>
        </div>
      </Hero>
      <section className={styles.timeline}>
        {Array.from({ length: days }, (_, i) => dateBefore(i)).map((date) => (
          <Day key={date} date={date} opusList={plays.get(date) ?? NONE} />
        ))}
      </section>
      <button type="button" className={styles.more} onClick={() => setDays(days + PAGE_DAYS)}>
        더 거슬러 가기
        <small>+{PAGE_DAYS}일</small>
      </button>
    </div>
  );
}

/** 하루 — 재생한 작품 카드와, 그날 shot 한 비율. 재생이 없는 날은 한 줄로 줄인다 */
function Day({ date, opusList }: { date: string; opusList: string[] }) {
  const [cards, setCards] = useState<{ opus: string; data: FullyFlay | null }[]>([]);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (opusList.length === 0) return;
    const abort = new AbortController();
    Promise.all(
      opusList.map(async (opus) => ({ opus, data: await getFullyFlay(opus, abort.signal) }))
    )
      .then((loaded) => {
        if (!abort.signal.aborted) setCards(loaded);
      })
      .catch((error) => {
        if (!abort.signal.aborted) console.error(error);
      });
    return () => abort.abort();
  }, [opusList, version]);

  useLibraryEvent((event) => {
    const changed =
      event.type === "FLAY" || event.type === "VIDEO"
        ? opusList.includes(event.data.opus)
        : event.type === "ACTRESS" &&
          cards.some(({ data }) => data?.flay.actressList.includes(event.data.name));
    if (changed) setVersion((v) => v + 1);
  });

  const isShot = (data: FullyFlay | null) =>
    data?.flay.video.likes.some((time) => refDate(time) === date) ?? false;
  const shots = cards.filter(({ data }) => isShot(data)).length;
  const ratio = opusList.length > 0 ? Math.round((shots / opusList.length) * 100) : 0;
  const [year, month, day] = date.split("-");

  return (
    <article
      className={styles.day}
      data-empty={opusList.length === 0 || undefined}
      data-shot={shots > 0 || undefined}
    >
      <header>
        <span>{dayOfWeek(date)}</span>
        <b>{day}</b>
        <span className={styles.month}>
          {year}.{month}
        </span>
      </header>
      <div className={styles.body}>
        {opusList.length === 0 ? (
          <p className={styles.meta}>· 조용한 하루 ·</p>
        ) : (
          <p className={styles.meta}>
            <span className={styles.badge}>▶ {opusList.length}편</span>
            {cards.length > 0 && (
              <>
                <span className={styles.badge} data-active>
                  ♥ {shots}샷
                </span>
                <span className={styles.gauge} title={`샷 비율 ${ratio}%`}>
                  <i style={{ width: `${ratio}%` }} />
                </span>
                {ratio}%
              </>
            )}
          </p>
        )}
        <div className={styles.cards}>
          {cards.map(({ opus, data }) => (
            <div key={opus} data-shot={isShot(data) || undefined}>
              {data ? <FlayCard data={data} exclude={EXCLUDE} /> : <FlayCardByOpus opus={opus} />}
            </div>
          ))}
        </div>
      </div>
    </article>
  );
}
