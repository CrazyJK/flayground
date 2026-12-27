"use client";

import { useEffect, useState } from "react";
import FlayArticle from "../../_components/FlayArticle";
import Pagination from "../../_components/Pagination";
import { useOpusNavigator } from "../../_lib/hooks";
import { getArchive, getArchiveOpusList } from "../../_lib/query";
import type { Flay } from "../../_lib/types";

/** 보관 작품을 한 편씩 넘겨 보는 화면 */
export default function ArchiveView() {
  const nav = useOpusNavigator();
  const { opus, load } = nav;
  // 불러오지 못한 작품이면 앞서 보이던 작품을 그대로 둔다
  const [shown, setShown] = useState<{ opus: string | null; flay: Flay | null }>({
    opus: null,
    flay: null,
  });

  useEffect(() => {
    let live = true;
    getArchiveOpusList()
      .then((list) => {
        if (live) load(list);
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, [load]);

  useEffect(() => {
    if (!opus) return;
    let live = true;
    getArchive(opus)
      .catch((error) => {
        console.error(error);
        return null;
      })
      .then((flay) => {
        if (live) setShown((prev) => ({ opus, flay: flay ?? prev.flay }));
      });
    return () => {
      live = false;
    };
  }, [opus]);

  return (
    <>
      <main className="p-8">{shown.flay && <FlayArticle flay={shown.flay} />}</main>
      <footer className="fixed inset-x-0 bottom-0">
        <Pagination nav={nav} active={shown.opus === opus} />
      </footer>
    </>
  );
}
