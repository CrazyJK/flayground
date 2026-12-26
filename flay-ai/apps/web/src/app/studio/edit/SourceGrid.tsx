"use client";

import { memo } from "react";

/**
 * 복수 입력의 원본 한 장 — id 는 칸의 키, thumb 은 격자에 보이는 작은 그림의 주소(만드는 중이거나 못 만들면 빈 문자열),
 * state 는 이번 편집에서의 진행(빈 문자열 = 아직, running = 도는 중, done = 끝남)
 */
export type Source = { id: number; file: File; thumb: string; state: "" | "running" | "done" };

/**
 * 복수 입력의 원본 격자 — 도는 사진은 강조색 테두리, 끝난 사진은 흐리게 "완료". 받는 것이 그대로면 다시 그리지 않는다
 * (memo) — 그래서 받는 것은 렌더마다 새로 만들지 않은 값이어야 한다.
 * @param props sources 는 원본들(올린 순서), running 은 편집이 도는 중인지(빼기를 막는다), onDrop 은 x 를 누를 때 부를 동작
 * @returns 원본 격자
 */
export const SourceGrid = memo(function SourceGrid({
  sources,
  running,
  onDrop,
}: {
  sources: Source[];
  running: boolean;
  onDrop: (id: number) => void;
}) {
  return (
    <div className="grid max-h-[70vh] grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2 overflow-y-auto rounded-[18px] border border-border bg-muted p-2 landscape:lg:max-h-[calc(100vh-17rem)]">
      {sources.map((s) => (
        <div key={s.id} className="relative" title={s.file.name}>
          {/* 줄인 그림을 보인다 — 만드는 중이거나 못 만든 사진은 빈 칸 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={s.thumb || undefined}
            alt=""
            className={`aspect-[2/3] w-full rounded-lg border-2 bg-card object-cover object-top ${
              s.state === "running" ? "border-primary" : "border-transparent"
            } ${s.state === "done" ? "opacity-50" : ""}`}
          />
          {s.state === "done" && (
            <span className="absolute left-1 top-1 rounded-full border border-border bg-background/90 px-1.5 text-xs">
              완료
            </span>
          )}
          <button
            onClick={() => onDrop(s.id)}
            disabled={running}
            aria-label={`${s.file.name} 빼기`}
            title="이 사진 빼기"
            className="absolute right-0.5 top-0.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full border border-border bg-background/90 text-xs leading-none transition-transform active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
          >
            ×
          </button>
          <span className="block truncate text-xs text-muted-foreground">{s.file.name}</span>
        </div>
      ))}
    </div>
  );
});
