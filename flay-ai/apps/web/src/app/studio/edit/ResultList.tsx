"use client";

import { memo } from "react";

/** 편집 결과 하나 — 어떤 모델·지시문·값으로 만들었는지와 걸린 시간을 함께 둔다 */
export type Result = {
  id: number;
  batch: number; // 한 번의 요청으로 함께 만든 결과끼리 같은 값
  file: string; // 서버가 저장 폴더에 쓴 파일 이름 — 원본이름_s시드.png
  favorite: boolean; // 서버의 favorite 폴더로 옮겼는지
  image: string;
  width: number;
  height: number;
  seconds: number;
  stages: [string, number][];
  model: string;
  settings: string; // 쓴 값 요약(단계 수·시드 등)
  prompt: string;
};

/**
 * 결과 그림 귀퉁이에 놓는 작은 지우기 버튼.
 * @param props result 는 지울 결과, onRemove 는 누르면 부를 동작, small 은 썸네일용으로 더 작게 그릴지
 * @returns 그림 오른쪽 위에 겹치는 버튼
 */
export function RemoveButton({
  result: r,
  onRemove,
  small = false,
}: {
  result: Result;
  onRemove: (r: Result) => Promise<void>;
  small?: boolean;
}) {
  return (
    <button
      onClick={() => void onRemove(r)}
      aria-label={`${r.model} 결과 지우기`}
      title="이 결과 지우기 — 저장된 파일도 지웁니다"
      className={`absolute flex items-center justify-center rounded-full border border-border bg-background/90 leading-none cursor-pointer active:scale-95 transition-transform ${
        small ? "right-0.5 top-0.5 h-5 w-5 text-xs" : "right-2 top-2 h-6 w-6 text-sm"
      }`}
    >
      ×
    </button>
  );
}

/**
 * 만든 결과 목록의 그림들(최근 것이 위). 받는 것이 그대로면 다시 그리지 않아(memo), 지시문을 치거나 경계를 끄는 동안
 * 그림 여러 장을 다시 만들지 않는다 — 그래서 받는 것은 렌더마다 새로 만들지 않은 값이어야 한다.
 * @param props results 는 결과(오래된 것부터), shownId 는 가운데에 보이는 결과, onShow 는 그림을 누를 때,
 *   onRemove 는 x 를 누를 때 부를 동작
 * @returns 그림들의 묶음
 */
export const ResultList = memo(function ResultList({
  results,
  shownId,
  onShow,
  onRemove,
}: {
  results: Result[];
  shownId: number | null;
  onShow: (id: number) => void;
  onRemove: (r: Result) => Promise<void>;
}) {
  return (
    <div className="flex flex-wrap gap-3 landscape:lg:flex-col landscape:lg:flex-nowrap">
      {[...results].reverse().map((r) => (
        <div key={r.id} className="relative">
          <button
            onClick={() => onShow(r.id)}
            aria-pressed={r.id === shownId}
            title={r.prompt}
            className={`w-28 space-y-1 rounded-lg border p-1 text-left cursor-pointer active:scale-95 transition-transform landscape:lg:w-full ${
              r.id === shownId ? "border-primary" : "border-border"
            }`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={r.image}
              alt=""
              className="aspect-[2/3] w-full rounded-md object-cover object-top"
            />
            <span className="block truncate text-xs">{r.model}</span>
            <span className="block text-xs text-muted-foreground tabular-nums">{r.seconds}초</span>
          </button>
          <RemoveButton result={r} onRemove={onRemove} small />
        </div>
      ))}
    </div>
  );
});
