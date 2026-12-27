"use client";

import { useSearchParams } from "next/navigation";
import FlayCardByOpus from "../../_components/FlayCard";
import { useTitle } from "../../_lib/hooks";

/** 작품 카드 하나만 보는 창 */
export default function FlayCardPopup() {
  const opus = useSearchParams().get("opus") ?? "";
  useTitle(opus);
  return (
    <main className="h-screen overflow-hidden">
      <FlayCardByOpus opus={opus} />
    </main>
  );
}
