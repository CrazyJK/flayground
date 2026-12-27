"use client";

import { useState } from "react";
import { coverUrl } from "../_lib/client";
import { popupFlay } from "../_lib/popup";
import type { Flay } from "../_lib/types";
import { FavoriteIcon, RankIcon } from "./icons";
import styles from "./FlayMarker.module.css";

export type MarkerShape = "square" | "circle" | "star" | "heart" | "rhombus";

/** 작품을 짧게 적은 글(마우스를 올리면 보이는 설명) */
export const describeFlay = ({ studio, opus, title, actressList, release, video }: Flay): string =>
  [
    studio,
    opus,
    title,
    actressList.join(", "),
    release,
    `${video.rank}R (${video.likes.length} likes)`,
  ].join("\n");

/**
 * 작품 하나를 나타내는 작은 표시 — 누르면 작품 창이 열린다. 크기는 `--marker-size` 로 바꾼다.
 * @param shape 모양
 * @param cover 커버를 바탕에 깔지
 */
export default function FlayMarker({
  flay,
  shape = "square",
  cover = false,
  className = "",
  style,
  ...props
}: {
  flay: Flay;
  shape?: MarkerShape;
  cover?: boolean;
} & Omit<React.ComponentProps<"button">, "onClick">) {
  const [opened, setOpened] = useState(false);
  return (
    <button
      type="button"
      title={describeFlay(flay)}
      className={`${styles.marker} ${className}`}
      data-shape={shape}
      data-shot={flay.video.likes.length > 0 || undefined}
      data-archive={flay.archive || undefined}
      data-opened={opened || undefined}
      data-cover={cover || undefined}
      style={cover ? { backgroundImage: `url("${coverUrl(flay.opus)}")`, ...style } : style}
      onClick={() => {
        popupFlay(flay.opus);
        setOpened(true);
      }}
      {...props}
    >
      {shape === "heart" && <FavoriteIcon />}
      {shape === "star" && <RankIcon rank={flay.video.rank} />}
    </button>
  );
}
