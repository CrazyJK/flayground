"use client";

import { useFullyFlay } from "../_lib/hooks";
import type { FullyFlay } from "../_lib/types";
import {
  ActressPart,
  CommentPart,
  CoverPart,
  FilesPart,
  OpusPart,
  RankPart,
  ReleasePart,
  StudioPart,
  TagPart,
  TitlePart,
} from "./parts";
import styles from "./FlayCard.module.css";

/** 카드에서 뺄 수 있는 조각 */
export type CardPart =
  "title" | "studio" | "opus" | "comment" | "actress" | "files" | "rank" | "release" | "tag";

interface CardProps {
  /** 보이지 않을 조각 */
  exclude?: readonly CardPart[];
  className?: string;
}

/**
 * 커버 위에 작품 정보를 얹은 카드. 좁아지면 글자가 작아지고 일부가 감춰진다.
 * @param data 작품과 배우 정보
 */
export function FlayCard({
  data: { flay, actress },
  exclude = [],
  className = "",
}: CardProps & { data: FullyFlay }) {
  const has = (part: CardPart) => !exclude.includes(part);
  return (
    <article
      className={`${styles.card} ${className}`}
      data-opus={flay.opus}
      data-archive={flay.archive || undefined}
      data-shot={flay.video.likes.length > 0 || undefined}
    >
      <CoverPart flay={flay} compact />
      <div className={styles.info}>
        {has("title") && <TitlePart flay={flay} />}
        {has("studio") && <StudioPart flay={flay} />}
        {has("opus") && <OpusPart flay={flay} compact />}
        {has("comment") && <CommentPart flay={flay} compact />}
        {has("actress") && actress.length > 0 && (
          <ActressPart flay={flay} actress={actress} compact />
        )}
        {has("files") && !flay.archive && <FilesPart flay={flay} compact />}
        {has("rank") && <RankPart flay={flay} compact />}
        {has("release") && <ReleasePart flay={flay} compact />}
        {has("tag") && flay.video.tags.length > 0 && <TagPart flay={flay} compact />}
      </div>
    </article>
  );
}

/**
 * 품번만 주면 정보를 불러와 보이는 카드. 불러오는 동안은 빈 카드, 없는 작품이면 품번만 보인다.
 * @param opus 품번
 */
export default function FlayCardByOpus({ opus, ...props }: CardProps & { opus: string }) {
  const { data, missing } = useFullyFlay(opus);
  if (data) return <FlayCard data={data} {...props} />;
  return (
    <article className={`${styles.card} ${props.className ?? ""}`} data-opus={opus}>
      <div className={styles.blank}>{missing && opus}</div>
    </article>
  );
}
