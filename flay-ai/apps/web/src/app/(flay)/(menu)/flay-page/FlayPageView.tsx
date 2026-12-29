"use client";

import { Hachi_Maru_Pop, Poor_Story } from "next/font/google";
import Condition from "../../_components/Condition";
import FlayPage from "../../_components/FlayPage";
import Pagination from "../../_components/Pagination";
import { useFullyFlay, useOpusNavigator } from "../../_lib/hooks";
import styles from "./flay-page.module.css";

// 손글씨 글꼴 — 한글은 Poor Story, 일본어는 Hachi Maru Pop. 빌드할 때 받아 두므로 볼 때는 외부 요청이 없다.
// subsets 를 비우고 preload 를 꺼서, 화면에 나온 글자가 든 조각만 내려받는다.
const poorStory = Poor_Story({
  weight: "400",
  display: "swap",
  variable: "--font-poor-story",
  preload: false,
});
const hachiMaruPop = Hachi_Maru_Pop({
  weight: "400",
  display: "swap",
  variable: "--font-hachi-maru-pop",
  preload: false,
});

/** 조건에 맞는 작품을 한 편씩 크게 넘겨 보는 화면 */
export default function FlayPageView() {
  const nav = useOpusNavigator();
  const { data, loading } = useFullyFlay(nav.opus, true);
  return (
    <main className={`${poorStory.variable} ${hachiMaruPop.variable} ${styles.main}`}>
      <header>
        <Condition onFetch={nav.load} />
      </header>
      <section>{data && <FlayPage data={data} className={styles.flay} />}</section>
      <footer>
        <Pagination nav={nav} active={!loading} />
      </footer>
    </main>
  );
}
