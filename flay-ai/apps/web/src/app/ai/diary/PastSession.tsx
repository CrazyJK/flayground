"use client";

import { memo, useState } from "react";
import { useMediaClick } from "./Lightbox";
import { SessionActions } from "./SessionActions";
import { TagChips } from "./TagChips";
import { withImageHost, type RecallMessage, type RecallSession, type TagItem } from "./types";

// ISO created_at → "오후 9:24" (이전 일기 메시지 시각)
function timeLabel(created?: string | null): string {
  if (!created) return "";
  const d = new Date(created);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
}

// "YYYY-MM-DD" → "2025년 3월 21일" (이전 일기 날짜 구분선)
function dateLabel(date?: string | null): string {
  if (!date) return "";
  const d = new Date(date + "T00:00:00");
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" });
}

// 날짜 구분선 — 양쪽 hairline + 가운데 대문자 라벨.
// sticky: 그 날짜 구간을 스크롤하는 동안 상단에 책갈피처럼 고정(다음 날짜가 밀어올림).
// 배경(반투명+blur)으로 아래 글이 비치지 않게 마스킹, -mx-6 px-6 로 내부 폭 전체를 덮는다.
export function DateDivider({ label }: { label: string }) {
  return (
    <div className="sticky top-0 z-10 -mx-6 px-6 py-2.5 bg-background/95 backdrop-blur-sm">
      <div className="flex items-center gap-3">
        <div className="flex-1 h-px bg-border" />
        <span className="font-sans inline-flex items-center rounded-full bg-[var(--diary-accent-soft)] px-3.5 py-1 text-[13px] font-semibold tracking-[0.02em] text-[var(--diary-accent)] ring-1 ring-[var(--diary-accent)]/25">
          {label}
        </span>
        <div className="flex-1 h-px bg-border" />
      </div>
    </div>
  );
}

// 이전 일기 한 메시지 — 사용자 = 세리프 본문(또는 raw_html) + 태그 칩
function PastMessage({ m }: { m: RecallMessage }) {
  const onMedia = useMediaClick();
  const [tags, setTags] = useState<TagItem[]>(m.tags ?? []);
  if (m.role !== "user") return null;
  return (
    <article className="px-0.5 pt-1 pb-2">
      {timeLabel(m.created_at) && (
        <div className="font-sans flex items-center gap-2 mb-3 text-[12.5px] tracking-[0.02em] text-muted-foreground">
          <span>{timeLabel(m.created_at)}</span>
        </div>
      )}
      {m.raw_html ? (
        <div
          className="diary-html text-[20px] leading-[1.75] text-foreground [&_img]:max-w-[360px] [&_img]:rounded-[10px] [&_img]:my-2 [&_video]:max-w-[360px] [&_video]:rounded-[10px] [&_video]:my-2 [&_h3]:font-semibold [&_p]:my-1"
          onClick={onMedia}
          dangerouslySetInnerHTML={{ __html: withImageHost(m.raw_html) }}
        />
      ) : (
        <div
          className="whitespace-pre-wrap text-[20px] leading-[1.75] text-foreground"
          style={{ letterSpacing: "0.005em" }}
        >
          {m.content}
        </div>
      )}
      {m.id != null && <TagChips messageId={m.id} tags={tags} onChange={setTags} />}
    </article>
  );
}

// 이전 일기 한 세션 — 날짜 구분선 + 글(태그 포함) + 액션(맞장구·요약, 둘 다 요청 때만 생성·비저장)
// memo — 입력 칸에 글자를 칠 때마다 지난 기록 전체가 다시 그려지지 않게(s 참조 고정).
export const PastSession = memo(function PastSession({ s }: { s: RecallSession }) {
  return (
    <div data-session={s.session_id} className="flex flex-col gap-[18px]">
      <DateDivider label={dateLabel(s.date)} />
      {s.messages.map((m, i) => (
        <PastMessage key={i} m={m} />
      ))}
      <SessionActions sessionId={s.session_id} />
    </div>
  );
});
