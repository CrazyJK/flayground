import { API_BASE } from "../../_components/api";

// 회상된 과거 세션(그때 일기 원문 전체)
// 일기 태그 — source: llm(자동) | manual(직접 추가). person 은 사람 사전에 있는 이름.
export type TagItem = { tag: string; source: string; person: boolean };

export type RecallMessage = {
  id?: number;
  role: string;
  content: string;
  raw_html?: string | null;
  created_at: string;
  tags?: TagItem[];
};

export type RecallSession = {
  session_id: number;
  date: string;
  title?: string | null;
  weather?: string | null;
  score?: number;
  messages: RecallMessage[];
};

export type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  images?: string[]; // 사용자 첨부 이미지(미리보기 dataURL)
  videos?: string[]; // 사용자 첨부 동영상(업로드된 asset URL)
  recall?: RecallSession[];
  messageId?: number; // 서버 user 행 id(태그 편집용, tags 이벤트로 수신)
  tags?: TagItem[];
  // 회상 질문으로 판정됐지만 못 찾은 경우(not_found 이벤트): 원문과 그 사용자 메시지 id.
  // 질문은 저장되지 않으므로, 오판이면 '일기로 저장' 버튼으로 되살린다.
  notFound?: { query: string; userId: string };
  status: "streaming" | "done" | "error" | "aborted";
  error?: string;
};

// 레거시 일기 HTML 의 이미지 src(/static/diary-assets/..)를 API 절대경로로 치환
export function withImageHost(html: string): string {
  return html.replaceAll('src="/static/diary-assets/', `src="${API_BASE}/static/diary-assets/`);
}
