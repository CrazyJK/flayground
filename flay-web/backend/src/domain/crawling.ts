/** 크롤링 목록 페이지의 링크 항목(배우·태그) */
export interface CrawlLink {
  text: string;
  /** 사이트 도메인 기준 절대 URL */
  href: string;
}

/** 크롤링 목록 페이지의 다운로드 링크 */
export interface CrawlDownload extends CrawlLink {
  /** 다운로드 버튼의 tooltip 들을 ',' 로 결합한 값 */
  type: string;
}

/** 본 기록(품번 + 본 시각) */
export interface CrawlRecord {
  opus: string;
  /** 본 시각(ms epoch) */
  date: number;
}

/** 목록 HTML 에서 파싱한 포스트 한 건 */
export interface CrawlParsedPost {
  opus: string;
  opusHref: string;
  /** 파싱 직후에는 사이트의 커버 주소(만료되는 리다이렉트), 저장할 때는 리다이렉트 대상인 이미지 서버 주소 */
  cover: string;
  /** 파싱 가능하면 yyyy-MM-dd, 아니면 trim 한 원문 */
  release: string;
  /** 파싱 가능하면 yyyy-MM-dd, 아니면 trim 한 원문 */
  posted: string;
  postedHref: string;
  title: string;
  actressList: CrawlLink[];
  downloadList: CrawlDownload[];
  tagList: CrawlLink[];
}

/** 저장된 수집 포스트(`GET /crawling/posts` 항목) */
export interface CrawlPost extends CrawlParsedPost {
  /** 처음 수집한 실행의 시작 시각(ms epoch) */
  collectedAt: number;
  /** 본 시각(ms epoch). 본 기록이 없으면 null */
  seenAt: number | null;
}

/** 수집 잡 진행 상태 */
export type CollectStatusType = 'idle' | 'running' | 'done' | 'error';

/** 수집 잡 멈춤 사유 */
export type CollectStoppedReason = 'empty' | 'known' | 'maxPages';

/** 수집 잡 상태 객체 */
export interface CollectStatus {
  status: CollectStatusType;
  /** 진행 중이거나 마지막으로 처리한 페이지 번호 */
  page: number;
  maxPages: number;
  /** 이번 실행에서 파싱한 항목 수(이미 아는 항목 포함) */
  collected: number;
  /** 이번 실행에서 crawl_post 에 처음 들어간 건수 */
  newCount: number;
  stoppedReason: CollectStoppedReason | null;
  error: string | null;
  startedAt: number | null;
  finishedAt: number | null;
}
