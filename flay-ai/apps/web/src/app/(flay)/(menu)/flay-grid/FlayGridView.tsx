"use client";

import { useEffect, useRef, useState } from "react";
import Condition from "../../_components/Condition";
import FlayArticle from "../../_components/FlayArticle";
import { Grid, GridControl, useGridColumn } from "../../_components/GridControl";
import { getFlayList } from "../../_lib/query";
import type { Flay } from "../../_lib/types";

/** 한 번에 이어 붙이는 작품 수 */
const PAGE_SIZE = 20;

interface Shown {
  opusList: string[];
  flays: Flay[];
  /** 다음에 불러올 자리 */
  next: number;
}

/** 조건에 맞는 작품을 격자로 늘어놓는 화면. 끝까지 내리면 이어서 불러온다 */
export default function FlayGridView() {
  const grid = useGridColumn();
  const [shown, setShown] = useState<Shown>({ opusList: [], flays: [], next: 0 });
  const end = useRef<HTMLDivElement>(null);
  const remain = Math.max(shown.opusList.length - shown.next, 0);

  // 불러올 때마다 다시 지켜보므로, 끝이 화면 밖으로 밀려날 때까지 이어진다
  useEffect(() => {
    const { opusList, flays, next } = shown;
    if (!end.current || next >= opusList.length) return;
    let live = true;
    let loading = false;
    const observer = new IntersectionObserver((entries) => {
      if (loading || !entries.some((entry) => entry.isIntersecting)) return;
      loading = true;
      getFlayList(opusList.slice(next, next + PAGE_SIZE))
        .then((list) => {
          if (live) setShown({ opusList, flays: [...flays, ...list], next: next + PAGE_SIZE });
        })
        .catch((error) => {
          // 다시 끝까지 내리면 한 번 더 시도한다
          loading = false;
          console.error(error);
        });
    });
    observer.observe(end.current);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [shown]);

  return (
    <main>
      <header className="sticky top-0 z-10 bg-background">
        <Condition onFetch={(opusList) => setShown({ opusList, flays: [], next: 0 })} />
      </header>
      <Grid column={grid.column} className="p-2 pb-12">
        {shown.flays.map((flay) => (
          <FlayArticle
            key={flay.opus}
            flay={flay}
            mode="cover"
            className="outline outline-transparent transition-[outline-color] duration-400 hover:outline-border"
          />
        ))}
      </Grid>
      <div ref={end} className="h-px" />
      <footer className="fixed right-0 bottom-0 z-20 inline-flex items-center gap-4 rounded-tl-2xl bg-(--flay-overlay) p-2 transition-colors duration-400 hover:bg-background">
        <span title="남은 작품 / 찾은 작품">
          {remain} / {shown.opusList.length}
        </span>
        <GridControl {...grid} />
      </footer>
    </main>
  );
}
