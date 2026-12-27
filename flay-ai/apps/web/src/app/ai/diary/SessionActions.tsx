"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { API_BASE, failure, readSse } from "../../_components/api";

/**
 * 맞장구·요약을 한 문장씩 줄바꿈 — 문장 끝(.!?) 뒤 공백을 줄바꿈으로 바꾼다.
 * 글자 뒤의 문장부호만 끊는다(숫자 뒤 마침표 '3. 5', 말줄임표 '...' 는 그대로).
 * @param text 한 덩어리로 온 글
 * @returns 문장마다 줄을 나눈 글(표시 쪽에서 whitespace-pre-wrap 로 보여준다)
 */
export function breakSentences(text: string): string {
  return text.replace(/([가-힣ㄱ-ㅎㅏ-ㅣ)"'’”](?:\.|[!?]+))[ \t]+/g, "$1\n");
}

// 나타날 때 보이는 위치로 스크롤하는 래퍼 — 맞장구·요약 결과가 하단 컴포저 뒤에 숨지 않게.
// minH 면 글이 오기 전에도 100px 자리를 잡아 두고(레이아웃 점프 방지), 글이 오면 그 자리에 채워진다.
export function Reveal({ children, minH }: { children: ReactNode; minH?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, []);
  return (
    <div ref={ref} className={minH ? "min-h-[100px]" : undefined}>
      {children}
    </div>
  );
}

// 타이핑 인디케이터(점 3개 + 경과초) — 동행 노트와 같은 거터/강조색
export function TypingDots() {
  const [sec, setSec] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const id = setInterval(() => setSec(Math.floor((performance.now() - start) / 1000)), 200);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="flex gap-3.5 pl-1 pr-0.5 py-0.5 items-center">
      <div className="shrink-0 w-[22px] flex justify-center">
        <span className="w-1.5 h-1.5 rounded-full bg-[var(--diary-accent)] opacity-80" />
      </div>
      <div className="inline-flex items-center gap-2">
        <span className="inline-flex items-center gap-1">
          {[0, 0.15, 0.3].map((d) => (
            <span
              key={d}
              className="h-1.5 w-1.5 rounded-full bg-[var(--diary-accent)] opacity-60 animate-bounce"
              style={{ animationDelay: `${d}s` }}
            />
          ))}
        </span>
        {sec >= 1 && (
          <span className="font-sans text-xs tabular-nums text-muted-foreground">{sec}s</span>
        )}
      </div>
    </div>
  );
}

// 맞장구 — 처음엔 버튼만 있다가 누르면 패널로 펼쳐진다(자동 생성 없음, 비저장).
// 받은 맞장구가 없으면 생성하고 있으면 보여 주기만 한다. 패널 왼쪽 위 '맞장구' = 하나 더
// (앞의 것은 그대로 두고 아래에 쌓인다), 오른쪽 아래 '닫기' = 접기.
function ReactButton({
  sessionId,
  below,
  extra,
}: {
  sessionId: number;
  below?: ReactNode; // 노트 아래, 액션 줄 위에 끼울 내용(이전 일기의 요약 블록)
  extra?: ReactNode; // 액션 줄에 함께 둘 버튼(요약)
}) {
  const [streaming, setStreaming] = useState(false);
  // 이 화면에서 받은 맞장구(휘발성, 받은 순서) — '더' 를 누르면 최근 것을 서버로 보내 다른 대목을 짚게 한다
  const [notes, setNotes] = useState<string[]>([]);
  const [live, setLive] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false); // 기본은 접힘 — 버튼으로 펼치고 '닫기' 로 접는다
  const [runId, setRunId] = useState(0); // 요청마다 증가 → Reveal 이 다시 마운트되어 새 글 위치로 스크롤

  const run = async () => {
    setRunId((n) => n + 1);
    setOpen(true);
    setStreaming(true);
    setLive("");
    setErr(null);
    let text = "";
    try {
      const r = await fetch(`${API_BASE}/api/diary/sessions/${sessionId}/react`, {
        method: "POST",
        headers: { accept: "text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ previous: notes.slice(-3) }),
      });
      if (!r.ok) throw await failure(r);
      await readSse(r, (ev) => {
        if (ev.type === "token") {
          text += String(ev.text ?? "");
          setLive(text);
        } else if (ev.type === "done") {
          text = String(ev.message ?? text);
        } else if (ev.type === "error") {
          setErr(String(ev.message ?? "unknown error"));
        }
      });
      if (text) setNotes((p) => [...p, text]);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setStreaming(false);
      setLive("");
    }
  };

  // 패널의 '맞장구'·'닫기' 와 접힌 버튼 공통 모양(모서리만 자리마다 다르게)
  const tabCls =
    "font-sans inline-flex cursor-pointer items-center px-3.5 py-1.5 text-xs font-semibold text-[var(--diary-accent)] bg-[var(--diary-accent)]/15 hover:bg-[var(--diary-accent)]/25 disabled:cursor-default disabled:opacity-60";
  // 맞장구 한 건 — TypingDots 와 같은 거터(강조점) + 일기 본문과 같은 크기의 글
  const row = (text: string, key?: number) => (
    <div key={key} className="flex gap-3.5 pl-1 pr-0.5 py-0.5">
      <div className="shrink-0 w-[22px] flex justify-center pt-[12px]">
        <span className="w-1.5 h-1.5 rounded-full bg-[var(--diary-accent)]" />
      </div>
      <div className="whitespace-pre-wrap text-[20px] leading-[1.5] text-foreground">
        {breakSentences(text)}
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-3">
      {open && (
        <Reveal>
          <div className="overflow-hidden rounded-[18px] bg-[var(--diary-accent-soft)]">
            <button
              type="button"
              onClick={() => void run()}
              disabled={streaming}
              title="맞장구 하나 더"
              className={tabCls + " rounded-br-[10px]"}
            >
              {streaming ? "맞장구 치는 중…" : "맞장구"}
            </button>
            <div className="flex flex-col gap-3 px-3 pt-2 pb-1">
              {notes.map((n, i) => row(n, i))}
              {streaming && (
                // 새 글 자리(보이는 위치로 스크롤) — 첫 글자가 오기 전엔 점 3개
                <Reveal key={runId}>{live ? row(live) : <TypingDots />}</Reveal>
              )}
              {err && <div className="font-sans px-2 text-xs text-destructive">⚠ {err}</div>}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setOpen(false)}
                disabled={streaming}
                title="맞장구 닫기"
                className={tabCls + " rounded-tl-[10px]"}
              >
                닫기
              </button>
            </div>
          </div>
        </Reveal>
      )}
      {below}
      {/* 접혀 있을 땐 왼쪽에 맞장구 버튼, 오른쪽엔 나머지 액션(요약 …) */}
      <div className="flex items-center justify-between gap-4">
        {open ? (
          <span />
        ) : (
          <button
            type="button"
            onClick={() => {
              if (notes.length)
                setOpen(true); // 받은 맞장구가 있으면 보여 주기만
              else void run(); // 없으면 생성
            }}
            className={tabCls + " rounded-lg"}
          >
            맞장구
          </button>
        )}
        <div className="flex items-center gap-4">{extra}</div>
      </div>
    </div>
  );
}

// 이전 일기 한 세션 — 날짜 구분선 + 요약·반응 버튼 + 그날의 글(태그 포함) + 노트 1개.
// 요약은 온디맨드 생성(저장 안 함 — 품질 확인 단계), 받은 결과는 컴포넌트 상태에 캐시.
// 노트(LLM 반응)는 저장된 것이 있으면 보여주고, '반응' 버튼으로 새로 받으면 교체(서버도 교체 저장).
// 일기 한 편의 액션 묶음 — 맞장구(ReactButton) + 요약(온디맨드, 컴포넌트 상태에 캐시).
// 이전 일기와 오늘 일기가 같이 쓴다. 오늘 일기는 글이 늘면 key 를 바꿔 다시 마운트(요약 캐시 초기화).
export function SessionActions({ sessionId }: { sessionId: number }) {
  const [sumText, setSumText] = useState<string | null>(null);
  const [sumOpen, setSumOpen] = useState(false);
  const [sumLoading, setSumLoading] = useState(false);
  const [sumNote, setSumNote] = useState<string | null>(null);

  const toggleSummary = useCallback(async () => {
    if (sumOpen) {
      setSumOpen(false);
      return;
    }
    if (sumText != null) {
      setSumOpen(true);
      return;
    }
    setSumLoading(true);
    setSumNote(null);
    try {
      const r = await fetch(`${API_BASE}/api/diary/sessions/${sessionId}/summary`, {
        method: "POST",
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (j.too_short) {
        setSumNote("요약이 필요할 만큼 길지 않아요.");
        return;
      }
      setSumText(String(j.summary ?? ""));
      setSumOpen(true);
    } catch {
      setSumNote("요약 생성에 실패했어요. 잠시 후 다시 시도해 주세요.");
    } finally {
      setSumLoading(false);
    }
  }, [sumOpen, sumText, sessionId]);

  return (
    <ReactButton
      sessionId={sessionId}
      below={
        sumLoading ? (
          <Reveal minH>
            <TypingDots />
          </Reveal>
        ) : sumOpen && sumText ? (
          <Reveal key={sumText}>
            <div className="flex gap-3.5 pl-1 pr-0.5 py-0.5">
              <div className="shrink-0 w-[22px] flex justify-center pt-[10px]">
                <span className="font-sans text-[10px] tracking-[0.06em] text-[var(--diary-accent)]">
                  요약
                </span>
              </div>
              <div className="text-[20px] leading-[1.75] text-foreground/90 whitespace-pre-wrap max-w-[560px]">
                {breakSentences(sumText)}
              </div>
            </div>
          </Reveal>
        ) : null
      }
      extra={
        <>
          {sumNote && (
            <span className="font-sans text-xs text-muted-foreground opacity-80">{sumNote}</span>
          )}
          <button
            type="button"
            onClick={() => void toggleSummary()}
            disabled={sumLoading}
            className="font-sans inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-[var(--diary-accent)] disabled:cursor-default disabled:opacity-50"
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 6h16M4 12h10M4 18h6" />
            </svg>
            {sumLoading ? "요약 중…" : sumOpen ? "요약 닫기" : "요약"}
          </button>
        </>
      }
    />
  );
}
