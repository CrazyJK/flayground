export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";

/** GET /api/agent/status 응답 — model 은 Hermes 에 설정된 기본 모델 이름 */
export type AgentStatus = { hermes: { up: boolean; model: string | null } };

/** 승인 요청에 줄 수 있는 답 — 이번 한 번 허용 / 거부 */
export type ApprovalChoice = "once" | "deny";

/** POST /api/agent/run 스트림 이벤트 */
export type AgentEvent =
  | { type: "start"; runId: string; sessionId: string }
  | { type: "tool"; phase: "started" | "completed" | "failed"; name: string; preview?: string }
  | { type: "token"; text: string }
  | {
      type: "approval";
      requestId: string;
      generation: number;
      command: string;
      description: string;
    }
  | { type: "done"; text: string }
  | { type: "error"; message: string };

/**
 * Hermes 연결 상태를 조회한다.
 * @returns 상태. flayAI API 가 응답하지 않으면 null
 */
export async function agentStatus(): Promise<AgentStatus | null> {
  try {
    const r = await fetch(`${API_BASE}/api/agent/status`);
    return r.ok ? ((await r.json()) as AgentStatus) : null;
  } catch {
    return null;
  }
}

/**
 * Hermes 를 켜거나 끈다. 상태가 바뀔 때까지 서버가 기다렸다가 답한다.
 * @param on true 면 켜고 false 면 끈다
 * @returns 명령 뒤의 상태. 실패면 서버 `detail` 을 담은 Error 를 던진다
 */
export async function setHermesPower(on: boolean): Promise<AgentStatus> {
  const r = await fetch(`${API_BASE}/api/agent/power`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ on }),
  });
  if (!r.ok) {
    const j = (await r.json().catch(() => null)) as { detail?: unknown } | null;
    throw new Error(typeof j?.detail === "string" ? j.detail : `HTTP ${r.status}`);
  }
  return (await r.json()) as AgentStatus;
}

/**
 * 에이전트에 지시를 보내고 SSE 이벤트를 하나씩 콜백으로 전달한다. 스트림이 끝나면 resolve.
 * `: ping` 코멘트와 JSON 이 아닌 프레임은 무시한다. HTTP 오류면 Error 를 던진다.
 * @param prompt 자연어 지시
 * @param sessionId 이어 갈 대화 id(start 이벤트로 받은 값). 새 대화면 null
 * @param onEvent 이벤트 수신 콜백
 * @param signal 중단용 AbortSignal — 끊으면 서버가 실행도 중단한다
 * @returns 스트림 종료 시 resolve 되는 Promise<void>
 */
export async function runAgent(
  prompt: string,
  sessionId: string | null,
  onEvent: (ev: AgentEvent) => void,
  signal: AbortSignal
): Promise<void> {
  const r = await fetch(`${API_BASE}/api/agent/run`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify(sessionId ? { prompt, sessionId } : { prompt }),
    signal,
  });
  if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    // SSE 이벤트 경계: 빈 줄
    const parts = buf.split(/\r?\n\r?\n/);
    buf = parts.pop() ?? "";
    for (const block of parts) {
      const payload = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n")
        .trim();
      if (!payload) continue;
      try {
        onEvent(JSON.parse(payload) as AgentEvent);
      } catch {
        // JSON 이 아닌 프레임은 무시
      }
    }
  }
}

/**
 * 실행 중 에이전트가 낸 승인 요청에 답한다.
 * @param runId 실행 id(start 이벤트로 받은 값)
 * @param choice 한 번 허용 / 거부
 * @param requestId 승인 요청 id(approval 이벤트로 받은 값)
 * @param generation 실행 세대(approval 이벤트로 받은 값)
 * @returns 응답이 접수되면 resolve. 실패면 서버 `detail` 을 담은 Error 를 던진다
 */
export async function answerApproval(
  runId: string,
  choice: ApprovalChoice,
  requestId: string,
  generation: number
): Promise<void> {
  const r = await fetch(`${API_BASE}/api/agent/runs/${encodeURIComponent(runId)}/approval`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ choice, requestId, generation }),
  });
  if (!r.ok) {
    const j = (await r.json().catch(() => null)) as { detail?: unknown } | null;
    throw new Error(typeof j?.detail === "string" ? j.detail : `HTTP ${r.status}`);
  }
}
