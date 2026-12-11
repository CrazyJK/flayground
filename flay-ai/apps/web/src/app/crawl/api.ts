export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";

/** 수집 작업 상태 — status 가 running 이면 진행 중 */
export type CollectState = {
  status: "idle" | "running" | "done" | "error";
  page: number;
  maxPages: number;
  collected: number;
  newCount: number;
  stoppedReason: string | null;
  error: string | null;
  startedAt: number | null;
  finishedAt: number | null;
};

/** GET /api/crawl/status 응답 */
export type CrawlStatus = {
  hermes: { up: boolean; model: string | null };
  flayWeb: { up: boolean };
  collect: CollectState | null;
};

/** flay-web 주소 — 배우·영상 팝업을 여는 데 쓴다 */
export const FLAY_WEB = "https://flay.kamoru.jk";

/** 텍스트 + 링크 쌍(태그·다운로드 공통) */
export type CrawlLink = { text: string; href: string };

/** 배우 — eng 는 컬렉션 표시명(없으면 사이트 표기에서 뽑은 영문명, 그것도 없으면 빈 문자열) */
export type CrawlActress = CrawlLink & { eng: string; jap: string; favorite: boolean };

/** 수집된 포스트 한 건 */
export type CrawlPost = {
  opus: string;
  opusHref: string;
  cover: string;
  release: string;
  posted: string;
  postedHref: string;
  title: string;
  actressList: CrawlActress[];
  downloadList: (CrawlLink & { type: string })[];
  tagList: CrawlLink[];
  collectedAt: number;
  seenAt: number | null;
  /** 컬렉션에 있는 품번이면 그 영상 정보, 없으면 null */
  video: { rank: number; play: number; lastModified: number | null } | null;
};

/** GET /api/crawl/posts 응답 — context 는 `context` 쿼리를 줬을 때만(가장 오래된 안 본 포스트보다 과거인 포스트, 가까운 것부터) */
export type CrawlPostPage = { total: number; items: CrawlPost[]; context?: CrawlPost[] };

/** POST /api/crawl/run 스트림 이벤트 */
export type RunEvent =
  | { type: "start"; runId: string }
  | { type: "tool"; phase: "started" | "completed" | "failed"; name: string; preview?: string }
  | { type: "token"; text: string }
  | { type: "done"; text: string }
  | { type: "error"; message: string };

/**
 * JSON API 호출. 응답이 실패면 서버 `detail`(없으면 HTTP 코드)을 담은 Error 를 던진다.
 * @param path `/api/crawl/...` 경로
 * @param method HTTP 메서드(기본 GET)
 * @returns 파싱된 JSON 응답
 */
export async function api<T>(path: string, method = "GET"): Promise<T> {
  const r = await fetch(`${API_BASE}${path}`, { method });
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

/**
 * 에이전트에 지시를 보내고 SSE 이벤트를 하나씩 콜백으로 전달한다. 스트림이 끝나면 resolve.
 * `: ping` 코멘트와 JSON 이 아닌 프레임은 무시한다. HTTP 오류면 Error 를 던진다.
 * @param prompt 자연어 지시
 * @param onEvent 이벤트 수신 콜백
 * @param signal 중단용 AbortSignal(선택)
 * @returns 스트림 종료 시 resolve 되는 Promise<void>
 */
export async function runCrawl(
  prompt: string,
  onEvent: (ev: RunEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const r = await fetch(`${API_BASE}/api/crawl/run`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify({ prompt }),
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
        onEvent(JSON.parse(payload) as RunEvent);
      } catch {
        // JSON 이 아닌 프레임은 무시
      }
    }
  }
}

/** 이번 세션에 번역한 제목(원문 → 번역문). 같은 제목은 다시 요청하지 않는다 */
export const translatedTitles = new Map<string, string>();
/** 번역 요청 중인 제목(원문 → 진행 중인 요청) — 같은 제목의 동시 요청을 하나로 합친다 */
const translating = new Map<string, Promise<string>>();

/**
 * 일본어 제목을 한국어로 번역한다(로컬 번역 LLM, `POST /api/translate`).
 * 한 번 번역한 제목은 `translatedTitles` 에서 바로 돌려주고, 서버도 번역 결과를 캐시에 남긴다.
 * @param title 일본어 원문 제목
 * @returns 번역문
 */
export function translateTitle(title: string): Promise<string> {
  const done = translatedTitles.get(title);
  if (done !== undefined) return Promise.resolve(done);
  let job = translating.get(title);
  if (!job) {
    job = fetch(`${API_BASE}/api/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: title, target: "ko" }),
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const text = ((await r.json()) as { text: string }).text;
        translatedTitles.set(title, text);
        return text;
      })
      .finally(() => translating.delete(title));
    translating.set(title, job);
  }
  return job;
}
