import * as cheerio from 'cheerio';
import { execFile } from 'child_process';
import { config } from '../config';
import { CollectStatus, CrawlParsedPost } from '../domain/crawling';
import { crawlingRepository } from '../sources/crawling-repository';
import { fetchHtmlWithBrowser, isChallengePage } from './browser-fetch.service';

/** 수집 잡 설정 */
const COLLECT = {
  PAGE_INTERVAL: 2000, // 페이지 사이 대기(ms) — 원본 사이트의 연속 요청 차단 방지
  RETRY_DELAYS: [1000, 2000, 4000], // 실패 시 재시도 백오프(ms). 길이가 최대 재시도 횟수
  STOP_KNOWN_COUNT: 10, // 한 페이지에 이미 아는 항목이 이 값 이상이면 멈춘다
  COVER_TIMEOUT: 10000, // 커버 주소 확인 요청 상한(ms)
} as const;

/** 목록 페이지 선택자(프론트 page.crawling.ts 의 parseOfNanojav 와 같은 구조) */
const SELECTORS = {
  CONTENT: '#content > div > div > div:nth-child(2) > div > div',
  COVER_IMG: 'img.cover',
  OPUS_LINK: '.card-content h3.title a',
  POST_LINK: '.card-content p.subtitle a',
  TAGS: '.tags a',
  TAG_ELEMENT: '.tag',
  ACTRESS_LINKS: '.card-content > div.mb-2.buttons.are-small > a',
  DOWNLOAD_LINKS: '.card-content > div.is-uppercase.has-text-weight-bold.buttons > a',
} as const;

/**
 * curl 실행 인자를 만든다. http(s) 주소만 받으며, 주소는 `--` 뒤의 인자 하나로 넘긴다.
 * @param url 대상 URL
 * @returns 인자 배열. http(s) 주소가 아니면 null
 */
export function buildCurlArgs(url: string): string[] | null {
  try {
    if (!['http:', 'https:'].includes(new URL(url).protocol)) return null;
  } catch {
    return null;
  }
  // --compressed로 gzip 응답을 요청해 전송량만 줄인다.
  return ['-s', '--compressed', '--', url];
}

/**
 * URL 의 HTML 을 가져온다. curl 로 받되 Cloudflare 챌린지 페이지면 실제 크롬(전용 프로필)으로 다시 받는다.
 * 대상이 원래 매우 느린 페이지라 타임아웃은 두지 않는다.
 * @param url 대상 URL
 * @returns HTML 본문. http(s) 주소가 아니면 거절
 */
export function fetchPageHtml(url: string): Promise<string> {
  const startTime = Date.now();
  return new Promise<string>((resolve, reject) => {
    const args = buildCurlArgs(url);
    if (!args) {
      reject(new Error(`http(s) 주소가 아닙니다: ${url}`));
      return;
    }
    execFile('curl', args, { maxBuffer: 10 * 1024 * 1024 }, (error, stdout) => {
      if (error) {
        console.error(`[Crawling] curl 오류: ${url} - ${error.message} (${Date.now() - startTime}ms)`);
        reject(error);
        return;
      }
      if (!isChallengePage(stdout)) {
        console.log(`[Crawling] curl 완료: ${url} (${stdout.length} bytes, ${Date.now() - startTime}ms)`);
        resolve(stdout);
        return;
      }
      // Cloudflare 챌린지 페이지 — curl 로는 통과 불가. 실제 크롬(전용 프로필)으로 다시 받는다.
      console.log(`[Crawling] curl 차단(Cloudflare 챌린지) → 크롬으로 재시도: ${url}`);
      fetchHtmlWithBrowser(url)
        .then((html) => {
          console.log(`[Crawling] 크롬 완료: ${url} (${html.length} bytes, ${Date.now() - startTime}ms)`);
          resolve(html);
        })
        .catch((e: Error) => {
          console.error(`[Crawling] 크롬 오류: ${url} - ${e.message} (${Date.now() - startTime}ms)`);
          reject(new Error(`Cloudflare 차단 — ${e.message}`));
        });
    });
  });
}

/**
 * 목록 페이지 HTML 에서 포스트를 추출한다.
 * href·cover 는 사이트 도메인 기준 절대 URL, release·posted 는 파싱 가능하면 yyyy-MM-dd(아니면 trim 한 원문).
 * @param html 목록 페이지 HTML
 * @returns 파싱한 포스트 목록(카드가 없으면 빈 배열)
 */
export function parseListHtml(html: string): CrawlParsedPost[] {
  const $ = cheerio.load(html);
  const domain = config.crawling.domain;

  // 상대 경로를 사이트 도메인 기준 절대 URL 로. 빈 값은 그대로 빈 문자열
  const toAbsolute = (href: string | undefined): string => {
    if (!href) return '';
    try {
      return new URL(href, domain).href;
    } catch {
      return href;
    }
  };
  // 날짜로 파싱되면 yyyy-MM-dd(로컬), 아니면 원문
  const toDate = (text: string): string => {
    const d = new Date(text);
    if (!text || isNaN(d.getTime())) return text;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  return $(SELECTORS.CONTENT)
    .toArray()
    .map((card) => {
      const div = $(card);
      const opusLink = div.find(SELECTORS.OPUS_LINK).first();
      const postLink = div.find(SELECTORS.POST_LINK).first();
      const existsTag = div.find(SELECTORS.TAG_ELEMENT).length > 0;
      const title = div.find(`.card-content > p:nth-child(${existsTag ? 4 : 3})`).first();
      const release = div.find(`.card-content > p:nth-child(${existsTag ? 5 : 4})`).first();

      return {
        opus: opusLink.text().trim(),
        opusHref: toAbsolute(opusLink.attr('href')),
        cover: toAbsolute(div.find(SELECTORS.COVER_IMG).first().attr('src')),
        release: toDate(release.text().trim().replace('Release date:', '').trim()),
        posted: toDate(postLink.text().trim()),
        postedHref: toAbsolute(postLink.attr('href')),
        title: title.text().trim(),
        actressList: div
          .find(SELECTORS.ACTRESS_LINKS)
          .toArray()
          .map((a) => ({ text: $(a).text().trim(), href: toAbsolute($(a).attr('href')) })),
        downloadList: div
          .find(SELECTORS.DOWNLOAD_LINKS)
          .toArray()
          .map((a) => ({
            text: $(a).text().trim(),
            href: toAbsolute($(a).attr('href')),
            type: $(a)
              .find('.tooltip')
              .toArray()
              .map((tip) => $(tip).attr('data-tooltip') ?? '')
              .join(','),
          })),
        tagList: div
          .find(SELECTORS.TAGS)
          .toArray()
          .map((a) => ({ text: $(a).text().trim(), href: toAbsolute($(a).attr('href')) })),
      };
    });
}

/**
 * 커버 주소를 최종 이미지 주소로 바꾼다.
 * 사이트의 커버 주소는 이미지 서버로 보내는 리다이렉트이고, 끝에 붙은 값이 일정 시간 뒤 만료되어 404 가 된다 —
 * 수집할 때 리다이렉트 대상(만료되지 않는 이미지 서버 주소)을 받아 그것을 저장한다.
 * @param cover 목록 페이지에서 파싱한 커버 주소
 * @returns 리다이렉트 대상 주소. 리다이렉트가 아니거나 요청이 실패하면 원래 주소
 */
async function resolveCover(cover: string): Promise<string> {
  if (!cover) return cover;
  try {
    const res = await fetch(cover, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(COLLECT.COVER_TIMEOUT) });
    const location = res.headers.get('location');
    return location ? new URL(location, cover).href : cover;
  } catch {
    return cover;
  }
}

/* ── 수집 잡(동시 1개, 메모리 상태) ── */

const collectStatus: CollectStatus = {
  status: 'idle',
  page: 0,
  maxPages: 0,
  collected: 0,
  newCount: 0,
  stoppedReason: null,
  error: null,
  startedAt: null,
  finishedAt: null,
};

/**
 * 현재 수집 잡 상태(복사본)
 * @returns 상태 객체
 */
export function getCollectStatus(): CollectStatus {
  return { ...collectStatus };
}

/** 수집 잡 페이지 단위 진행 결과 */
export interface CollectPageResult {
  page: number;
  /** 그 페이지에서 파싱한 항목 수 */
  items: number;
  /** 그 페이지에서 crawl_post 에 처음 들어간 건수 */
  inserted: number;
  /** 그 페이지의 "이미 아는 항목" 수 */
  known: number;
}

/**
 * 수집 잡을 백그라운드로 시작한다(HTTP 라우트용). 이미 실행 중이면 시작하지 않는다.
 * @param maxPages 최대 페이지 수
 * @param refresh true 면 이미 아는 항목을 만나도 멈추지 않고 maxPages 까지 다시 읽는다
 * @returns 시작 여부와 상태 객체
 */
export function startCollect(maxPages: number, refresh = false): { started: boolean; status: CollectStatus } {
  if (collectStatus.status === 'running') return { started: false, status: getCollectStatus() };
  void runCollect(maxPages, undefined, refresh); // 첫 await 전에 running 상태로 바뀐다
  return { started: true, status: getCollectStatus() };
}

/**
 * 1페이지부터 목록을 가져와 파싱 → 커버 주소를 최종 이미지 주소로 바꿈 → crawl_post 에 페이지 단위로 upsert 한다(HTTP 라우트·CLI 공용).
 * 멈춤: 항목 0건(empty) / 이미 아는 항목 STOP_KNOWN_COUNT 이상(known) / maxPages 도달(maxPages).
 * refresh 면 known 으로 멈추지 않고 maxPages 까지 읽어, 이미 수집한 포스트의 내용(커버 주소 등)을 새로 받는다.
 * maxPages·오류·강제 종료로 끝난 실행이 수집한 포스트는 다음 실행에서 아는 항목으로 세지 않아, 다음 실행이 그 구간을 지나 아는 구간까지 이어 간다.
 * 가져오기 실패는 RETRY_DELAYS 백오프로 재시도하고, 모두 실패하면 error 상태로 끝낸다.
 * @param maxPages 최대 페이지 수
 * @param onPage 페이지를 저장할 때마다 호출되는 콜백(선택)
 * @param refresh true 면 이미 아는 항목을 만나도 멈추지 않고 maxPages 까지 다시 읽는다
 * @returns 종료 시점의 상태 객체. 이미 실행 중이면 오류
 */
export async function runCollect(maxPages: number, onPage?: (result: CollectPageResult) => void, refresh = false): Promise<CollectStatus> {
  if (collectStatus.status === 'running') throw new Error('수집 잡이 이미 실행 중입니다');
  Object.assign(collectStatus, { status: 'running', page: 0, maxPages, collected: 0, newCount: 0, stoppedReason: null, error: null, startedAt: Date.now(), finishedAt: null });

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const listUrl = config.crawling.domain + config.crawling.listPath;
  const collectedAt = collectStatus.startedAt!;
  // 아는 구간에 닿았는지 — 닿았으면 그 위로는 빈 구간이 없다
  let reachedKnown = false;

  try {
    const openSince = crawlingRepository.beginCollect(collectedAt);
    for (let page = 1; ; page++) {
      collectStatus.page = page;
      const url = listUrl + page;

      // 가져오기(+재시도). 빈 응답도 실패로 본다
      let html = '';
      for (let attempt = 0; ; attempt++) {
        try {
          html = await fetchPageHtml(url);
          if (!html) throw new Error('응답 없음');
          break;
        } catch (e) {
          if (attempt >= COLLECT.RETRY_DELAYS.length) throw e;
          console.warn(`[Crawling] 수집 ${page}페이지 실패(${(e as Error).message}) - ${attempt + 1}/${COLLECT.RETRY_DELAYS.length} 재시도`);
          await sleep(COLLECT.RETRY_DELAYS[attempt]!);
        }
      }

      // 파싱·저장
      const posts = parseListHtml(html);
      if (posts.length === 0) {
        collectStatus.stoppedReason = 'empty';
        break;
      }
      await Promise.all(
        posts.map(async (post) => {
          post.cover = await resolveCover(post.cover);
        })
      );
      const { inserted, known } = crawlingRepository.savePostPage(posts, page, collectedAt, openSince);
      collectStatus.collected += posts.length;
      collectStatus.newCount += inserted;
      console.log(`[Crawling] 수집 ${page}페이지: ${posts.length}건, 신규 ${inserted}건, 이미 아는 항목 ${known}건`);
      onPage?.({ page, items: posts.length, inserted, known });

      // 멈춤 조건
      if (known >= COLLECT.STOP_KNOWN_COUNT) {
        reachedKnown = true;
        if (!refresh) {
          collectStatus.stoppedReason = 'known';
          break;
        }
      }
      if (page >= collectStatus.maxPages) {
        collectStatus.stoppedReason = 'maxPages';
        break;
      }
      await sleep(COLLECT.PAGE_INTERVAL);
    }
    // 아는 구간(또는 목록 끝)에 닿았으면 빈 구간이 없다. 상한에서 끝났으면 다음 실행이 같은 구간을 다시 훑는다
    if (reachedKnown || collectStatus.stoppedReason !== 'maxPages') crawlingRepository.completeCollect();
    collectStatus.status = 'done';
  } catch (e) {
    collectStatus.status = 'error';
    collectStatus.error = (e as Error).message;
    console.error(`[Crawling] 수집 오류: ${collectStatus.error}`);
  } finally {
    collectStatus.finishedAt = Date.now();
    console.log(`[Crawling] 수집 종료: ${collectStatus.status} (${collectStatus.stoppedReason ?? '-'}) - ${collectStatus.page}페이지, 수집 ${collectStatus.collected}건, 신규 ${collectStatus.newCount}건`);
  }
  return getCollectStatus();
}
