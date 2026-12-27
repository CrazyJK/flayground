"use client";

import Link from "next/link";
import Tabs, { type TabItem } from "../../_components/Tabs";
import { BatchLogProvider, BatchPanel } from "./BatchPanel";
import CandidatePanel from "./CandidatePanel";
import FinderPanel from "./FinderPanel";
import TagPanel from "./TagPanel";
import styles from "./control.module.css";

const ITEMS: TabItem[] = [
  { key: "search", label: "Search", panel: <FinderPanel /> },
  {
    key: "register",
    label: "Regist",
    panel: (
      <p className={styles.link}>
        <Link href="/crawl/register">작품 등록 화면 열기</Link>
      </p>
    ),
  },
  { key: "batch", label: "Batch", panel: <BatchPanel /> },
  { key: "candidates", label: "Candidates", panel: <CandidatePanel /> },
  { key: "tags", label: "Tags", panel: <TagPanel /> },
];

/** 관리 화면 — 찾기·등록·일괄 작업·새 파일 넣기·태그 */
export default function ControlView() {
  return (
    <main>
      <BatchLogProvider>
        <Tabs items={ITEMS} />
      </BatchLogProvider>
    </main>
  );
}
