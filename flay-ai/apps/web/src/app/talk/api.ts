export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";

/** 대화 목록 항목 — set_id 는 이 대화에 적용한 설정 세트 */
export type SessionItem = {
  id: number;
  title: string;
  updated_at: string;
  message_count: number;
  set_id: number;
};

/** 설정 세트(성격·말투, 내 정보, 인물, 상상, 강조 묶음) — session_count 는 이 세트를 쓰는 대화 수 */
export type TalkSet = { id: number; name: string; session_count: number };

/** 첨부 사진·동영상 — url 은 서버 경로(/static/talk-assets/..) 또는 전송 전 미리보기(blob:), caption 은 비전 모델의 묘사 */
export type Attachment = { kind: "image" | "video"; url: string; caption: string };

/** 서버에 저장된 대화 메시지 */
export type TalkMessage = {
  id: number;
  role: "user" | "assistant";
  content: string;
  created_at: string;
  attachments: Attachment[];
};

/** 화면용 메시지 — 저장 전(스트리밍 중) 메시지는 id 가 문자열 임시값, created_at 은 화면에서 만든 시각 */
export type ViewMessage = {
  id: number | string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
  attachments: Attachment[];
};

/**
 * 첨부 URL 을 브라우저가 열 수 있는 주소로 바꾼다.
 * @param url 서버 경로 또는 blob 미리보기 주소
 * @returns 서버 경로면 API 주소를 붙인 절대 주소, 아니면 그대로
 */
export function assetSrc(url: string): string {
  return url.startsWith("/") ? API_BASE + url : url;
}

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
