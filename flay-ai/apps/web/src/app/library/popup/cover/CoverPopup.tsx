"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { coverUrl } from "../../_lib/client";
import { getFlay } from "../../_lib/query";

/** 커버만 보는 창 — 누르면 창을 가득 채우거나 전체를 보인다 */
export default function CoverPopup() {
  const opus = useSearchParams().get("opus") ?? "";
  const [fill, setFill] = useState(false);

  useEffect(() => {
    getFlay(opus)
      .then((flay) => {
        if (!flay) return;
        const names = [
          flay.studio,
          flay.opus,
          flay.title,
          flay.actressList.join(","),
          flay.release,
        ];
        document.title = names.map((name) => `[${name}]`).join("");
      })
      .catch(console.error);
  }, [opus]);

  return (
    <button
      type="button"
      aria-label={fill ? "커버 전체 보기" : "창에 가득 채우기"}
      className={`fixed inset-0 bg-center bg-no-repeat ${fill ? "bg-cover" : "bg-contain"}`}
      style={{ backgroundImage: `url("${coverUrl(opus)}")` }}
      onClick={() => setFill(!fill)}
    />
  );
}
