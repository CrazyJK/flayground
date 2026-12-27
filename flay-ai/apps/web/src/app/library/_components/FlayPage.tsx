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
import styles from "./FlayPage.module.css";

/**
 * 작품 하나를 커버와 함께 크게 보이는 화면
 * @param data 작품과 배우 정보
 * @param popup 작품 창인지 — 창이 낮아지면 덜 중요한 줄부터 감춘다
 */
export default function FlayPage({
  data: { flay, actress },
  popup = false,
  className = "",
}: {
  data: FullyFlay;
  popup?: boolean;
  className?: string;
}) {
  return (
    <div className={`${styles.page} ${className}`} data-popup={popup || undefined}>
      <StudioPart flay={flay} />
      <OpusPart flay={flay} />
      <CommentPart flay={flay} />
      <TitlePart flay={flay} link={!popup} />
      <CoverPart flay={flay} />
      <ActressPart flay={flay} actress={actress} />
      <ReleasePart flay={flay} />
      <RankPart flay={flay} />
      <FilesPart flay={flay} />
      <TagPart flay={flay} />
    </div>
  );
}
