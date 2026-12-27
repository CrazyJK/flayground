"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import AppHeader from "../../_components/AppHeader";
import StatusDot from "../../_components/StatusDot";
import {
  agentStatus,
  answerApproval,
  runAgent,
  setHermesPower,
  type AgentEvent,
  type AgentStatus,
  type ApprovalChoice,
} from "./api";

const PHASE_LABEL = { started: "실행 중", completed: "완료", failed: "실패" } as const;

/** 도구 호출 한 줄 — 시작할 때 추가하고, 끝나면 같은 줄의 상태를 바꾼다 */
type ToolLine = { phase: keyof typeof PHASE_LABEL; name: string; preview?: string };

/** 에이전트가 기다리고 있는 승인 요청 */
type Approval = { requestId: string; generation: number; command: string; description: string };

/** 지시 한 번과 그 진행·결과 */
type Turn = {
  id: number;
  prompt: string;
  runId: string;
  tools: ToolLine[];
  answer: string;
  error: string;
  approval: Approval | null;
  running: boolean;
};

/**
 * 스트림 이벤트 하나를 지시(turn)에 반영한 새 객체를 만든다.
 * @param t 반영 전 지시
 * @param ev 스트림 이벤트
 * @returns 반영 후 지시
 */
function applyEvent(t: Turn, ev: AgentEvent): Turn {
  switch (ev.type) {
    case "start":
      return { ...t, runId: ev.runId };
    case "tool": {
      if (ev.phase === "started") {
        // 도구가 다시 돌기 시작했으면 승인 요청은 처리된 것이다
        return { ...t, approval: null, tools: [...t.tools, { ...ev }] };
      }
      // 끝난 도구: 같은 이름으로 아직 실행 중인 마지막 줄의 상태를 바꾼다
      const i = t.tools.findLastIndex((x) => x.name === ev.name && x.phase === "started");
      if (i < 0) return { ...t, tools: [...t.tools, { ...ev }] };
      const tools = t.tools.slice();
      tools[i] = { ...tools[i], phase: ev.phase, preview: ev.preview || tools[i].preview };
      return { ...t, tools };
    }
    case "token":
      return { ...t, answer: t.answer + ev.text };
    case "approval":
      return { ...t, approval: { ...ev } };
    case "done":
      return { ...t, answer: ev.text || t.answer, approval: null };
    case "error":
      return { ...t, error: ev.message, approval: null };
  }
}

/**
 * /agent — 로컬 에이전트(Hermes)에 일을 시키고 진행(도구 호출·답변)을 본다.
 * 같은 화면에서 이어 보내는 지시는 한 대화로 묶여 앞선 내용을 기억한다. "새 대화" 로 끊는다.
 * 에이전트가 승인이 필요한 명령을 실행하려 하면 그 자리에서 한 번 허용하거나 거부한다.
 */
export default function AgentPage() {
  // undefined 는 확인 중, null 은 flayAI API 가 응답하지 않음
  const [status, setStatus] = useState<AgentStatus | null | undefined>(undefined);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [prompt, setPrompt] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  // Hermes 를 켜거나 끄는 중
  const [switching, setSwitching] = useState(false);
  const [powerError, setPowerError] = useState("");
  const aborter = useRef<AbortController | null>(null);
  const nextId = useRef(1);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void agentStatus().then(setStatus);
  }, []);

  // 진행이 붙을 때마다 맨 아래가 보이게
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [turns]);

  /**
   * 지시 하나를 바꾼다.
   * @param id 지시 id
   * @param change 바꾸는 함수
   */
  const updateTurn = useCallback((id: number, change: (t: Turn) => Turn) => {
    setTurns((list) => list.map((t) => (t.id === id ? change(t) : t)));
  }, []);

  /** 입력한 지시를 보내 실행하고 진행 이벤트를 화면에 반영한다. */
  const send = useCallback(async () => {
    const text = prompt.trim();
    if (!text || running) return;
    const id = nextId.current++;
    const controller = new AbortController();
    aborter.current = controller;
    setPrompt("");
    setRunning(true);
    setTurns((list) => [
      ...list,
      {
        id,
        prompt: text,
        runId: "",
        tools: [],
        answer: "",
        error: "",
        approval: null,
        running: true,
      },
    ]);
    try {
      await runAgent(
        text,
        sessionId,
        (ev) => {
          if (ev.type === "start") setSessionId(ev.sessionId);
          updateTurn(id, (t) => applyEvent(t, ev));
        },
        controller.signal
      );
    } catch (e) {
      const message = controller.signal.aborted
        ? "중지했습니다"
        : e instanceof Error
          ? e.message
          : String(e);
      updateTurn(id, (t) => ({ ...t, error: message, approval: null }));
    } finally {
      updateTurn(id, (t) => ({ ...t, running: false }));
      setRunning(false);
      void agentStatus().then(setStatus);
    }
  }, [prompt, running, sessionId, updateTurn]);

  /**
   * 승인 요청에 답한다. 답이 접수되면 요청 표시를 지운다.
   * @param turn 승인을 기다리는 지시
   * @param choice 한 번 허용 / 거부
   */
  const answer = useCallback(
    async (turn: Turn, choice: ApprovalChoice) => {
      if (!turn.approval) return;
      try {
        const { requestId, generation } = turn.approval;
        await answerApproval(turn.runId, choice, requestId, generation);
        updateTurn(turn.id, (t) => ({ ...t, approval: null }));
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        updateTurn(turn.id, (t) => ({ ...t, error: `승인 응답 실패: ${message}` }));
      }
    },
    [updateTurn]
  );

  /** 대화를 끊고 화면을 비운다 — 다음 지시는 앞선 내용을 기억하지 않는다. */
  const reset = () => {
    setTurns([]);
    setSessionId(null);
  };

  const up = status === undefined ? null : !!status?.hermes.up;

  /** Hermes 가 켜져 있으면 끄고, 꺼져 있으면 켠다. */
  const togglePower = async () => {
    setSwitching(true);
    setPowerError("");
    try {
      setStatus(await setHermesPower(!up));
    } catch (e) {
      setPowerError(e instanceof Error ? e.message : String(e));
      void agentStatus().then(setStatus);
    } finally {
      setSwitching(false);
    }
  };

  return (
    <main className="flex-1 flex flex-col w-full min-h-0">
      <AppHeader active="agent" />
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
        <div className="mx-auto w-full max-w-[900px] flex flex-col gap-4">
          {/* 상태 */}
          <div className="flex items-center gap-4 flex-wrap">
            <StatusDot label="Hermes" up={up} extra={status?.hermes.model ?? undefined} />
            {status && (
              <button
                type="button"
                disabled={running || switching}
                onClick={() => void togglePower()}
                title={up ? "Hermes 를 내립니다" : "Hermes 를 띄웁니다"}
                className="rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform disabled:opacity-40 disabled:cursor-default"
              >
                {switching ? (up ? "끄는 중…" : "켜는 중…") : up ? "끄기" : "켜기"}
              </button>
            )}
            {status === null && (
              <span className="text-xs text-destructive">flayAI API 가 응답하지 않습니다</span>
            )}
            {powerError && <span className="text-xs text-destructive">{powerError}</span>}
            <button
              type="button"
              disabled={running || turns.length === 0}
              onClick={reset}
              title="대화를 끊고 화면을 비웁니다"
              className="ml-auto rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform disabled:opacity-40 disabled:cursor-default"
            >
              새 대화
            </button>
          </div>

          {turns.length === 0 && (
            <div className="text-sm text-muted-foreground py-10 text-center">
              에이전트에 시킬 일을 아래에 입력하세요. 이어서 보내는 지시는 앞선 내용을 기억합니다.
            </div>
          )}

          {turns.map((t) => (
            <div key={t.id} className="flex flex-col gap-2">
              <div className="self-end max-w-[85%] rounded-[18px] bg-primary text-primary-foreground px-4 py-2 text-sm whitespace-pre-wrap break-words">
                {t.prompt}
              </div>
              <div className="border border-border bg-card rounded-[18px] p-4 flex flex-col gap-2 text-sm">
                {t.tools.map((tool, i) => (
                  <div key={i} className="flex items-baseline gap-2 min-w-0">
                    <span
                      className={`text-xs shrink-0 ${tool.phase === "failed" ? "text-destructive" : "text-muted-foreground"}`}
                    >
                      {PHASE_LABEL[tool.phase]}
                    </span>
                    <span className="font-mono shrink-0">{tool.name}</span>
                    {tool.preview && (
                      <span className="text-xs text-muted-foreground truncate">{tool.preview}</span>
                    )}
                  </div>
                ))}
                {t.answer && <div className="whitespace-pre-wrap break-words">{t.answer}</div>}
                {t.approval && (
                  <div className="border border-warning rounded-[18px] p-3 flex flex-col gap-2">
                    <div className="font-semibold">승인이 필요한 명령입니다</div>
                    {t.approval.description && (
                      <div className="text-muted-foreground">{t.approval.description}</div>
                    )}
                    {t.approval.command && (
                      <pre className="font-mono text-xs whitespace-pre-wrap break-all">
                        {t.approval.command}
                      </pre>
                    )}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => void answer(t, "once")}
                        className="rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform"
                      >
                        이번 한 번 허용
                      </button>
                      <button
                        type="button"
                        onClick={() => void answer(t, "deny")}
                        className="rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform"
                      >
                        거부
                      </button>
                    </div>
                  </div>
                )}
                {t.running && !t.answer && !t.approval && (
                  <div className="text-muted-foreground">진행 중…</div>
                )}
                {t.error && <div className="text-destructive">{t.error}</div>}
              </div>
            </div>
          ))}
          <div ref={bottom} />
        </div>
      </div>

      {/* 지시 입력 — Enter 전송, Shift+Enter 줄바꿈 */}
      <form
        className="shrink-0 px-4 pb-4 pt-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="mx-auto w-full max-w-[900px] flex items-end gap-2">
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              // 한글 조합 중의 Enter 는 글자 확정이라 보내지 않는다
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            placeholder="에이전트에 시킬 일을 입력하세요"
            className="flex-1 resize-none rounded-[18px] border border-border bg-background px-4 py-3 text-sm outline-none focus:border-primary"
          />
          {running ? (
            <button
              type="button"
              onClick={() => aborter.current?.abort()}
              className="rounded-lg border border-border px-3 py-[11px] text-sm cursor-pointer active:scale-95 transition-transform"
            >
              중지
            </button>
          ) : (
            <button
              type="submit"
              disabled={!prompt.trim()}
              className="rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] text-sm cursor-pointer active:scale-95 transition-transform disabled:opacity-50 disabled:cursor-default"
            >
              전송
            </button>
          )}
        </div>
      </form>
    </main>
  );
}
