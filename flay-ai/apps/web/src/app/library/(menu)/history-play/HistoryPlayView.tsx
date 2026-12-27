"use client";

import { Fragment, useEffect, useState } from "react";
import { formatDate } from "../../_lib/format";
import { getPlaysByDay } from "./plays";
import styles from "./history-play.module.css";

const PLAY_HEIGHT = 8;

/** 한 해의 모든 날짜(yyyy-MM-dd) */
function daysOfYear(year: number): string[] {
  const leap = new Date(year, 1, 29).getMonth() === 1;
  return Array.from({ length: leap ? 366 : 365 }, (_, i) =>
    formatDate(new Date(year, 0, i + 1), "yyyy-MM-dd")
  );
}

/** 하루에 재생한 작품 수를 해마다 한 줄의 막대로 보이는 화면. 막대에 마우스를 올리면 품번이 나온다 */
export default function HistoryPlayView() {
  const [plays, setPlays] = useState<Map<string, string[]>>(new Map());

  useEffect(() => {
    let live = true;
    getPlaysByDay()
      .then((days) => {
        if (live) setPlays(days);
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, []);

  const played = [...plays.keys()].sort();
  const first = Number(played[0]?.slice(0, 4) ?? 0);
  const last = Number(played.at(-1)?.slice(0, 4) ?? -1);
  const years = Array.from({ length: last - first + 1 }, (_, i) => last - i);

  return (
    <main>
      {years.map((year) => (
        <Fragment key={year}>
          <article className={styles.year}>
            {daysOfYear(year).map((day) => {
              const opusList = plays.get(day);
              return (
                <div
                  key={day}
                  style={{ height: (opusList?.length ?? 0) * PLAY_HEIGHT }}
                  title={opusList && `[${day}] ${opusList.length} played\n\n${opusList.join(", ")}`}
                />
              );
            })}
          </article>
          <h2 className={styles.legend}>{year}</h2>
        </Fragment>
      ))}
    </main>
  );
}
