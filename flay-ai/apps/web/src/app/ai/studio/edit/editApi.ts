import { useEffect, useEffectEvent } from "react";
import { API_BASE, failure, readSse } from "../../../_components/api";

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

export const WHEEL_GAP_MS = 200; // 휠로 그림을 넘긴 뒤 다음 넘김까지 기다리는 시간 — 한 번 굴림에 여러 장 넘어가지 않게
export const MAX_PROMPT = 2000; // 서버가 받는 지시문 길이 상한(바꿀 것과 지킬 것을 합친 길이)
// 경계가 사진 밖으로 나가 있으면 지시문 끝에 붙이는 문장
export const FILL_MARGIN =
  "Extend the scene naturally into the blank white margins around the photo so the whole image looks like one continuous photo.";
export const PAD_MAX = 0.5; // 경계가 사진 밖으로 나갈 수 있는 한도(사진 가로·세로 대비 비율)
export const EDGE_SNAP = 0.015; // 경계의 변이 사진 가장자리에서 이 안(사진 대비 비율)이면 가장자리에 붙인다

/**
 * 서버 저장 폴더의 결과 하나 — file·created·favorite(favorite 폴더에 있는지)는 늘 있고, 나머지(만든 정보)는 정보 파일이 있는 결과에만 있다.
 * options 는 만들 때 쓴 값(값 이름 -> 값), source 는 서버가 보관한 원본 사진의 이름, source_name 은 올린 파일 이름.
 * source2·source2_name 은 둘째 그림, merge 는 사진 합성 화면의 상태와 원본 이름 — 둘 중 하나라도 있으면 사진 합성으로 만든 결과다.
 * bytes 는 결과 파일의 크기, width·height 는 만든 정보가 없어도 서버가 그림에서 읽어 준다
 */
export type StoredResult = {
  file: string;
  created: string;
  favorite: boolean;
  bytes: number;
  model?: string;
  label?: string;
  change?: string;
  keep?: string;
  seed?: number;
  options?: Record<string, number>;
  lora?: string;
  loras?: { name: string; strength: number }[];
  source?: string;
  source_name?: string;
  source2?: string;
  source2_name?: string;
  merge?: Record<string, unknown>;
  width?: number;
  height?: number;
  seconds?: number;
};

/** 요청마다 바꿀 수 있는 값 하나 — value 는 서버 설정의 기본값 */
export type Param = { name: string; value: number; min: number; max: number; step: number };

/** 모델에 붙인 LoRA 하나 — name 은 서버 LoRA 폴더 기준 파일 이름, strength 는 세기(1 = 만든 그대로) */
export type Lora = { name: string; strength: number };

/**
 * 서버 LoRA 폴더에 있는 파일 하나 — tag 는 기능을 한 단어로 적은 이름(없으면 빈 문자열), note 는 용도,
 * models 는 쓸 수 있는 모델 이름(null = 가리지 않음), strength 는 붙일 때의 세기,
 * prompt 는 사진 합성에서 이 LoRA 를 켜면 지시문 끝에 붙일 문장(없으면 빈 문자열)
 */
export type LoraFile = {
  name: string;
  tag: string;
  note: string;
  models: string[] | null;
  strength: number;
  prompt: string;
};

/**
 * 고를 수 있는 편집 모델 — ready 는 서버에 모델 파일이 모두 있는지, multi 는 사진을 두 장 받는지,
 * params 는 요청마다 바꿀 수 있는 값, lora 는 설정에 고정된 LoRA 파일(없으면 빈 문자열), loras 는 지시 편집에서 붙인 LoRA
 */
export type Model = {
  name: string;
  label: string;
  note: string;
  ready: boolean;
  multi: boolean;
  params: Param[];
  lora: string;
  loras: Lora[];
};

/**
 * `GET /api/photo/edit/models` 응답 — save_dir 는 결과를 자동 저장하는 폴더, lora_dir 는 LoRA 파일을 넣는 폴더,
 * lora_files 는 거기 있는 파일, lora_strength 는 LoRA 세기의 [최소, 최대, 간격]
 */
export type ModelList = {
  models: Model[];
  save_dir: string;
  lora_dir: string;
  lora_files: LoraFile[];
  lora_strength: number[];
};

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
 * 결과 그림의 주소.
 * @param file 결과 파일 이름
 * @returns 서버가 그 파일을 주는 주소
 */
export const resultUrl = (file: string) =>
  `${API_BASE}/api/photo/edit/results/${encodeURIComponent(file)}`;

/**
 * 결과를 만들 때 보낸 원본 사진의 주소.
 * @param name 서버가 보관한 원본의 파일 이름
 * @returns 원본 사진의 주소
 */
export const sourceUrl = (name: string) =>
  `${API_BASE}/api/photo/edit/sources/${encodeURIComponent(name)}`;

/**
 * 사진 합성으로 만든 결과인지 — 화면 상태(merge)나 둘째 그림(source2)이 있으면 그렇다.
 * @param r 결과
 * @returns 사진 합성으로 만들었으면 true
 */
export const isMerge = (r: Pick<StoredResult, "merge" | "source2">) => !!(r.merge || r.source2);

/**
 * 편집 모델 목록과 저장 폴더·LoRA 파일을 받는다.
 * @returns 서버의 응답(실패면 그 사유를 던진다)
 */
export async function fetchModels(): Promise<ModelList> {
  const r = await fetch(`${API_BASE}/api/photo/edit/models`);
  if (!r.ok) throw await failure(r);
  return (await r.json()) as ModelList;
}

/**
 * 서버가 보관한 원본 사진 하나를 받는다(실패면 그 사유를 던진다).
 * @param name 서버가 보관한 원본의 파일 이름
 * @param fileName 받은 파일에 붙일 이름(없으면 보관한 이름)
 * @returns 받은 사진
 */
export async function fetchSource(name: string, fileName?: string): Promise<File> {
  const r = await fetch(sourceUrl(name));
  if (!r.ok) throw await failure(r);
  const blob = await r.blob();
  return new File([blob], fileName ?? name, { type: blob.type });
}

/**
 * 결과 파일 하나를 서버에서 지우고 다른 창에 알린다(되돌릴 수 없다). 이미 없는 파일(404)은 지운 것으로 본다.
 * @param file 지울 결과의 파일 이름
 */
export async function deleteResult(file: string) {
  const r = await fetch(resultUrl(file), { method: "DELETE" });
  if (!r.ok && r.status !== 404) throw await failure(r);
  notifyGallery({ type: "deleted", file });
}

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
  if (win.location.href === "about:blank") win.location.href = "/ai/studio/gallery";
  win.focus();
  return true;
}

/**
 * 갤러리와 잇는다 — 다른 창이 알린 결과의 변화(GALLERY_CHANNEL)를 받고, 갤러리 창의 다시 만들기(postMessage)에는
 * 받았다고 답한 뒤 이 창을 앞으로 가져와 넘긴다.
 * @param busyNote 다시 만들기를 받을 수 없을 때 갤러리에 보일 안내 — 빈 문자열이면 받는다
 * @param onChange 결과의 변화를 받을 함수
 * @param onRedo 다시 만들 결과를 받을 함수
 */
export function useGalleryLink(
  busyNote: string,
  onChange: (msg: GalleryMessage) => void,
  onRedo: (item: StoredResult) => void
) {
  const handleChange = useEffectEvent(onChange);
  const handleRedo = useEffectEvent((e: MessageEvent<RedoMessage>) => {
    const reply: RedoReply = { type: REDO_REPLY, note: busyNote };
    (e.source as Window | null)?.postMessage(reply, e.origin);
    if (busyNote) return;
    window.focus();
    onRedo(e.data.item);
  });
  useEffect(() => {
    const channel = new BroadcastChannel(GALLERY_CHANNEL);
    channel.onmessage = (e: MessageEvent<GalleryMessage>) => handleChange(e.data);
    const onMessage = (e: MessageEvent<RedoMessage>) => {
      if (e.origin === window.location.origin && e.data?.type === REDO_MESSAGE) handleRedo(e);
    };
    window.addEventListener("message", onMessage);
    return () => {
      channel.close();
      window.removeEventListener("message", onMessage);
    };
  }, []);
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
 * 편집을 요청하고 서버가 보내는 진행 이벤트(SSE)를 차례로 넘긴다. 끝을 알리는 이벤트(done·error) 없이 스트림이
 * 끝나면(API 가 도중에 재시작됨 등) 오류를 던진다.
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
  if (!r.ok) throw await failure(r);
  let ended = false; // 끝을 알리는 이벤트를 받았는지
  await readSse<EditEvent>(r, (ev) => {
    if (ev.type === "done" || ev.type === "error") ended = true;
    onEvent(ev);
  });
  if (!ended) throw new Error("응답이 중간에 끊겼습니다");
}
