"use client";

import { createContext, Fragment, use, useEffect, useMemo, useRef, useState } from "react";
import FlayMarker from "../../_components/FlayMarker";
import * as action from "../../_lib/action";
import { coverUrl, getJson } from "../../_lib/client";
import { useLibraryEvent } from "../../_lib/events";
import { notify } from "../../_lib/notify";
import { popupActress, popupFlay } from "../../_lib/popup";
import { getFlayListByScore } from "../../_lib/query";
import type { Flay } from "../../_lib/types";
import styles from "./batch.module.css";

/** 점수가 낮은 작품을 지울지 정하는 배치 옵션 */
const LOWER_SCORE = "S";

const BatchLog = createContext<string[]>([]);

/** 다른 탭을 보는 동안에도 일괄 작업의 진행 알림을 모은다 */
export function BatchLogProvider({ children }: { children: React.ReactNode }) {
  const [lines, setLines] = useState<string[]>([]);
  useLibraryEvent((event) => {
    if (event.type !== "MESSAGE" || event.data.type !== "Batch") return;
    const line = event.data.message ?? "";
    setLines((prev) => [...prev, line]);
  });
  return <BatchLog value={lines}>{children}</BatchLog>;
}

/** 진행 알림 — 새 줄이 오면 그 줄까지 내려간다 */
function LogLines() {
  const lines = use(BatchLog);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (lines.length > 0) end.current?.scrollIntoView();
  }, [lines]);
  return (
    <>
      <pre className={styles.log}>{lines.join("\n")}</pre>
      <div ref={end} />
    </>
  );
}

/** 점수가 낮은 작품의 표와 커버 */
function LowScoreList({ list }: { list: Flay[] }) {
  return (
    <ol className={styles.list}>
      <li>
        <b>Studio</b>
        <b>Opus</b>
        <b>Title</b>
        <b>Actress</b>
        <b>Release</b>
        <b>Like</b>
        <b>Rank</b>
        <b>Sub.</b>
        <b>Score</b>
      </li>
      {list.map((flay) => (
        <Fragment key={flay.opus}>
          <li>
            <span>{flay.studio}</span>
            <span>
              <button type="button" onClick={() => popupFlay(flay.opus)}>
                {flay.opus}
              </button>
            </span>
            <span>{flay.title}</span>
            <span>
              {flay.actressList.map((name, i) => (
                <Fragment key={i}>
                  {i > 0 && ", "}
                  <button type="button" onClick={() => popupActress(name)}>
                    {name}
                  </button>
                </Fragment>
              ))}
            </span>
            <span>{flay.release}</span>
            <span>{flay.video.likes.length}</span>
            <span>{flay.video.rank}</span>
            <span>{flay.files.subtitles.length}</span>
            <span>{flay.score}</span>
          </li>
          <li>
            {/* eslint-disable-next-line @next/next/no-img-element -- 라이브러리 서버의 원본 커버 */}
            <img loading="lazy" src={coverUrl(flay.opus)} alt="" />
          </li>
        </Fragment>
      ))}
    </ol>
  );
}

/** 점수마다 작품을 별로 늘어놓은 그림(높은 점수부터) */
function ScoreChart({ list }: { list: Flay[] }) {
  const groups = useMemo(() => {
    const byScore = Map.groupBy(list, (flay) => flay.score);
    return [...byScore].sort(([a], [b]) => b - a);
  }, [list]);
  return (
    <div className={styles.chart}>
      {groups.map(([score, flays]) => (
        <div key={score}>
          <span>{score}</span>
          <div>
            {flays.map((flay) => (
              <FlayMarker key={flay.opus} flay={flay} shape="star" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** 일괄 작업 탭 — 다시 읽기·파일 정리·백업과 진행 알림 */
export function BatchPanel() {
  const [lowerScore, setLowerScore] = useState(false);
  const [busy, setBusy] = useState(true);
  // 점수가 낮은 작품 목록을 불러올 차례. 옵션이 켜질 때마다 오른다
  const [round, setRound] = useState(0);
  const [lists, setLists] = useState<{ low: Flay[]; all: Flay[] }>({ low: [], all: [] });

  /** 서버가 알려 준 옵션 값을 화면에 맞춘다 */
  const applyOption = (on: boolean) => {
    setLowerScore(on);
    if (on) setRound((r) => r + 1);
  };

  useEffect(() => {
    let live = true;
    getJson<boolean>(`/batches/options/${LOWER_SCORE}`)
      .then((on) => {
        if (!live) return;
        applyOption(on === true);
        setBusy(false);
      })
      .catch((error) => {
        console.error(error);
        if (live) notify("일괄 작업 옵션을 불러오지 못했습니다", true);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (round === 0) return;
    let live = true;
    Promise.all([getFlayListByScore("asc"), getFlayListByScore("desc")])
      .then(([low, all]) => {
        if (live) setLists({ low: low.reverse(), all });
      })
      .catch((error) => {
        console.error(error);
        if (live) notify("점수가 낮은 작품을 불러오지 못했습니다", true);
      });
    return () => {
      live = false;
    };
  }, [round]);

  const toggle = () => {
    setBusy(true);
    action.run(
      action
        .toggleBatchOption(LOWER_SCORE)
        .then((on) => applyOption(on === true))
        .finally(() => setBusy(false))
    );
  };
  const start = (operation: string) => action.run(action.startBatch(operation));

  return (
    <div>
      <header className={styles.buttons}>
        <button type="button" onClick={() => action.run(action.reloadLibrary())}>
          Reload
        </button>
        <span>
          <input
            type="checkbox"
            id="lower-score"
            checked={lowerScore}
            disabled={busy}
            onChange={toggle}
          />
          <label htmlFor="lower-score">Lower score</label>
        </span>
        <button type="button" onClick={() => start("I")}>
          Instance Batch
        </button>
        <button type="button" onClick={() => start("A")}>
          Archive Batch
        </button>
        <button type="button" onClick={() => start("B")}>
          Backup
        </button>
      </header>
      <LowScoreList list={lists.low} />
      <ScoreChart list={lists.all} />
      <LogLines />
    </div>
  );
}
