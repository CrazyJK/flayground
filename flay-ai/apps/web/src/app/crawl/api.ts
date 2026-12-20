export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";

/** flay-web 수집 잡 상태 — status 가 running 이면 진행 중 */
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

/** flay-web 주소 — 배우·영상 팝업을 여는 데 쓴다 */
export const FLAY_WEB = "https://flay.kamoru.jk";

/** 텍스트 + 링크 쌍(태그·다운로드 공통) */
export type CrawlLink = { text: string; href: string };

/** 배우 — eng 는 컬렉션 표시명(없으면 사이트 표기에서 뽑은 영문명, 그것도 없으면 빈 문자열) */
export type CrawlActress = CrawlLink & { eng: string; jap: string; favorite: boolean };

/** 수집된 포스트 한 건 */
export type CrawlPost = {
  opus: string;
  /** 수집된 포스트 전체를 최신순으로 세운 번호 — 가장 최근 포스트가 1 */
  no: number;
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

/**
 * GET /api/crawl/posts 응답 — total 은 조건(안 본 것)에 맞는 건수, all 은 수집된 포스트 전체 건수.
 * context 는 `context` 쿼리를 줬을 때만(가장 오래된 안 본 포스트보다 과거인 포스트, 가까운 것부터)
 */
export type CrawlPostPage = {
  total: number;
  all: number;
  items: CrawlPost[];
  context?: CrawlPost[];
};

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

/** 한 번의 수집에서 읽을 최대 페이지 수 — 이미 아는 구간에 닿으면 그 전에 스스로 멈춘다 */
const COLLECT_MAX_PAGES = 50;

/**
 * flay-web 수집 잡의 상태를 조회한다(flay-web 서버를 직접 호출).
 * @returns 수집 상태. flay-web 서버가 응답하지 않으면 null
 */
export async function collectStatus(): Promise<CollectState | null> {
  try {
    const r = await fetch(`${FLAY_WEB}/api/v1/crawling/collect/status`);
    return r.ok ? ((await r.json()) as CollectState) : null;
  } catch {
    return null;
  }
}

/**
 * flay-web 에 새 포스트 수집을 시작시킨다. 이미 수집 중이면 진행 중인 상태를 그대로 돌려준다.
 * @returns 시작 직후(또는 진행 중인) 수집 상태
 */
export async function startCollect(): Promise<CollectState> {
  const r = await fetch(`${FLAY_WEB}/api/v1/crawling/collect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ maxPages: COLLECT_MAX_PAGES }),
  });
  // 202 = 시작함, 409 = 이미 실행 중(둘 다 본문은 상태 객체)
  if (r.status !== 202 && r.status !== 409) throw new Error(`HTTP ${r.status}`);
  return (await r.json()) as CollectState;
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
