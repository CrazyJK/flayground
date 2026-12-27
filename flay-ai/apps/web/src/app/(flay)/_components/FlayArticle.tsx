"use client";

import { Fragment } from "react";
import { coverUrl } from "../_lib/client";
import { formatDate } from "../_lib/format";
import { playInLayer } from "../_lib/layer";
import { popupActress, popupFlay, popupFlayJson } from "../_lib/popup";
import type { Flay } from "../_lib/types";
import styles from "./FlayArticle.module.css";

/**
 * 글 위주로 보이는 작품 — 값을 고치는 버튼은 없다. 커버를 누르면 화면에서 재생한다.
 * @param mode `full` 커버 아래에 모든 정보, `card` 커버 위에 이름만, `cover` 커버 아래에 제목·배우만
 */
export default function FlayArticle({
  flay,
  mode = "full",
  className = "",
}: {
  flay: Flay;
  mode?: "full" | "card" | "cover";
  className?: string;
}) {
  const { opus, video } = flay;
  const dates: [string, number][] = [
    ["accessed", video.lastAccess],
    ["modified", video.lastModified],
    ["played", video.lastPlay],
  ];
  return (
    <article
      className={`${styles.article} ${className}`}
      data-mode={mode}
      data-shot={video.likes.length > 0 || undefined}
    >
      <button
        type="button"
        aria-label={`${opus} 재생`}
        className={styles.cover}
        disabled={flay.archive}
        style={{ backgroundImage: `url("${coverUrl(opus)}")` }}
        onClick={() => playInLayer(opus)}
      />
      <div className={styles.names}>
        {mode !== "cover" && (
          <>
            <p>
              <span>{flay.studio}</span>
            </p>
            <p>
              <button type="button" onClick={() => popupFlayJson(opus)}>
                {opus}
              </button>
            </p>
          </>
        )}
        <p className={styles.title} title={flay.title}>
          <button type="button" onClick={() => popupFlay(opus)}>
            {flay.title}
          </button>
        </p>
        <p className={styles.actress}>
          {flay.actressList.map((name) => (
            <Fragment key={name}>
              <button type="button" onClick={() => popupActress(name)}>
                {name}
              </button>{" "}
            </Fragment>
          ))}
        </p>
        {mode !== "cover" && (
          <>
            <p>
              <span>{flay.release}</span>
            </p>
            {video.tags.length > 0 && (
              <p>
                <span>{video.tags.map((tag) => tag.name).join(", ")}</span>
              </p>
            )}
          </>
        )}
      </div>
      {mode === "full" && (
        <div className={styles.details}>
          <p>
            {video.rank}
            <small>rank</small>
          </p>
          <p>
            {video.play}
            <small>play</small>
          </p>
          <p>
            {video.likes.length}
            <small>shot</small>
          </p>
          <p title={video.comment}>{video.comment}</p>
          <p title={video.title}>{video.title}</p>
          <p title={video.desc}>{video.desc}</p>
          {dates.map(([label, time]) => (
            <p key={label}>
              {time > 0 && (
                <>
                  {formatDate(time, "yy.MM.dd")}
                  <small>{label}</small>
                </>
              )}
            </p>
          ))}
        </div>
      )}
    </article>
  );
}
