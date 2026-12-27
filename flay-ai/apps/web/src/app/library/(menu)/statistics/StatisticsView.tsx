"use client";

import { Activity, useEffect, useMemo, useState } from "react";
import { getActressAll, getArchiveAll, getFlayAll } from "../../_lib/query";
import type { Flay } from "../../_lib/types";
import Histograms from "./Histograms";
import LastDate from "./LastDate";
import { ActressAge, RankGroup, Timeline } from "./RankPanels";
import ShotFlay, { shotFilter } from "./ShotFlay";
import StudioActress from "./StudioActress";
import styles from "./statistics.module.css";

interface Source {
  instance: Flay[];
  archive: Flay[];
  /** 배우 이름 → 태어난 해 */
  births: Map<string, number>;
}

/** 보유·보관 작품과 배우가 태어난 해를 함께 불러온다 */
async function loadSource(): Promise<Source> {
  const [instance, archive, actress] = await Promise.all([
    getFlayAll(),
    getArchiveAll(),
    getActressAll(),
  ]);
  const births = new Map(actress.map(({ name, birth }) => [name, parseInt(birth)]));
  return { instance, archive, births };
}

const NO_FLAY: Flay[] = [];
const NO_BIRTH: Source["births"] = new Map();

/** 작품을 제작사·배우·랭크·발매일·나이 등으로 나누어 세어 보는 화면 */
export default function StatisticsView() {
  const [source, setSource] = useState<Source | null>(null);
  const [failed, setFailed] = useState(false);
  const [withArchive, setWithArchive] = useState(false);
  const [dates, setDates] = useState({ start: "", end: "" });
  const [checked, setChecked] = useState<string[]>([]);
  const [tab, setTab] = useState("studioActress");
  const [visited, setVisited] = useState([tab]);

  useEffect(() => {
    let live = true;
    loadSource()
      .then((loaded) => {
        if (live) setSource(loaded);
      })
      .catch((error) => {
        console.error(error);
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  const start = dates.start.replaceAll("-", ".");
  const end = dates.end.replaceAll("-", ".");
  const list = useMemo(() => {
    if (!source) return NO_FLAY;
    const { instance, archive } = source;
    const held = new Set(instance.map(({ opus }) => opus));
    const all = withArchive
      ? [...instance, ...archive.filter(({ opus }) => !held.has(opus))]
      : [...instance];
    return all
      .filter(({ release }) => !start || !end || (start < release && release < end))
      .sort((a, b) => a.release.localeCompare(b.release));
  }, [source, withArchive, start, end]);
  const shot = useMemo(() => shotFilter(list, checked), [list, checked]);

  const open = (key: string) => {
    setTab(key);
    if (!visited.includes(key)) setVisited([...visited, key]);
  };
  const tabs = [
    {
      key: "studioActress",
      label: "Studio/Actress",
      panel: <StudioActress list={list} start={start} end={end} />,
    },
    { key: "rankGroup", label: "Rank", panel: <RankGroup list={list} /> },
    { key: "timeline", label: "Release", panel: <Timeline list={list} /> },
    { key: "lastDate", label: "LastDate", panel: <LastDate list={list} /> },
    {
      key: "actressAge",
      label: "Age",
      panel: <ActressAge list={list} births={source?.births ?? NO_BIRTH} />,
    },
    {
      key: "shotFlay",
      label: `Shot Flay (${shot.shown.length})`,
      panel: <ShotFlay {...shot} checked={checked} onCheck={setChecked} />,
    },
    { key: "chart", label: "Chart", panel: <Histograms list={source?.instance ?? NO_FLAY} /> },
  ];

  return (
    <main>
      <header className={styles.header}>
        <div>
          <h1>
            Statistics <small>{failed ? "불러오지 못했습니다" : `${list.length} Flay`}</small>
          </h1>
          <input
            type="checkbox"
            id="withArchive"
            checked={withArchive}
            onChange={(e) => {
              setWithArchive(e.target.checked);
              setChecked([]);
            }}
          />
          <label htmlFor="withArchive">Archive</label>
          {(["start", "end"] as const).map((name) => (
            <input
              key={name}
              type="date"
              aria-label={name === "start" ? "발매일 시작" : "발매일 끝"}
              value={dates[name]}
              onChange={(e) => {
                setDates({ ...dates, [name]: e.target.value });
                setChecked([]);
              }}
            />
          ))}
        </div>
        <div role="tablist">
          {tabs.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={key === tab}
              onClick={() => open(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </header>
      {tabs
        .filter(({ key }) => visited.includes(key))
        .map(({ key, panel }) => (
          <Activity key={key} mode={key === tab ? "visible" : "hidden"}>
            <div role="tabpanel" className="px-4 pt-2 pb-4">
              {panel}
            </div>
          </Activity>
        ))}
    </main>
  );
}
