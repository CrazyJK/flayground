"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import FlayPage from "../../_components/FlayPage";
import SnapLayouts from "../../_components/SnapLayouts";
import { useFullyFlay, useTitle } from "../../_lib/hooks";
import styles from "./flay-popup.module.css";

/** 작품 하나를 보는 창. 여러 창으로 띄운 것이면 번호를 보이고, 띄운 쪽에서 가리키면 바탕색이 바뀐다 */
export default function FlayPopup() {
  const params = useSearchParams();
  const opus = params.get("opus");
  const popupNo = params.get("popupNo");
  const { data, missing } = useFullyFlay(opus);
  const [pointed, setPointed] = useState(false);
  useTitle(popupNo ? `${opus} [${popupNo}]` : opus);

  useEffect(() => {
    if (!popupNo) return;
    const onMessage = (e: MessageEvent) => {
      if (e.origin === location.origin && (e.data === "over" || e.data === "out")) {
        setPointed(e.data === "over");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [popupNo]);

  return (
    <main className={styles.main} data-pointed={pointed || undefined}>
      {data && <FlayPage data={data} popup />}
      {missing && <p>{opus} 작품이 없습니다</p>}
      {popupNo && <span className={styles.marker}>{popupNo}</span>}
      <SnapLayouts />
    </main>
  );
}
