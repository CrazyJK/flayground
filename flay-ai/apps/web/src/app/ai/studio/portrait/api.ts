import { API_BASE, failure, readSse } from "../../../_components/api";

export const API = `${API_BASE}/api/portrait`;

export const KIND_LABELS = { live: "라이브 포토", video: "영상", photo: "사진" } as const;

/** 소스 하나 — 라이브 포토는 같은 이름의 사진과 영상을 묶은 것. candidates 가 null 이면 아직 안 훑었다 */
export type Source = {
  name: string;
  kind: keyof typeof KIND_LABELS;
  image: string | null;
  video: string | null;
  duration: number | null;
  candidates: number | null;
};
/** 후보 프레임 — t 가 null 이면 라이브 포토의 사진 */
export type Candidate = {
  id: string;
  t: number | null;
  sim: number;
  size: number;
  sharp: number;
  frontal: number;
  score: number;
  width: number;
  height: number;
};
/** 만든 조합 하나 — message 가 있으면 그 조합은 만들지 못했다 */
export type Variant = {
  key: string;
  bright: number;
  enhance: number;
  face: string;
  width?: number;
  height?: number;
  message?: string;
};
/** 뽑은 그림 하나 — id 는 누른 장면이 "scene", 라이브 포토의 사진이 "still", 영상 프레임이 f + 번호 */
export type Pick = {
  id: string;
  t: number | null;
  width: number;
  height: number;
  sim: number | null;
  score: number | null;
  blurry?: boolean; // 같은 영상에서 뽑은 것 중 초점이 나갔거나 흔들린 그림
};
/** 소스에서 뽑아 둔 것 — point 는 누른 자리(0~1), t 는 누른 장면(null = 사진), picked 가 null 이면 아직 없다 */
export type Picks = {
  picked: number | null;
  t: number | null;
  point: [number, number] | null;
  note: string;
  items: Pick[];
};
/** 보관한 사진 */
/** 보관한 사진 — enhances 는 그 사진 크기에 쓸 수 있는 선명하게 값들, saved 는 개선 폴더에 저장한 조합 수 */
export type Result = {
  file: string;
  size: number;
  created: number;
  enhances: number[];
  saved: number;
};
export type Info = {
  sources: Source[];
  source_dir: string;
  result_dir: string;
  face_models: string[];
  margin: [number, number];
  max_variants: number;
  enhanced_dir: string;
};
export type StreamEvent =
  | { type: "progress"; value: number; found: number }
  | ({ type: "done"; scanned?: number; candidates?: Candidate[] } & Partial<Picks>)
  | ({ type: "variant" } & Variant)
  | ({ type: "variant_error"; message: string } & Variant)
  | { type: "error"; message: string };

/**
 * JSON 을 주고받는 요청.
 * @param path /api/portrait 뒤의 경로
 * @param method HTTP 메서드
 * @param body 보낼 값(없으면 본문 없이)
 * @returns 응답 JSON
 */
export async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const r = await fetch(API + path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw await failure(r);
  return r.json() as Promise<T>;
}

/**
 * 오래 걸리는 일을 요청하고 서버가 보내는 진행 이벤트(SSE)를 차례로 넘긴다.
 * @param path /api/portrait 뒤의 경로
 * @param body 보낼 값
 * @param onEvent 이벤트를 받을 함수
 * @param signal 중지 신호 — 끊으면 서버도 그만둔다
 */
export async function stream(
  path: string,
  body: unknown,
  onEvent: (ev: StreamEvent) => void,
  signal: AbortSignal
) {
  const r = await fetch(API + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!r.ok) throw await failure(r);
  await readSse(r, onEvent);
}

/** 주소의 쿼리 문자열을 만든다(빈 값은 뺀다). */
export const query = (params: Record<string, string | number | null | undefined>) =>
  Object.entries(params)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");
