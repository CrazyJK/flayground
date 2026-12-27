import { API_BASE } from "../../_components/api";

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
