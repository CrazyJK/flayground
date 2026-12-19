import type { StoredResult } from "./Gallery";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";
// 갤러리에서 사진 합성 결과를 다시 만들 때 그 결과 항목(JSON)을 사진 합성 화면에 넘기는 sessionStorage 키
export const MERGE_REDO_KEY = "flayai-merge-redo";
// 사진 합성 화면에서 지시 편집 결과를 다시 만들 때 그 결과 항목(JSON)을 지시 편집 화면에 넘기는 키
export const EDIT_REDO_KEY = "flayai-edit-redo";

// 갤러리 팝업 창의 이름 — 지시 편집·사진 합성 어느 쪽에서 열어도 이 이름의 창 하나만 쓴다
const GALLERY_WINDOW = "flayai-gallery";
// 결과가 생기거나 지워지거나 favorite 로 옮겨진 것을 같은 출처의 다른 창(갤러리·지시 편집·사진 합성)에 알리는 채널
export const GALLERY_CHANNEL = "flayai-gallery";
// 갤러리 팝업이 연 화면(opener)에 보내는 다시 만들기 메시지와, 받은 화면이 돌려주는 답의 타입
export const REDO_MESSAGE = "flayai-gallery-redo";
export const REDO_REPLY = "flayai-gallery-redo-reply";
export const POPUP_BLOCKED =
  "브라우저가 갤러리 창을 막았습니다 — 주소 표시줄의 팝업 차단 아이콘에서 이 사이트의 팝업을 허용하세요";

/** GALLERY_CHANNEL 로 오가는 알림 — 보낸 창 자신에게는 오지 않는다 */
export type GalleryMessage =
  | { type: "added"; file: string }
  | { type: "deleted"; file: string }
  | { type: "favorite"; file: string; on: boolean };

/** 갤러리 팝업 → 연 화면: 이 결과로 다시 만들기 */
export type RedoMessage = { type: typeof REDO_MESSAGE; item: StoredResult };

/** 연 화면 → 갤러리 팝업: 받았다는 답 — note 는 갤러리에 보일 한 줄 안내(없으면 빈 문자열) */
export type RedoReply = { type: typeof REDO_REPLY; note: string };

/**
 * 결과의 변화를 다른 창에 알린다.
 * @param msg 알릴 내용
 */
export function notifyGallery(msg: GalleryMessage) {
  const channel = new BroadcastChannel(GALLERY_CHANNEL);
  channel.postMessage(msg);
  channel.close();
}

/**
 * 갤러리 팝업을 연다 — 이미 떠 있으면 다시 불러오지 않고 앞으로만 가져온다(보던 자리가 남는다).
 * 이름 있는 창을 다시 얻으면 그 창의 opener 가 이 화면으로 바뀌어, 갤러리의 다시 만들기는 마지막으로 연 화면이 받는다.
 * @returns 창을 얻었으면 true, 팝업이 막혔으면 false
 */
export function openGallery(): boolean {
  const win = window.open("", GALLERY_WINDOW, "width=1200,height=900,resizable=yes,scrollbars=yes");
  if (!win) return false;
  // 새로 만든 창은 빈 주소다 — 그때만 갤러리로 보낸다
  if (win.location.href === "about:blank") win.location.href = "/studio/gallery";
  win.focus();
  return true;
}

// 바꿀 수 있는 값의 화면 이름과 설명 — 키는 서버가 주는 값 이름
export const PARAM_TEXT: Record<string, { label: string; hint: string }> = {
  steps: { label: "그리는 단계", hint: "많을수록 느리고 정교해집니다" },
  cfg: { label: "CFG 세기", hint: "1보다 크면 단계마다 두 번 계산해 느려집니다" },
  guidance: { label: "지시 강도", hint: "높이면 지시문을 더 따르고 낮추면 원본을 더 지킵니다" },
  megapixels: { label: "편집 크기", hint: "백만 화소 — 클수록 느리고 GPU 메모리를 더 씁니다" },
};

/** 서버가 보내는 진행 이벤트 */
export type EditEvent =
  | { type: "stage"; label: string }
  | { type: "progress"; value: number; max: number }
  | { type: "preview"; image: string }
  | {
      type: "done";
      image: string;
      file: string;
      width: number;
      height: number;
      seed: number;
      seconds: number;
      stages: [string, number][];
    }
  | { type: "error"; message: string };

/**
 * 편집을 요청하고 서버가 보내는 진행 이벤트(SSE)를 차례로 넘긴다.
 * @param form 사진·지시문·모델과 바꿀 값을 담은 요청 본문
 * @param onEvent 이벤트를 받을 함수
 * @param signal 중지 신호 — 끊으면 서버도 편집을 그만둔다
 */
export async function runEdit(
  form: FormData,
  onEvent: (ev: EditEvent) => void,
  signal: AbortSignal
) {
  const r = await fetch(`${API_BASE}/api/photo/edit`, { method: "POST", body: form, signal });
  if (!r.ok || !r.body) {
    const detail = await r
      .json()
      .then((j) => (typeof j.detail === "string" ? j.detail : ""))
      .catch(() => "");
    throw new Error(detail || (r.status === 422 ? "입력한 값을 확인하세요" : `HTTP ${r.status}`));
  }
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
      if (payload) onEvent(JSON.parse(payload) as EditEvent);
    }
  }
}
