import type { CrawlRecord } from '@domain/crawling';
import DateUtils from '@lib/common/DateUtils';
import { showConfirm } from '@lib/components/showConfirm';
import ApiClient from '@lib/services/ApiClient';
import FlayFetch from '@lib/services/FlayFetch';
import FlaySearch, { popupActress, popupFlay } from '@lib/services/FlaySearch';
import './inc/Page';
import './page.crawling.scss';

interface LinkItem {
  text: string;
  href: string;
}

interface DownloadItem extends LinkItem {
  type: string;
}

interface VideoInfo {
  error?: boolean;
  rank?: number;
  play?: number;
  lastModified?: number;
}

interface ActressItem extends LinkItem {
  eng?: string;
  jap?: string;
  fav?: string;
}

interface CrawlingItem {
  opus: LinkItem;
  cover: string;
  release: string;
  posted: LinkItem;
  title: string;
  actressList: ActressItem[];
  downloadList: DownloadItem[];
  tagList: LinkItem[];
  srcPageNo: number; // 이 아이템을 가져온 소스 페이지 번호(다시 요청 시 교체 범위 식별용)
}

/**
 * 크롤링 페이지 설정 상수
 */
const CONFIG = {
  DOMAIN: 'https://www.nanojav.com',
  PAGE_INTERVAL: 2000, // 연속 크롤링 시 페이지 사이 대기(ms) — 원본 사이트의 연속 요청 차단 방지
  STOP_VIEWED_COUNT: 10, // 멈춤 조건: 한 페이지에 본 영상이 이 값 이상이면 연속 크롤링을 끝낸다(검색 모드 제외)
  ASK_PAGE_COUNT: 30, // 멈춤 조건을 만나지 못한 채 이 페이지 수만큼 구할 때마다 일단 멈추고 계속 여부를 묻는다
  ITEMS_PER_PAGE: 15,
  CACHE_SIZE_LIMIT: 1000,
  ANIMATION_DURATION: 500,
  MAX_RETRY: 3, // 크롤링 실패 시 자동 재시도 최대 횟수
  RETRY_DELAYS: [1000, 2000, 4000], // 재시도 백오프 지연(ms)
  SELECTORS: {
    CONTENT: '#content > div > div > div:nth-child(2) > div > div',
    COVER_IMG: 'img.cover',
    OPUS_LINK: '.card-content h3.title a',
    POST_LINK: '.card-content p.subtitle a',
    TAGS: '.tags a',
    TAG_ELEMENT: '.tag',
    ACTRESS_LINKS: '.card-content > div.mb-2.buttons.are-small > a',
    DOWNLOAD_LINKS: '.card-content > div.is-uppercase.has-text-weight-bold.buttons > a',
  },
} as const;

const LIST_URL = CONFIG.DOMAIN + '/jav/?order=new&type=jav&page=';
const SEARCH_URL = CONFIG.DOMAIN + '/jav/search/?opr=AND&sort=release_date&q='; // release_date | new
const domParser = new DOMParser();

/**
 * 이 브라우저의 IndexedDB(`nano-db` / `Nano`)에 남아 있는 본 기록을 서버 저장소로 옮긴다.
 * 서버는 같은 품번이면 더 최근 시각을 유지하므로 여러 브라우저에서 실행돼도 안전하다.
 * 모두 옮긴 뒤 IndexedDB 를 지워 한 번만 실행된다. DB 가 없으면 아무것도 하지 않는다.
 * @returns 이전이 끝나면(또는 할 것이 없으면) resolve
 */
async function migrateNanoRecords(): Promise<void> {
  const DB_NAME = 'nano-db';
  const CHUNK = 1000; // 요청 본문 한도(100kb) 안에 들도록 나눠 보낸다
  try {
    if (!(await indexedDB.databases()).some((d) => d.name === DB_NAME)) return;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const records = db.objectStoreNames.contains('Nano')
      ? await new Promise<CrawlRecord[]>((resolve, reject) => {
          const req = db.transaction('Nano').objectStore('Nano').getAll();
          req.onsuccess = () => resolve(req.result as CrawlRecord[]);
          req.onerror = () => reject(req.error);
        })
      : [];
    db.close();
    const valid = records.filter((r) => typeof r.opus === 'string' && r.opus !== '' && Number.isFinite(r.date));
    for (let i = 0; i < valid.length; i += CHUNK) {
      await ApiClient.post('/crawling/records/import', { records: valid.slice(i, i + CHUNK).map(({ opus, date }) => ({ opus, date })) });
    }
    indexedDB.deleteDatabase(DB_NAME);
    console.log(`✅ [Store] 브라우저 본 기록 ${valid.length}건을 서버로 옮겼습니다`);
  } catch (err) {
    console.error('❌ [Store] 브라우저 본 기록 이전 실패(다음 접속 때 다시 시도):', err);
  }
}
const nanoMigrated = migrateNanoRecords();

/**
 * DOM 요소 관리 및 유틸리티 클래스
 */
class DOMManager {
  private elementCache = new Map<string, HTMLElement>();

  /**
   * 요소를 캐시하여 반복적인 DOM 쿼리를 최적화
   */
  getElement<T extends HTMLElement>(selector: string): T | null {
    if (!this.elementCache.has(selector)) {
      const element = document.querySelector(selector) as T;
      if (element) {
        this.elementCache.set(selector, element);
      }
      return element;
    }
    return this.elementCache.get(selector) as T;
  }

  /**
   * 안전한 텍스트 추출
   */
  getText(element: HTMLElement | null): string {
    return element?.textContent?.trim() ?? '';
  }

  /**
   * 안전한 href 속성 추출
   */
  getHref(element: HTMLElement | null): string {
    return element?.getAttribute('href') ?? '';
  }

  /**
   * 요소 애니메이션
   */
  animate(element: HTMLElement | null, keyframes: Keyframe[], options: KeyframeAnimationOptions): void {
    element?.animate(keyframes, options);
  }

  /**
   * 클립보드 복사
   */
  async copyToClipboard(text: string, targetElement?: HTMLElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      if (targetElement) {
        this.animate(targetElement, [{ transform: 'scale(1.25)' }, { transform: 'none' }], { duration: CONFIG.ANIMATION_DURATION, iterations: 1 });
      }
    } catch (error) {
      console.error('클립보드 복사 실패:', error);
    }
  }
}

/**
 * 캐시 관리 클래스
 */
class CacheManager {
  private videoCache = new Map<string, VideoInfo>();
  private actressCache = new Map<string, ActressItem[]>();
  private recordCache = new Map<string, { date: number } | null>();

  /**
   * 비디오 캐시 관리
   */
  getVideo(opus: string): VideoInfo | null {
    return this.videoCache.get(opus) ?? null;
  }

  setVideo(opus: string, video: VideoInfo): void {
    this.videoCache.set(opus, video);
    this.#limitCacheSize(this.videoCache);
  }

  /**
   * 배우 캐시 관리
   */
  getActress(name: string): ActressItem[] {
    return this.actressCache.get(name) ?? [];
  }

  setActress(name: string, actress: ActressItem[]): void {
    this.actressCache.set(name, actress);
    this.#limitCacheSize(this.actressCache);
  }

  /**
   * 레코드 캐시 관리
   */
  getRecord(opus: string): { date: number } | null {
    return this.recordCache.get(opus) ?? null;
  }

  setRecord(opus: string, record: { date: number } | null): void {
    this.recordCache.set(opus, record);
    this.#limitCacheSize(this.recordCache);
  }

  /**
   * 캐시 크기 제한
   */
  #limitCacheSize<T>(cache: Map<string, T>): void {
    if (cache.size > CONFIG.CACHE_SIZE_LIMIT) {
      const firstKey = cache.keys().next().value;
      if (firstKey) {
        cache.delete(firstKey);
      }
    }
  }

  /**
   * 모든 캐시 정리
   */
  clearAll(): void {
    this.videoCache.clear();
    this.actressCache.clear();
    this.recordCache.clear();
  }
}

/**
 * 크롤링 페이지 메인 클래스
 * nanojav.com 사이트 크롤링 및 데이터 표시 기능을 제공
 */
class Page {
  #itemList: CrawlingItem[] = [];
  #startPageNo = 0;
  #paging = {
    srcPageNo: 0,
    itemIndex: 0,
    itemLength: 0,
  };
  #crawlingStartTime = 0; // 크롤링 시작 시간
  #isSearchMode = false; // 검색 모드 여부
  #searchQuery = ''; // 검색어

  // 크롤링 요청 상태 관리
  #isFetching = false; // 크롤링 요청 진행 중 여부(중복 요청 방지)
  #autoCrawl = false; // 연속 크롤링 진행 중(멈춤 조건까지 다음 페이지를 이어서 구함)
  #retryCount = 0; // 현재 페이지 자동 재시도 횟수
  #crawlTimer: ReturnType<typeof setTimeout> | null = null; // 재시도 지연·다음 페이지 대기 타이머
  #firstItemShown = false; // 보기 시작 여부(보기 버튼을 누르기 전에는 카드 내비게이션을 받지 않는다)
  #noMoreData = false; // 더 이상 가져올 데이터 없음(마지막 페이지 도달)
  #reloadPageNo: number | null = null; // 다시 요청 중인 소스 페이지 번호(null이면 일반 크롤링)
  #loadedPageNo = 0; // 데이터 수신이 완료된 마지막 소스 페이지(진행 중인 srcPageNo와 구분)
  #coverPrefetchPool = new Set<HTMLImageElement>(); // 커버 이미지 백그라운드 프리페치(로드 완료 전까지 참조 유지)

  // 휠 내비게이션 잠금(관성 스크롤로 여러 카드 건너뛰는 것 방지)
  #wheelLocked = false;
  #wheelIdleTimer: ReturnType<typeof setTimeout> | null = null;

  // 의존성 주입을 통한 유틸리티 클래스 사용
  private domManager = new DOMManager();
  private cacheManager = new CacheManager();

  article: HTMLElement;
  noticeRetryBtn: HTMLButtonElement;
  itemRepository: HTMLElement;
  progress: HTMLElement;
  pageSquares: HTMLElement;
  viewBtn: HTMLButtonElement;
  continueBtn: HTMLButtonElement;

  constructor() {
    console.log(`🚀 [Init] 크롤링 페이지 초기화 시작`);

    // URL 파라미터 확인
    const urlParams = new URLSearchParams(window.location.search);
    const searchQuery = urlParams.get('q');

    if (searchQuery) {
      console.log(`🔍 [Init] 검색 모드로 초기화 - 검색어: "${searchQuery}"`);
    } else {
      console.log(`📄 [Init] 일반 모드로 초기화`);
    }

    document.querySelector('#startBtn')!.addEventListener('click', () => {
      console.log(`▶️ [Start] 수동 크롤링 시작 버튼 클릭`);
      this.#startPageNo = parseInt((document.querySelector('#srcPageNo') as HTMLInputElement).value);
      this.#paging.srcPageNo = this.#startPageNo;
      console.log(`📄 [Start] 시작 페이지: ${this.#startPageNo}`);
      this.#firstItemShown = false;
      this.#retryCount = 0;
      this.#autoCrawl = true;
      this.progress.classList.remove('hide');
      this.#callCrawling();
      document.querySelector('#starter')!.classList.add('hide');
    });

    // 연속 크롤링 진행 패널: 페이지별 사각형 + 끝나면 보기 버튼
    this.progress = document.querySelector('#progress')!;
    this.pageSquares = document.querySelector('#pageSquares')!;
    this.viewBtn = document.querySelector('#viewBtn')!;
    this.viewBtn.addEventListener('click', () => {
      console.log(`👁️ [View] 보기 시작 - 전체 ${this.#paging.itemLength}개`);
      this.#autoCrawl = false; // 실패로 멈춘 상태에서 보기를 누르면 연속 크롤링을 끝낸다
      this.progress.classList.add('hide');
      this.#firstItemShown = true;
      this.#showItem();
    });
    // 계속: ASK_PAGE_COUNT 마다 멈춘 연속 크롤링을 다음 페이지부터 이어 간다
    this.continueBtn = document.querySelector('#continueBtn')!;
    this.continueBtn.addEventListener('click', () => {
      this.#paging.srcPageNo = this.#loadedPageNo + 1;
      console.log(`⏩ [Auto] 계속 - ${this.#paging.srcPageNo}페이지부터`);
      this.#callCrawling();
    });

    console.log(`🎛️ [Init] 이벤트 리스너 등록 중...`);
    this.article = document.querySelector('body > main > article')!;
    // Use passive event listeners for performance
    this.article.addEventListener('wheel', this.#handleWheel.bind(this), { passive: true });
    window.addEventListener('keyup', this.#handleKeyUp.bind(this));

    this.noticeRetryBtn = document.querySelector('#noticeRetryBtn')!;
    this.noticeRetryBtn.addEventListener('click', () => {
      console.log(`🔄 [Retry] 수동 재시도 버튼 클릭`);
      this.#retryCount = 0;
      this.#clearCrawlTimer();
      this.#notice('', true); // 알림/버튼 숨김
      this.#callCrawling();
    });

    // 이전/다음 내비게이션 버튼(휠·화살표 외 명시적 조작 수단)
    document.querySelector('#prevBtn')!.addEventListener('click', () => this.#prev());
    document.querySelector('#nextBtn')!.addEventListener('click', () => this.#next());

    // 현재 페이지 다시 요청: 보고 있는 카드의 소스 페이지를 재크롤링해 교체
    document.querySelector('#reloadBtn')!.addEventListener('click', () => this.#reloadCurrentPage());

    // 처음으로: 목록을 초기화하고 시작 화면으로 되돌림
    document.querySelector('#restartBtn')!.addEventListener('click', () => {
      void showConfirm('처음 화면으로 돌아갈까요? 현재 목록은 초기화됩니다.').then((ok) => {
        if (ok) location.reload();
      });
    });

    this.itemRepository = document.querySelector('#itemRepository')!;

    // Delegate event listeners for better performance
    this.article.addEventListener('click', this.#handleRepositoryClick.bind(this));

    console.log(`✅ [Init] 페이지 초기화 완료`);

    // q 파라미터가 있으면 자동으로 검색 크롤링 시작
    if (searchQuery) {
      console.log(`🚀 [Auto] 자동 검색 크롤링 시작`);
      this.#startSearchCrawling(searchQuery);
    }
  }

  /**
   * 휠 내비게이션. 관성/트랙패드 스크롤은 한 제스처에 수십 개의 wheel 이벤트를 발생시키므로,
   * 한 번 이동한 뒤 휠이 멈출 때까지(150ms 유휴) 잠가 한 제스처당 한 칸만 이동한다.
   */
  #handleWheel(e: WheelEvent) {
    // 휠이 계속 들어오는 동안 잠금 유지, 멈추면 해제
    if (this.#wheelIdleTimer) clearTimeout(this.#wheelIdleTimer);
    this.#wheelIdleTimer = setTimeout(() => {
      this.#wheelLocked = false;
    }, 150);

    if (this.#wheelLocked) return;
    this.#wheelLocked = true;

    if (e.deltaY > 0) this.#next();
    else this.#prev();
  }

  // Handle keyboard events
  #handleKeyUp(e: KeyboardEvent) {
    switch (e.code) {
      case 'ArrowRight':
      case 'ArrowDown':
        this.#next();
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        this.#prev();
        break;
    }
  }

  // Event delegation for all item repository clicks
  #handleRepositoryClick(e: Event) {
    const target = e.target as HTMLElement;

    // Handle different click targets
    if (target.matches('.cover img')) {
      // 커버 이미지를 새 탭에서 원본 크기로 확대
      const src = (target as HTMLImageElement).src;
      if (src) window.open(src, '_blank', 'noopener');
    } else if (target.closest('.opus label, .title label')) {
      this.#copyToClipboard(target);
    } else if (target.closest('.download-list label')) {
      const label = target.closest('.download-list label') as HTMLElement;
      this.#download(label, CONFIG.DOMAIN + label.dataset.href);
    } else if (target.closest('.actress-list label .eng')) {
      // 영어 이름: 배우 검색 팝업
      popupActress(target.textContent!);
    } else if (target.closest('.actress-list label .jap')) {
      // 일어 이름: 클립보드 복사
      this.#copyToClipboard(target);
    } else if (target.closest('.video label')) {
      const div = target.closest('div[data-opus]') as HTMLElement;
      if (div?.dataset.opus) popupFlay(div.dataset.opus);
    } else if (target.closest('.posted label')) {
      const div = target.closest('div[data-opus]') as HTMLElement;
      if (div?.dataset.opus) FlaySearch.torrent.Nonojav(div.dataset.opus);
    }
  }

  #next() {
    if (!this.#firstItemShown) return; // 보기 시작 전(연속 크롤링 중)

    // 마지막으로 로드된 카드를 넘어가려 하면 인덱스를 고정하고 상태를 안내
    if (this.#paging.itemIndex >= this.#paging.itemLength - 1) {
      if (this.#isFetching) {
        this.#setLoading('다음 페이지 불러오는 중...');
      } else {
        this.#notice('마지막 카드입니다', false, false);
      }
      return;
    }

    console.group(`🔄 [Next] 다음 아이템으로 이동: ${this.#paging.itemIndex} → ${this.#paging.itemIndex + 1}`);
    ++this.#paging.itemIndex;
    this.#showItem();
    console.groupEnd();
  }

  /**
   * 진행 패널의 페이지 사각형 상태를 갱신한다(없으면 만든다).
   * @param pageNo 소스 페이지 번호
   * @param state wait(다음 차례 대기) | loading(요청 중) | done(구함) | empty(결과 없음) | fail(실패)
   * @param title 사각형 툴팁
   * @returns 해당 페이지의 사각형 요소
   */
  #setPageSquare(pageNo: number, state: 'wait' | 'loading' | 'done' | 'empty' | 'fail', title: string): HTMLElement {
    let li = this.pageSquares.querySelector<HTMLElement>(`li[data-page="${pageNo}"]`);
    if (!li) {
      li = this.pageSquares.appendChild(document.createElement('li'));
      li.dataset.page = String(pageNo);
      li.textContent = String(pageNo);
    }
    li.className = state;
    li.title = title;
    if (state === 'loading') li.scrollIntoView({ block: 'nearest' }); // 사각형이 많아 스크롤될 때 진행 중인 페이지가 보이게
    return li;
  }

  /**
   * 구한 페이지의 사각형을 done 으로 바꾸고, 그 페이지에서 이미 본(서버에 본 기록이 있는) 영상 수를 표시한다.
   * 본 영상 비율만큼 사각형 아래쪽이 채워지고, STOP_VIEWED_COUNT 이상이면 강조(stop)한다.
   * #renderItemList 이후(레코드 캐시가 채워진 뒤)에 호출한다.
   * @param pageNo 소스 페이지 번호
   * @param items 그 페이지에서 구한 아이템
   * @returns 그 페이지의 본 영상 수
   */
  #markPageDone(pageNo: number, items: CrawlingItem[]): number {
    const viewed = items.filter((item) => this.cacheManager.getRecord(item.opus.text)).length;
    const li = this.#setPageSquare(pageNo, 'done', `${pageNo}페이지: ${items.length}개, 본 영상 ${viewed}개`);
    li.style.setProperty('--viewed', `${Math.round((viewed / items.length) * 100)}%`);
    li.classList.toggle('stop', viewed >= CONFIG.STOP_VIEWED_COUNT);
    document.querySelector('#progressSummary')!.textContent = `${this.pageSquares.querySelectorAll('li.done').length}페이지 · ${this.#paging.itemLength}개`;
    return viewed;
  }

  /**
   * 연속 크롤링을 끝내고, 구한 아이템이 있으면 보기 버튼을 노출한다.
   * @param message 진행 패널에 표시할 종료 메시지
   */
  #finishAutoCrawl(message: string): void {
    console.log(`🏁 [Auto] 연속 크롤링 종료: ${message} - 전체 ${this.#paging.itemLength}개`);
    this.#autoCrawl = false;
    this.#isFetching = false;
    this.#setLoading(null);
    document.querySelector('#progressTitle')!.textContent = message;
    this.viewBtn.classList.toggle('hide', this.#paging.itemLength === 0);
  }

  /**
   * 현재 카드가 속한 소스 페이지를 다시 크롤링해 해당 페이지의 아이템을 교체한다.
   * 단, 현재 카드가 마지막으로 로드된 페이지에 속하면 이미 가진 데이터를 다시 받는 대신
   * 다음 페이지를 요청해 목록을 확장한다(새로 추가된 데이터 확인 용도).
   * 크롤링 요청이 진행 중이거나 표시된 카드가 없으면 무시한다.
   */
  #reloadCurrentPage(): void {
    if (this.#isFetching || !this.#firstItemShown) return;
    const current = this.#itemList[this.#paging.itemIndex];
    if (!current) return;

    this.#retryCount = 0;

    // 마지막 로드 페이지면 다음 페이지 요청(일반 크롤링 경로 - noMoreData도 해제됨)
    if (current.srcPageNo === this.#loadedPageNo) {
      this.#paging.srcPageNo = this.#loadedPageNo + 1;
      console.log(`🔁 [Reload] 마지막 로드 페이지(${this.#loadedPageNo}) - 다음 ${this.#paging.srcPageNo}페이지 요청`);
      this.#callCrawling();
      return;
    }

    console.log(`🔁 [Reload] ${current.srcPageNo}페이지 다시 요청`);
    this.#reloadPageNo = current.srcPageNo;
    this.#callCrawling();
  }

  /**
   * 재시도 지연 타이머를 해제한다.
   */
  #clearCrawlTimer(): void {
    if (this.#crawlTimer) {
      clearTimeout(this.#crawlTimer);
      this.#crawlTimer = null;
    }
  }

  /**
   * 크롤링 실패(에러·타임아웃) 처리.
   * MAX_RETRY까지 백오프 재시도하고, 모두 실패하면 수동 재시도 버튼을 노출한다.
   * @param reason 실패 사유(로그·알림용)
   */
  #handleCrawlFailure(reason: string): void {
    this.#clearCrawlTimer();

    if (this.#retryCount < CONFIG.MAX_RETRY) {
      const delay = CONFIG.RETRY_DELAYS[this.#retryCount] ?? 4000;
      ++this.#retryCount;
      console.warn(`⚠️ [Retry] 크롤링 실패(${reason}) - ${this.#retryCount}/${CONFIG.MAX_RETRY} 재시도 (${delay}ms 후)`);
      this.#setLoading(`응답 지연, 재시도 중 (${this.#retryCount}/${CONFIG.MAX_RETRY})...`);
      // #isFetching은 true로 유지해 재시도 중 중복 프리페치를 막는다
      this.#crawlTimer = setTimeout(() => this.#callCrawling(), delay);
    } else {
      console.error(`❌ [Crawling] 재시도 모두 실패(${reason})`);
      const failedPageNo = this.#reloadPageNo ?? this.#paging.srcPageNo;
      this.#setPageSquare(failedPageNo, 'fail', `${failedPageNo}페이지: 실패(${reason})`);
      if (this.#autoCrawl) {
        // 연속 크롤링 중 실패: 재시도 버튼으로 이어 가거나, 이미 구한 것이 있으면 보기로 넘어갈 수 있다
        document.querySelector('#progressTitle')!.textContent = `${failedPageNo}페이지에서 멈춤 — 재시도하거나 구한 데이터를 볼 수 있습니다`;
        this.viewBtn.classList.toggle('hide', this.#paging.itemLength === 0);
      }
      this.#setLoading(null); // footer 로딩 종료
      this.#notice('데이터를 구하지 못함', false, true); // 알림을 보이게 표시
      this.noticeRetryBtn.classList.remove('hide'); // 수동 재시도 버튼 노출
      this.#isFetching = false;
      this.#retryCount = 0;
      this.#reloadPageNo = null; // 다시 요청 실패 시 상태 해제(이후 프리페치가 오인하지 않도록)
    }
  }

  #prev() {
    if (!this.#firstItemShown) return; // 보기 시작 전(연속 크롤링 중)
    console.group(`⬅️ [Prev] 이전 아이템으로 이동: ${this.#paging.itemIndex} → ${this.#paging.itemIndex - 1}`);
    --this.#paging.itemIndex;

    if (this.#paging.itemIndex < 0) {
      console.log(`🚫 [Prev] 첫 번째 아이템입니다 - 인덱스를 0으로 리셋`);
      this.#paging.itemIndex = 0;
      return;
    }
    this.#showItem();
    console.groupEnd();
  }

  #showItem() {
    const data = this.#itemList[this.#paging.itemIndex];
    if (!data) {
      console.warn(`⚠️ [ShowItem] 데이터가 없습니다 - 인덱스: ${this.#paging.itemIndex}`);
      if (this.#isFetching) {
        this.#setLoading('다음 페이지 불러오는 중...');
      } else if (this.#noMoreData) {
        this.#notice('마지막 카드입니다', false, false);
      } else {
        this.#notice('데이터가 없습니다.', false, true);
      }
      return;
    }

    console.log(`📺 [ShowItem] 아이템 표시: ${data.opus.text} (${this.#paging.itemIndex + 1}/${this.#paging.itemLength})`);

    // Move previous item to repository using DocumentFragment for better performance
    const prevDiv = this.article.querySelector('div');
    if (prevDiv) {
      const prevOpus = prevDiv.getAttribute('data-opus');
      console.log(`🗂️ [Repository] 이전 아이템을 저장소로 이동: ${prevOpus}`);
      this.itemRepository.appendChild(prevDiv);
    }

    // Get the new item
    const currentDiv = this.itemRepository.querySelector(`div[data-opus="${data.opus.text}"]`);
    if (currentDiv) {
      console.log(`✅ [Display] 현재 아이템을 화면에 표시: ${data.opus.text}`);
      this.article.appendChild(currentDiv);
    } else {
      console.error(`❌ [Display] 아이템을 찾을 수 없습니다: ${data.opus.text}`);
    }

    // 본 기록을 서버에 저장(백그라운드, 기다리지 않음)
    ApiClient.put(`/crawling/records/${encodeURIComponent(data.opus.text)}`, { date: Date.now() }).catch((err) => console.error('❌ [Store] 본 기록 저장 실패:', err));

    this.#notice('', true); // 카드를 표시했으면 잔존 로딩/안내 메시지 숨김
    this.#updateFootMessage();
  }

  /**
   * 성능 최적화를 위한 데이터 프리페치
   */
  async #prefetchData(itemList: CrawlingItem[]): Promise<void> {
    const opusList = itemList.map((data: CrawlingItem) => data.opus.text);
    const japNameList = itemList.flatMap((data: CrawlingItem) =>
      data.actressList.map((actress: LinkItem) => {
        let jap = '';
        const name = actress.text;
        if (name.includes('(')) {
          const parts = name
            .substring(0, name.length - 1)
            .split('(')
            .map((s: string) => s.trim());
          jap = parts[1] ?? '';
        } else {
          jap = name;
        }
        return jap;
      })
    );

    // 배치 비디오 데이터 가져오기
    const videoPromises = opusList.map(async (opus: string) => {
      if (!this.cacheManager.getVideo(opus)) {
        try {
          const video = await FlayFetch.getVideo(opus);
          const videoInfo: VideoInfo = video
            ? {
                rank: video.rank,
                play: video.play,
                lastModified: video.lastModified,
                error: false,
              }
            : { error: true };
          this.cacheManager.setVideo(opus, videoInfo);
        } catch (err) {
          this.cacheManager.setVideo(opus, { error: true });
        }
      }
    });

    // 배치 배우 데이터 가져오기
    const actressPromises = japNameList.map(async (jap: string) => {
      if (jap && !this.cacheManager.getActress(jap).length) {
        try {
          const actressList = await FlayFetch.getActressListByLocalname(jap);
          // Actress 타입을 ActressItem 타입으로 변환
          const convertedList = (actressList ?? []).map((actress) => ({
            text: actress.name ?? '',
            href: '',
            eng: actress.name ?? '',
            jap: actress.localName ?? '',
            fav: actress.favorite ? '💛' : '',
          }));
          this.cacheManager.setActress(jap, convertedList);
        } catch (err) {
          this.cacheManager.setActress(jap, []);
        }
      }
    });

    // 본 기록 가져오기: 캐시에 없는 품번을 페이지 단위로 한 번에 조회
    const recordOpusList = opusList.filter((opus: string) => !this.cacheManager.getRecord(opus));
    const recordPromise = (async () => {
      if (recordOpusList.length === 0) return;
      await nanoMigrated; // 브라우저에 남은 본 기록 이전이 끝난 뒤 조회
      try {
        const records = (await ApiClient.post<Record<string, CrawlRecord>>('/crawling/records/lookup', { opusList: recordOpusList })) ?? {};
        recordOpusList.forEach((opus) => this.cacheManager.setRecord(opus, records[opus] ?? null));
      } catch (err) {
        recordOpusList.forEach((opus) => this.cacheManager.setRecord(opus, null));
      }
    })();

    // 모든 Promise를 병렬로 실행
    await Promise.all([Promise.all(videoPromises), Promise.all(actressPromises), recordPromise]);
  }

  /**
   * 아직 보지 않은 대기 카드의 커버(포스터) 이미지를 백그라운드에서 미리 받아둔다.
   * 메타데이터 프리페치·렌더보다 먼저 다운로드를 시작하므로, 렌더 시 생성되는
   * <img>가 같은 URL을 브라우저 캐시에서 즉시 사용한다.
   * 로드/실패 전까지 풀에 참조를 유지해 GC로 인한 요청 취소를 방지한다.
   */
  #prefetchCovers(itemList: CrawlingItem[]): void {
    for (const data of itemList) {
      if (!data.cover) continue;
      const img = new Image();
      img.onload = img.onerror = () => this.#coverPrefetchPool.delete(img);
      this.#coverPrefetchPool.add(img);
      img.src = data.cover;
    }
  }

  /**
   * 아이템 리스트 렌더링
   */
  async #renderItemList(itemList: CrawlingItem[]): Promise<void> {
    // 모든 데이터를 병렬로 프리페치한 후 렌더링
    await this.#prefetchData(itemList);

    // 배치 DOM 연산을 위한 DocumentFragment 생성
    const fragment = document.createDocumentFragment();

    let count = 0;
    for (const data of itemList) {
      // 캐시된 데이터 사용
      const video = this.cacheManager.getVideo(data.opus.text) ?? { error: true };

      // 캐시를 사용하여 배우 데이터 처리
      for (const actress of data.actressList) {
        let eng = '';
        let jap = '';

        const name = actress.text;
        if (name.includes('(')) {
          const parts = name
            .substring(0, name.length - 1)
            .split('(')
            .map((s: string) => s.trim());
          eng = parts[0] ? parts[0].split(' ').reverse().join(' ') : '';
          jap = parts[1] ?? '';
        } else {
          jap = name;
        }

        // 캐시된 배우 데이터 사용
        const actressList = this.cacheManager.getActress(jap);
        const latestActress = actressList[actressList.length - 1];

        actress['eng'] = latestActress?.eng ?? eng ?? ' ';
        actress['jap'] = jap;
        actress['fav'] = latestActress?.fav ?? '';
      }

      const div = document.createElement('div');
      div.dataset.opus = data.opus.text;
      div.dataset.itemIndex = String(this.#paging.itemIndex + count++);
      div.classList.toggle('has-video', !video.error);

      // 템플릿을 사용한 HTML 생성
      div.innerHTML = this.#generateItemHTML(data, video);

      // 캐시된 레코드 데이터 사용
      const record = this.cacheManager.getRecord(data.opus.text);
      if (record) {
        const viewDate = DateUtils.format(record.date, 'yyyy-MM-dd HH:mm');
        div.querySelector('.posted')!.appendChild(document.createElement('label')).innerHTML = `${viewDate}<sub> view</sub>`;

        if (data.posted.text < viewDate) {
          div.classList.add('record-viewed');
        } else {
          div.classList.add('record-updated');
        }
      }

      fragment.appendChild(div);
    }

    // 모든 아이템을 한 번에 추가
    this.itemRepository.appendChild(fragment);
  }

  /**
   * HTML 템플릿 생성 메서드
   * @param data - 크롤링된 아이템 데이터
   * @param video - 비디오 정보 (null이면 비디오 없음)
   * @returns 생성된 HTML 문자열
   */
  #generateItemHTML(data: CrawlingItem, video: VideoInfo): string {
    return `
      <div class="cover">
        <img src="${data.cover}">
      </div>
      <div class="opus" title="opus">
        <label data-href="${data.opus.href}">${data.opus.text}</label>
      </div>
      <div class="video" title="video info">
        ${
          !video || video.error
            ? ''
            : ` <label>${video.rank}<sub>rank</sub></label>
                <label>${video.play}<sub>play</sub></label>
                <label>${DateUtils.format(video.lastModified ?? '', 'yyyy-MM-dd')}<sub>modi.</sub></label>`
        }
      </div>
      <div class="release" title="release">
        <label>${data.release}</label>
      </div>
      <div class="title" title="title">
        <label>${data.title}</label>
      </div>
      <div class="tags" title="tags">
        ${data.tagList.map((tag: LinkItem) => `<label data-href="${tag.href}">${tag.text}</label>`).join('')}
      </div>
      <div class="actress-list" title="actress">
        ${data.actressList.map((actress: ActressItem) => `<label data-href="${actress.href}" title="${actress.text}">${actress.fav}<span class="eng" title="english name. click to search">${actress.eng}</span> <span class="jap" title="japanese name. click to copy">${actress.jap}</span></label>`).join('')}
      </div>
      <div class="download-list" title="download. click to copy">
        ${data.downloadList.map((download: DownloadItem) => `<label data-href="${download.href}">${download.type} ${download.text}</label>`).join('')}
      </div>
      <div class="posted" title="posted">
        <label data-href="${data.posted.href}">${data.posted.text} <sub>posted</sub></label>
      </div>
    `;
  }

  /**
   * 클립보드 복사 기능
   */
  #copyToClipboard(target: HTMLElement | null, text = ''): void {
    const textToCopy = text || this.domManager.getText(target);
    void this.domManager.copyToClipboard(textToCopy, target ?? undefined);
  }

  /**
   * 파일 다운로드 기능
   */
  #download(target: HTMLElement | null, text = ''): void {
    const url = text || this.domManager.getText(target);
    if (!url) return;

    const formData = new FormData();
    formData.append('url', url);
    void ApiClient.getResponse('/download', { method: 'post', body: formData })
      .then(async (res) => {
        // 헤더에서 파일명을 가져옴
        const filename = res.headers.get('Content-Disposition')!.split('filename=')[1]!.replace(/"/g, '');
        return res.blob().then((blob) => ({ blob, filename }));
      })
      .then(({ blob, filename }) => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        window.URL.revokeObjectURL(url); // 메모리 해제
      })
      .catch((error: Error) => {
        // 403/503 은 원본 사이트의 Cloudflare 봇 챌린지 — 서버(자동화 크롬 포함)로는 통과할 수 없다.
        // 사용자의 브라우저에서 팝업 창으로 연다(iframe 은 챌린지 페이지의 X-Frame-Options: SAMEORIGIN 으로 불가).
        // 직접 연 다운로드 URL 은 챌린지 통과 후 작품 상세 페이지로 되돌아가므로(참조 페이지 없는 접근 거부),
        // 거기서 다운로드 버튼을 한 번 눌러야 파일이 받아진다. 창 이름을 고정해 여러 번 다운로드해도 같은 창을 재사용한다.
        if (/API 요청 실패: (403|503)/.test(error.message)) {
          console.warn(`[Download] 원본 사이트 차단(Cloudflare) → 팝업 창에서 직접 다운로드: ${url}`);
          // 닫힘 감지를 위해 참조가 필요하므로 noopener 대신 열자마자 opener 를 끊는다(새 창은 아직 about:blank 라 동일 출처).
          // 재사용된 창은 이미 교차 출처라 대입이 SecurityError 를 던지지만, 처음 열 때 끊었으므로 무시한다.
          const popup = window.open(url, 'nanojav-download', 'popup,width=900,height=700');
          if (!popup) {
            this.#notice('팝업이 차단되었습니다 — 이 사이트의 팝업을 허용해 주세요.', false, true);
            return;
          }
          try {
            popup.opener = null;
          } catch {
            /* 재사용된 교차 출처 창 */
          }
          popup.focus();
          this.#notice('원본 사이트가 서버 요청을 차단해 팝업 창을 열었습니다 — 팝업의 다운로드 버튼을 누른 뒤 창을 닫아 주세요.');
          // 팝업을 닫으면 안내 메시지를 숨긴다
          const timer = window.setInterval(() => {
            if (!popup.closed) return;
            window.clearInterval(timer);
            this.#notice('', true);
          }, 1000);
          return;
        }
        console.error('파일 다운로드 실패:', error);
      });
  }

  /**
   * 파싱 완료 후 DOM 업데이트 및 상태 관리
   */
  async parseOfNanojav(data: { message?: string; error?: unknown }): Promise<void> {
    // 진행 중인 요청이 없으면(중복 결과/다른 탭 브로드캐스트) 무시
    if (!this.#isFetching) {
      console.debug(`🚫 [Parse] 진행 중인 요청 없음 - 결과 무시`);
      return;
    }

    console.log(`📥 [Parse] 크롤링 데이터 수신 시작`);

    // 크롤링 완료 시간 측정 및 소요시간 계산
    const crawlingEndTime = performance.now();
    const crawlingDuration = this.#crawlingStartTime > 0 ? crawlingEndTime - this.#crawlingStartTime : 0;

    if (crawlingDuration > 0) {
      console.log(`⏱️ [Performance] 크롤링 소요시간: ${crawlingDuration.toFixed(2)}ms (${(crawlingDuration / 1000).toFixed(2)}초)`);
    }

    // 결과 도착: 대기 중인 재시도 타이머가 있으면 해제
    this.#clearCrawlTimer();

    // 실패(백엔드 curl 에러/타임아웃 또는 빈 응답) → 자동 재시도
    const errorReason = typeof data.error === 'string' ? data.error : '';
    if (errorReason || !data.message) {
      this.#handleCrawlFailure(errorReason || '응답 없음');
      return;
    }

    // 결과 도착(성공/빈 결과 공통): footer 로딩 종료
    this.#setLoading(null);

    console.log(`🔍 [Parse] HTML 파싱 시작 - 데이터 크기: ${data.message.length}자`);
    const doc = domParser.parseFromString(data.message, 'text/html');

    const postList = Array.from(doc.querySelectorAll('#content > div > div > div:nth-child(2) > div > div'));
    console.log(`📊 [Parse] 파싱된 아이템 수: ${postList.length}개`);

    // 유효한 HTML이지만 결과 0건 → 마지막 페이지/검색 결과 없음(전송 오류가 아니므로 재시도하지 않음)
    if (postList.length === 0) {
      // 다시 요청 결과가 비어 있으면 기존 아이템을 유지하고 종료
      if (this.#reloadPageNo !== null) {
        console.log(`🔚 [Reload] 다시 요청한 ${this.#reloadPageNo}페이지에 결과 없음 - 기존 아이템 유지`);
        this.#reloadPageNo = null;
        this.#retryCount = 0;
        this.#isFetching = false;
        this.#notice('다시 요청한 페이지에 결과가 없습니다', false, true);
        return;
      }
      console.log(`🔚 [Parse] 추가 데이터 없음`);
      this.#setPageSquare(this.#paging.srcPageNo, 'empty', `${this.#paging.srcPageNo}페이지: 결과 없음`);
      this.#noMoreData = true;
      this.#retryCount = 0;
      this.#isFetching = false;
      if (this.#autoCrawl && this.#paging.itemLength > 0) {
        this.#finishAutoCrawl('마지막 페이지까지 구했습니다');
      } else if (this.#firstItemShown) {
        this.#notice('마지막 페이지입니다', true);
      } else {
        this.#notice('결과가 없습니다', false, true);
        this.noticeRetryBtn.classList.remove('hide'); // 수동 재시도 버튼 노출
      }
      return;
    }

    console.log(`✅ [Parse] 아이템 파싱 성공 - ${postList.length}개 아이템 발견`);
    this.#retryCount = 0;
    const srcPageNo = this.#reloadPageNo ?? this.#paging.srcPageNo; // 이 결과가 속한 소스 페이지
    if (this.#reloadPageNo === null) {
      this.#loadedPageNo = this.#paging.srcPageNo; // 이 페이지의 데이터 수신 완료
    }
    this.#notice(postList.length + '개 아이템 구함');

    const itemList = postList.map((div) => {
      const elementOfImg = div.querySelector('img.cover') as HTMLImageElement;
      const elementOfOpus = div.querySelector('.card-content h3.title a') as HTMLAnchorElement;
      const elementOfPost = div.querySelector('.card-content p.subtitle a') as HTMLAnchorElement;
      const nodeListOfTags = div.querySelectorAll('.tags a');
      const existsTag = div.querySelector('.tag') !== null;
      const elementOfSubtitle = div.querySelector(`.card-content > p:nth-child(${existsTag ? 4 : 3})`) as HTMLAnchorElement;
      const elementOfRelease = div.querySelector(`.card-content > p:nth-child(${existsTag ? 5 : 4})`) as HTMLParagraphElement;
      const nodeListOfActress = div.querySelectorAll('.card-content > div.mb-2.buttons.are-small > a');
      const nodeListOfDownload = div.querySelectorAll('.card-content > div.is-uppercase.has-text-weight-bold.buttons > a');

      return {
        opus: { text: this.domManager.getText(elementOfOpus), href: this.domManager.getHref(elementOfOpus) },
        cover: elementOfImg?.src ?? '',
        release: DateUtils.format(this.domManager.getText(elementOfRelease)?.replace('Release date:', '') ?? '', 'yyyy.MM.dd'),
        posted: { text: DateUtils.format(this.domManager.getText(elementOfPost), 'yyyy-MM-dd'), href: this.domManager.getHref(elementOfPost) },
        title: this.domManager.getText(elementOfSubtitle),
        actressList: Array.from(nodeListOfActress).map((element) => {
          const a = element as HTMLAnchorElement;
          return { text: this.domManager.getText(a), href: this.domManager.getHref(a) };
        }),
        downloadList: Array.from(nodeListOfDownload).map((element) => {
          const a = element as HTMLAnchorElement;
          return {
            text: this.domManager.getText(a),
            href: this.domManager.getHref(a),
            type: Array.from(a.querySelectorAll('.tooltip'))
              ?.map((tip) => (tip as HTMLElement).dataset.tooltip)
              .join(','),
          };
        }),
        tagList: Array.from(nodeListOfTags).map((a: Element) => ({
          text: this.domManager.getText(a as HTMLElement),
          href: this.domManager.getHref(a as HTMLElement),
        })),
        srcPageNo,
      };
    });

    // 아직 보지 않은 대기 카드의 커버(포스터) 이미지를 즉시 백그라운드 다운로드 시작
    this.#prefetchCovers(itemList);

    // 다시 요청 결과: 해당 페이지의 기존 아이템을 새 결과로 교체하고 종료
    if (this.#reloadPageNo !== null) {
      console.log(`🔁 [Reload] ${srcPageNo}페이지 아이템 ${itemList.length}개로 교체`);
      await this.#replacePageItems(srcPageNo, itemList);
      this.#markPageDone(srcPageNo, itemList);
      this.#reloadPageNo = null;
      this.#isFetching = false;
      return;
    }

    console.log(`📝 [Data] 아이템 리스트에 추가: ${itemList.length}개`);
    this.#itemList.push(...itemList);
    this.#paging.itemLength += postList.length;

    console.log(`📊 [Status] 현재 상태 - 전체 아이템: ${this.#paging.itemLength}개, 현재 인덱스: ${this.#paging.itemIndex}`);

    console.log(`🎨 [Render] DOM 렌더링 시작`);
    await this.#renderItemList(itemList);

    console.log(`✅ [Complete] 크롤링 및 렌더링 완료`);
    const viewed = this.#markPageDone(srcPageNo, itemList);
    this.#notice('', true); // Hide notice
    this.#updateFootMessage();

    // 연속 크롤링: 멈춤 조건 전이면 시간차를 두고 다음 페이지를 이어서 구한다
    if (this.#autoCrawl) {
      // 멈춤 조건: 이 페이지에 본 영상이 STOP_VIEWED_COUNT 이상 = 여기부터는 이미 본 구간.
      // 검색 모드는 결과 전체가 목적이라 적용하지 않는다(결과 없는 페이지에서 끝남).
      if (!this.#isSearchMode && viewed >= CONFIG.STOP_VIEWED_COUNT) {
        this.#finishAutoCrawl(`크롤링 완료 — ${srcPageNo}페이지에서 본 영상 ${viewed}개`);
        return;
      }
      // 멈춤 조건을 만나지 못한 채 ASK_PAGE_COUNT 페이지를 구할 때마다 일단 멈추고 계속 여부를 묻는다
      const crawledPages = this.#loadedPageNo - this.#startPageNo + 1;
      if (crawledPages % CONFIG.ASK_PAGE_COUNT === 0) {
        console.log(`⏸️ [Auto] ${crawledPages}페이지 도달 - 계속 여부 확인`);
        this.#isFetching = false;
        document.querySelector('#progressTitle')!.textContent = `${crawledPages}페이지를 구했습니다. 계속할까요?`;
        this.continueBtn.classList.remove('hide');
        this.viewBtn.classList.remove('hide');
        return;
      }
      // 대기 중에도 #isFetching 을 유지해 중복 요청을 막는다
      const nextPageNo = this.#paging.srcPageNo + 1;
      this.#setPageSquare(nextPageNo, 'wait', `${nextPageNo}페이지: 대기 중`);
      this.#crawlTimer = setTimeout(() => {
        this.#paging.srcPageNo = nextPageNo;
        this.#callCrawling();
      }, CONFIG.PAGE_INTERVAL);
      return;
    }

    // 소비 완료: 다음 요청이 가능하도록 플래그 해제
    this.#isFetching = false;
  }

  /**
   * 다시 요청한 페이지의 기존 아이템과 카드 DOM을 새 크롤링 결과로 교체하고 현재 카드를 갱신한다.
   * @param pageNo 교체 대상 소스 페이지 번호
   * @param newItems 새로 크롤링된 아이템 목록
   */
  async #replacePageItems(pageNo: number, newItems: CrawlingItem[]): Promise<void> {
    // 교체 범위 산정: 같은 소스 페이지에서 가져온 아이템은 연속 구간에 존재
    const startIdx = this.#itemList.findIndex((item) => item.srcPageNo === pageNo);
    const oldItems = this.#itemList.filter((item) => item.srcPageNo === pageNo);

    // 기존 카드 DOM 제거(화면에 표시 중인 카드 포함)
    for (const item of oldItems) {
      document.querySelector(`div[data-opus="${item.opus.text}"]`)?.remove();
    }

    this.#itemList.splice(startIdx, oldItems.length, ...newItems);
    this.#paging.itemLength += newItems.length - oldItems.length;
    this.#paging.itemIndex = Math.min(this.#paging.itemIndex, this.#paging.itemLength - 1);

    await this.#renderItemList(newItems);
    this.#showItem(); // 현재 인덱스의 카드를 다시 표시
  }

  /**
   * 검색어로 크롤링 시작
   * @param query 검색어
   */
  #startSearchCrawling(query: string) {
    this.#startPageNo = 1;
    this.#paging.srcPageNo = 1;
    this.#isSearchMode = true;
    this.#searchQuery = query;
    this.#firstItemShown = false;
    this.#retryCount = 0;
    this.#autoCrawl = true;
    this.progress.classList.remove('hide');
    this.#callCrawling();
    document.querySelector('#starter')!.classList.add('hide');

    // 검색 모드임을 표시
    this.#setLoading(`"${query}" 검색 중...`);
  }

  #callCrawling() {
    // 다시 요청 중이면 해당 페이지를, 아니면 진행 중인 소스 페이지를 대상으로 한다
    const pageNo = this.#reloadPageNo ?? this.#paging.srcPageNo;
    console.group(`🚀 [Crawling] 크롤링 시작 - 모드: ${this.#isSearchMode ? '검색' : '일반'}, 페이지: ${pageNo}`);
    this.#clearCrawlTimer();
    this.#isFetching = true;
    this.#setPageSquare(pageNo, 'loading', `${pageNo}페이지: 요청 중`);
    if (this.#autoCrawl) {
      document.querySelector('#progressTitle')!.textContent = `${this.#startPageNo}페이지부터 연속 크롤링 중...`;
      this.viewBtn.classList.add('hide'); // 실패 후 재시도·계속으로 이어 갈 때 다시 숨김
      this.continueBtn.classList.add('hide');
    }
    if (this.#reloadPageNo === null) this.#noMoreData = false; // 다시 요청은 목록 확장이 아니므로 마지막 페이지 상태 유지
    this.#crawlingStartTime = performance.now();

    let url: string;
    if (this.#isSearchMode && this.#searchQuery) {
      // 검색 모드인 경우 - 페이지 번호 포함
      if (pageNo === 1) {
        url = SEARCH_URL + encodeURIComponent(this.#searchQuery);
        console.log(`🔍 [Search] 첫 검색 페이지: "${this.#searchQuery}"`);
      } else {
        url = SEARCH_URL + encodeURIComponent(this.#searchQuery) + `&page=${pageNo}`;
        console.log(`🔍 [Search] 추가 검색 페이지: "${this.#searchQuery}" - ${pageNo}페이지`);
      }
    } else {
      // 일반 페이지 크롤링
      url = LIST_URL + pageNo;
      console.log(`📄 [Page] 일반 페이지 크롤링: ${pageNo}페이지`);
    }

    console.log(`🌐 [URL] 크롤링 대상: ${url}`);

    /*
      /crawling/curl은 async로 동작함.
      크롤링 결과는 SSE를 통해 받아서 emitCurl로 전달됨.
     */
    void ApiClient.get(`/crawling/curl?url=${encodeURIComponent(url)}`).catch((err) => {
      // 요청(204) 자체 실패 → 자동 재시도
      console.error(`❌ [Crawling] 요청 실패:`, err);
      this.#handleCrawlFailure(err?.message ?? '요청 실패');
    });

    if (this.#reloadPageNo !== null) {
      this.#setLoading(pageNo + '페이지 다시 요청 중...');
    } else if (this.#isSearchMode && this.#searchQuery) {
      if (pageNo === 1) {
        this.#setLoading(`"${this.#searchQuery}" 검색 중...`);
      } else {
        this.#setLoading(`"${this.#searchQuery}" 검색 중... (${pageNo}페이지)`);
      }
    } else {
      this.#setLoading(pageNo + '페이지 크롤링 중...');
    }

    (document.querySelector('#srcPageURL') as HTMLAnchorElement).href = url;

    console.groupEnd();
  }

  #notice(message: string, hide = false, isError = false) {
    const noticeEl = document.querySelector('#notice')!;
    noticeEl.querySelector('#noticeMessage')!.innerHTML = message;
    noticeEl.classList.toggle('hide', hide);
    noticeEl.classList.toggle('error', isError);
    this.noticeRetryBtn.classList.add('hide'); // 재시도 버튼은 기본 숨김(실패 시에만 노출)
  }

  /**
   * 크롤링/검색 진행 상태를 footer에 스피너와 함께 표시한다.
   * @param message 표시할 메시지. null이면 숨긴다.
   */
  #setLoading(message: string | null): void {
    const el = document.querySelector('#footerLoading')!;
    if (message) {
      el.querySelector('#footerLoadingMsg')!.innerHTML = message;
      el.classList.remove('hide');
    } else {
      el.classList.add('hide');
    }
  }

  #updateFootMessage() {
    const currentPageNo = Math.ceil((this.#paging.itemIndex + 1) / 15) + this.#startPageNo - 1;
    const currentItemNo = this.#paging.itemIndex + 1;
    const totalItemNo = this.#paging.itemLength;

    console.log(`📊 [Footer] 상태 업데이트 - 현재: ${currentItemNo}/${totalItemNo} (페이지: ${currentPageNo}/${this.#loadedPageNo})`);

    document.querySelector('#currentPageNo')!.innerHTML = String(currentPageNo);
    document.querySelector('#loadedPageNo')!.innerHTML = String(this.#loadedPageNo);
    document.querySelector('#currentItemNo')!.innerHTML = String(currentItemNo);
    document.querySelector('#totalItemNo')!.innerHTML = String(totalItemNo);
  }
}

const page = new Page();

window.emitCurl = async (data) => {
  console.group(`📡 [SSE] 서버에서 크롤링 데이터 수신`);
  await page.parseOfNanojav(data);
  console.groupEnd();
};
