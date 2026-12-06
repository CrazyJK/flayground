export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";

/** 대화 목록 항목 */
export type SessionItem = { id: number; title: string; updated_at: string; message_count: number };

/** 서버에 저장된 대화 메시지 */
export type TalkMessage = { id: number; role: "user" | "assistant"; content: string; created_at: string };

/** 화면용 메시지 — 저장 전(스트리밍 중) 메시지는 id 가 문자열 임시값, created_at 은 화면에서 만든 시각 */
export type ViewMessage = {
  id: number | string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
};

/**
 * JSON API 호출. 응답이 실패면 서버 `detail`(없으면 HTTP 코드)을 담은 Error 를 던진다.
 * @param path `/api/talk/...` 경로
 * @param method HTTP 메서드(기본 GET)
 * @param body JSON 으로 보낼 본문(선택)
 * @returns 파싱된 JSON 응답
 */
export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const r = await fetch(`${API_BASE}${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try {
      const j = await r.json();
      if (typeof j?.detail === "string") msg = j.detail;
    } catch {
      // 본문이 JSON 이 아니면 HTTP 코드만 표시
    }
    throw new Error(msg);
  }
  return (await r.json()) as T;
}
