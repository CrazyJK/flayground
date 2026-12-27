import { LIBRARY_API } from "../../_components/api";

/**
 * 라이브러리 API 의 전체 주소를 만든다.
 * @param path `/flays` 처럼 `/api/v1` 뒤에 올 경로
 * @returns 절대 주소
 */
export const libraryUrl = (path: string): string => `${LIBRARY_API}/api/v1${path}`;

/** 커버 이미지 주소 */
export const coverUrl = (opus: string): string =>
  libraryUrl(`/static/cover/${encodeURIComponent(opus)}`);

/** 번호로 고른 이미지 주소 */
export const imageUrl = (idx: number): string => libraryUrl(`/static/image/${idx}`);

/** 영상 스트림 주소 */
export const movieUrl = (opus: string, index = 0): string =>
  libraryUrl(`/flays/${encodeURIComponent(opus)}/stream/movie/${index}`);

/** 라이브러리 서버가 거절한 요청. `status` 는 HTTP 상태 코드 */
export class LibraryError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

/**
 * 라이브러리 서버에 요청하고 응답을 그대로 돌려준다.
 * @param path `/api/v1` 뒤에 올 경로
 * @param method HTTP 메서드
 * @param body FormData 는 그대로, 그 밖의 값은 JSON 으로 보낸다
 * @param signal 중단 신호
 * @returns 성공 응답. 실패면 서버 문구를 담은 LibraryError 를 던진다
 */
export async function request(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal
): Promise<Response> {
  const isForm = body instanceof FormData;
  const response = await fetch(libraryUrl(path), {
    method,
    signal,
    headers: body === undefined || isForm ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  if (response.ok) return response;
  const reply = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const message = [reply?.message, reply?.error].find((v) => typeof v === "string" && v !== "");
  throw new LibraryError(
    (message as string) ?? `API 요청 실패: ${response.status}`,
    response.status
  );
}

/** 응답 본문을 JSON 으로 읽는다. 본문이 없으면(204) null */
async function toJson<T>(response: Response): Promise<T | null> {
  if (response.status === 204) return null;
  return (await response.json()) as T;
}

/**
 * JSON 을 조회한다.
 * @param path `/api/v1` 뒤에 올 경로
 * @param signal 중단 신호
 * @returns 응답 JSON. 없는 대상(404)이면 null
 */
export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T | null> {
  try {
    return await toJson<T>(await request(path, "GET", undefined, signal));
  } catch (error) {
    if (error instanceof LibraryError && error.status === 404) return null;
    throw error;
  }
}

/**
 * 본문을 보내고 JSON 응답을 받는다.
 * @param method HTTP 메서드
 * @param path `/api/v1` 뒤에 올 경로
 * @param body 보낼 값(선택)
 * @returns 응답 JSON. 본문이 없으면 null
 */
export async function sendJson<T>(method: string, path: string, body?: unknown): Promise<T | null> {
  return toJson<T>(await request(path, method, body));
}
