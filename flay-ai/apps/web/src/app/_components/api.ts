/** flay-ai API 서버 주소 */
export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";

/** flay-web 주소 — 배우·영상 팝업을 열고 수집 API 를 부르는 데 쓴다 */
export const FLAY_WEB = "https://flay.kamoru.jk";

/** 작품 라이브러리 서버 주소. 화면을 그 서버가 직접 내줄 때는 빈 문자열로 둔다 */
export const LIBRARY_API = process.env.NEXT_PUBLIC_LIBRARY_API ?? "https://flay.kamoru.jk:8443";

/** 형식을 따로 정하지 않은 SSE 이벤트 — `type` 으로 구분한다 */
export type SseEvent = { type?: string; [k: string]: unknown };

/**
 * flay-web 의 영상 상세 화면을 새 창으로 연다.
 * @param opus 품번
 */
export function openFlayPopup(opus: string) {
  window.open(
    `${FLAY_WEB}/dist/popup.flay.html?opus=${encodeURIComponent(opus)}`,
    `flay_${opus}`,
    "width=900,height=1400,resizable=yes,scrollbars=yes"
  );
}

/**
 * 실패한 응답에서 화면에 보일 오류를 만든다.
 * @param r 실패한(`ok` 가 아닌) fetch 응답 — 본문을 읽어 쓴다
 * @returns 서버가 준 `detail` 문구를 담은 오류(없으면 422 는 입력 확인 안내, 그 밖은 HTTP 코드)
 */
export async function failure(r: Response): Promise<Error> {
  const body = (await r.json().catch(() => null)) as { detail?: unknown } | null;
  if (typeof body?.detail === "string" && body.detail) return new Error(body.detail);
  return new Error(r.status === 422 ? "입력한 값을 확인하세요" : `HTTP ${r.status}`);
}

/**
 * JSON API 호출. 응답이 실패면 그 사유(`failure`)를 던진다.
 * @param path `/api/...` 경로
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
  if (!r.ok) throw await failure(r);
  return (await r.json()) as T;
}

/**
 * SSE 응답 본문을 끝까지 읽으며 이벤트(JSON)를 하나씩 넘긴다. `data:` 가 없는 블록(주석·heartbeat)과 JSON 으로
 * 읽히지 않는 블록은 건너뛰고, 빈 줄로 끝나지 않은 마지막 조각은 버린다. `onEvent` 가 던진 예외와 읽기 중단
 * (AbortSignal)은 부른 쪽으로 그대로 올라간다.
 * @param response 성공한 fetch 응답
 * @param onEvent 이벤트를 받을 함수
 * @returns 스트림이 끝나면 resolve 되는 Promise
 */
export async function readSse<E = SseEvent>(
  response: Response,
  onEvent: (ev: E) => void
): Promise<void> {
  if (!response.body) throw new Error("응답이 비었습니다");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    // 이벤트 경계: 빈 줄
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
      let ev: E;
      try {
        ev = JSON.parse(payload) as E;
      } catch {
        continue;
      }
      onEvent(ev);
    }
  }
}
