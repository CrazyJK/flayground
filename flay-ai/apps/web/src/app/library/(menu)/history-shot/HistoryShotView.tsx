"use client";

import Tabs from "../../_components/Tabs";
import DailyPanel from "./DailyPanel";
import ReleasePanel from "./ReleasePanel";
import styles from "./history-shot.module.css";

const ITEMS = [
  { key: "daily", label: "Daily", panel: <DailyPanel /> },
  { key: "release", label: "Release", panel: <ReleasePanel /> },
];

/** shot 기록을 날짜별·출시 연도별로 보는 화면 */
export default function HistoryShotView() {
  return (
    <main className={styles.main}>
      <h2>Shot History</h2>
      <Tabs items={ITEMS} />
    </main>
  );
}
