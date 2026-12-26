"use client";

import { memo, type ReactNode } from "react";
import { BookmarkIco, WeatherIcon } from "./icons";
import { useMediaClick } from "./Lightbox";
import { TypingDots } from "./SessionActions";
import { withImageHost, type Message, type RecallSession } from "./types";

// AI 응답 = 동행 노트 — 좌측 거터에 강조점 + 강조색 바탕 말풍선(본문과 구분되면서 또렷하게)
function Companion({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-3.5 pl-1 pr-0.5 py-0.5">
      <div className="shrink-0 w-[22px] flex justify-center pt-[26px]">
        <span className="w-1.5 h-1.5 rounded-full bg-[var(--diary-accent)]" />
      </div>
      <div className="rounded-[18px] bg-[var(--diary-accent-soft)] px-4 py-3 text-[20px] leading-[1.75] text-foreground whitespace-pre-wrap max-w-[560px]">
        {children}
      </div>
    </div>
  );
}

// 회상 = '그때의 기억' 타임라인 노드 + 종이 카드. memo — 스트리밍 토큰마다 리렌더되어
// 흔들리지 않게(부모 text 변경과 무관, s 참조 고정).
const RecallCard = memo(function RecallCard({ s, last }: { s: RecallSession; last?: boolean }) {
  const onMedia = useMediaClick();
  return (
    <div className="flex gap-4">
      {/* 타임라인 레일 — 속 빈 강조 노드 + 세로 룰 */}
      <div className="shrink-0 w-3.5 flex flex-col items-center">
        <span className="w-[11px] h-[11px] rounded-full bg-background border-2 border-[var(--diary-accent)] mt-[18px]" />
        {!last && <span className="flex-1 w-0.5 bg-border mt-1" />}
      </div>
      {/* 기억 카드 — 종이 + 상단 강조 룰 + 부드러운 그림자 */}
      <div className="relative flex-1 mb-[18px] overflow-hidden rounded-2xl border border-border bg-card px-[18px] pt-4 pb-[18px] shadow-[0_8px_24px_rgba(0,0,0,0.05)]">
        <div className="absolute top-0 inset-x-0 h-[3px] bg-[var(--diary-accent)] opacity-50" />
        <div className="flex items-center gap-2.5 mb-3">
          <span className="font-mono text-[11.5px] text-[var(--diary-accent)] bg-[var(--diary-accent-soft)] px-2.5 py-[3px] rounded-full tracking-[0.02em]">
            {s.date}
          </span>
          {s.weather && (
            <span className="text-[var(--diary-accent)]">
              <WeatherIcon weather={s.weather} size={15} />
            </span>
          )}
          {s.title && <span className="text-[15px] font-semibold text-foreground">{s.title}</span>}
        </div>
        <div className="flex flex-col gap-1">
          {s.messages.map((m, i) =>
            m.raw_html ? (
              <div
                key={i}
                className="diary-html text-[15px] leading-[1.7] text-foreground [&_img]:max-w-full [&_img]:rounded-lg [&_img]:my-2 [&_video]:max-w-full [&_video]:rounded-lg [&_video]:my-2 [&_h3]:font-semibold [&_p]:my-1"
                onClick={onMedia}
                dangerouslySetInnerHTML={{ __html: withImageHost(m.raw_html) }}
              />
            ) : m.role === "user" ? (
              <p
                key={i}
                className="m-0 text-[15px] leading-[1.7] text-foreground whitespace-pre-wrap"
              >
                {m.content}
              </p>
            ) : (
              <p
                key={i}
                className="m-0 pl-3 border-l-2 border-[var(--diary-accent-soft)] text-[13.5px] leading-[1.65] text-muted-foreground italic whitespace-pre-wrap"
              >
                {m.content}
              </p>
            )
          )}
        </div>
      </div>
    </div>
  );
});

export function AssistantBlock({
  msg,
  onSaveEntry,
}: {
  msg: Message;
  onSaveEntry?: (msg: Message) => void;
}) {
  return (
    <div className="space-y-3">
      {/* AI 응답(동행 노트) */}
      {msg.text && <Companion>{msg.text}</Companion>}
      {/* 회상 질문으로 봤지만 못 찾음 — 사실은 일기였다면 저장할 수 있게 */}
      {msg.notFound && msg.status === "done" && onSaveEntry && (
        <div className="flex items-center justify-end gap-3 font-sans text-xs text-muted-foreground">
          <span>질문으로 봐서 저장하지 않았어요.</span>
          <button
            type="button"
            onClick={() => onSaveEntry(msg)}
            className="rounded-lg border border-border px-2.5 py-1 text-foreground hover:border-[var(--diary-accent)] hover:text-[var(--diary-accent)] active:scale-95"
          >
            일기로 저장
          </button>
        </div>
      )}
      {msg.status === "streaming" && !msg.text && <TypingDots />}
      {/* 회상 타임라인 — 노트 아래에 '그때의 기억'을 펼침 */}
      {msg.recall && msg.recall.length > 0 && (
        <div className="mt-1">
          <div className="font-sans flex items-center gap-1.5 mb-3.5 text-[12.5px] tracking-[0.04em] text-muted-foreground">
            <span className="text-[var(--diary-accent)]">
              <BookmarkIco size={14} />
            </span>
            그때의 기억 · {msg.recall.length}
          </div>
          {msg.recall.map((s, i) => (
            <RecallCard key={s.session_id} s={s} last={i === msg.recall!.length - 1} />
          ))}
        </div>
      )}
      {msg.status === "error" && (
        <div className="font-sans text-xs text-destructive">⚠ {msg.error}</div>
      )}
    </div>
  );
}
