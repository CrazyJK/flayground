"use client";

import { useEffect, useState } from "react";
import { formatDate, toTime } from "../../_lib/format";
import { deletePlayTime, listPlayTimes, type PlayTimeRecord } from "../../_lib/playTime";
import { popupFlay } from "../../_lib/popup";
import { existsFlayList } from "../../_lib/query";
import styles from "./play-record.module.css";

/** 이만큼(px) 내려가면 맨 위로 가는 버튼이 나온다 */
const SCROLL_TOP_FROM = 300;
/** 차례대로 나타나는 효과를 주는 줄 수. 그 뒤는 한꺼번에 나타난다 */
const STAGGERED_ROWS = 20;

const percentOf = ({ time, duration }: PlayTimeRecord) => Math.round((time / duration) * 100);

/** 볼 수 있는 기록만 최근 순으로 불러온다. 이제 없는 작품의 기록은 지운다 */
async function loadRecords(): Promise<PlayTimeRecord[]> {
  const records = await listPlayTimes();
  const exists = await existsFlayList(records.map((record) => record.opus));
  await Promise.all(
    records.filter(({ opus }) => exists[opus] === false).map(({ opus }) => deletePlayTime(opus))
  );
  // 길이를 모르는 채 저장된 기록은 얼마나 봤는지 알 수 없어 뺀다
  return records.filter(
    ({ opus, time, duration }) => exists[opus] && Number.isFinite(time) && Number.isFinite(duration)
  );
}

/** 맨 위로 가는 버튼 */
function ScrollTopButton() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > SCROLL_TOP_FROM);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return (
    <button
      type="button"
      title="맨 위로"
      className={styles.top}
      data-visible={visible || undefined}
      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
    >
      ↑
    </button>
  );
}

/** 브라우저에 남은 재생 기록을 보이는 화면. 누르면 작품 창이 열린다 */
export default function PlayRecordView() {
  const [records, setRecords] = useState<PlayTimeRecord[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [sort, setSort] = useState<"date" | "progress">("date");

  useEffect(() => {
    let live = true;
    loadRecords()
      .then((loaded) => {
        if (live) setRecords(loaded);
      })
      .catch((error) => {
        console.error(error);
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  const found = (records ?? []).filter(({ opus }) =>
    opus.toLowerCase().includes(keyword.toLowerCase())
  );
  if (sort === "progress") found.sort((a, b) => percentOf(b) - percentOf(a));

  return (
    <main>
      <header className={styles.header}>
        <h1>재생 기록 {records && <small>({records.length})</small>}</h1>
        <div>
          <input
            type="search"
            placeholder="작품 검색..."
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          <div className={styles.sorts}>
            <button type="button" aria-pressed={sort === "date"} onClick={() => setSort("date")}>
              최근순
            </button>
            <button
              type="button"
              aria-pressed={sort === "progress"}
              onClick={() => setSort("progress")}
            >
              진행률순
            </button>
          </div>
        </div>
      </header>

      {!records && (
        <p className={styles.message}>
          {failed ? "재생 기록을 불러오지 못했습니다" : "데이터 로딩 중..."}
        </p>
      )}
      {records?.length === 0 && <p className={styles.message}>재생 기록이 없습니다</p>}
      {/* 차례를 바꾸면 새로 그려서 나타나는 효과를 다시 준다 */}
      <ol key={sort} className={styles.list}>
        {found.map((record, i) => {
          const { opus, time, duration, lastPlayed } = record;
          const percent = `${percentOf(record)}%`;
          return (
            <li key={opus} style={{ animationDelay: `${Math.min(i, STAGGERED_ROWS) * 50}ms` }}>
              <button type="button" onClick={() => popupFlay(opus)}>
                <span className={styles.opus}>{opus}</span>
                <span className={styles.progress} title={`마지막 재생 위치: ${toTime(time)}`}>
                  <span className={styles.bar}>
                    <span style={{ width: percent }} />
                    <i style={{ left: percent }} />
                  </span>
                  <span className={styles.times}>
                    <span className={styles.current} style={{ left: percent }}>
                      {toTime(time)}
                    </span>
                    <span>{toTime(duration)}</span>
                  </span>
                </span>
                <span className={styles.date}>{formatDate(lastPlayed, "yy.MM.dd HH:mm")}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <ScrollTopButton />
    </main>
  );
}
