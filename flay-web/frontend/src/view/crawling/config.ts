/**
 * 크롤링 페이지 설정 상수
 */
export const CONFIG = {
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
