"use client";

import { useState } from "react";
import FlayArticle from "../../_components/FlayArticle";
import * as action from "../../_lib/action";
import { notify } from "../../_lib/notify";
import { getFlayCandidates } from "../../_lib/query";
import type { Flay } from "../../_lib/types";
import styles from "./control.module.css";

type State = "waiting" | "sending" | "accepted";

/** 새로 받은 파일을 짝지어진 작품에 넣는 탭. 넣은 작품은 커버를 감추고 맨 뒤로 보낸다 */
export default function CandidatePanel() {
  const [list, setList] = useState<{ flay: Flay; state: State }[]>([]);
  const [loading, setLoading] = useState(false);

  const load = () => {
    setLoading(true);
    getFlayCandidates()
      .then((flays) => setList(flays.map((flay) => ({ flay, state: "waiting" }))))
      .catch((error) => {
        console.error(error);
        notify("새 파일 목록을 불러오지 못했습니다", true);
      })
      .finally(() => setLoading(false));
  };

  const mark = (opus: string, state: State) =>
    setList((prev) => prev.map((item) => (item.flay.opus === opus ? { ...item, state } : item)));

  const accept = async (opus: string) => {
    mark(opus, "sending");
    try {
      await action.acceptCandidates(opus);
    } catch (error) {
      mark(opus, "waiting");
      throw error;
    }
    setList((prev) => [
      ...prev.filter(({ flay }) => flay.opus !== opus),
      ...prev
        .filter(({ flay }) => flay.opus === opus)
        .map(({ flay }) => ({ flay, state: "accepted" as const })),
    ]);
  };

  return (
    <div className={styles.candidates}>
      <header>
        <button type="button" disabled={loading} onClick={load}>
          {list.length} Candidates
        </button>
      </header>
      <ol>
        {list.map(({ flay, state }) => (
          <li key={flay.opus}>
            <button
              type="button"
              title="이 파일을 작품에 넣기"
              disabled={state !== "waiting"}
              onClick={() => action.run(accept(flay.opus))}
            >
              {flay.files.candidate.join("\n")}
            </button>
            {state !== "accepted" && <FlayArticle flay={flay} mode="card" />}
          </li>
        ))}
      </ol>
    </div>
  );
}
