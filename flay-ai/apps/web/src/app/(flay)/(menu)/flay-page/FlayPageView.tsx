"use client";

import Condition from "../../_components/Condition";
import FlayPage from "../../_components/FlayPage";
import Pagination from "../../_components/Pagination";
import { useFullyFlay, useOpusNavigator } from "../../_lib/hooks";
import styles from "./flay-page.module.css";

/** 조건에 맞는 작품을 한 편씩 크게 넘겨 보는 화면 */
export default function FlayPageView() {
  const nav = useOpusNavigator();
  const { data, loading } = useFullyFlay(nav.opus, true);
  return (
    <main className={styles.main}>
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
