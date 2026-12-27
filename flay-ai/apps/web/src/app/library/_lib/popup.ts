/** 작품·배우 창과 바깥 사이트 검색 창 열기 */
import { libraryUrl } from "./client";

const enc = encodeURIComponent;

/**
 * 화면 가운데에 새 창을 연다.
 * @param url 열 주소
 * @param name 창 이름 — 같은 이름의 창이 있으면 그 창을 쓴다
 * @param width 너비(px)
 * @param height 높이(px)
 */
export function openWindow(url: string, name: string, width: number, height: number) {
  const { availHeight, availWidth } = window.screen;
  const { availTop = 0, availLeft = 0 } = window.screen as {
    availTop?: number;
    availLeft?: number;
  };
  const top = availTop + (availHeight - height) / 2;
  const left = availLeft + (availWidth - width) / 2;
  return window.open(url, name, `width=${width},height=${height},top=${top},left=${left}`);
}

const page = (name: string, query: string) => `/library/popup/${name}?${query}`;
const range = (start: string, end: string) => `&s=${enc(start)}&e=${enc(end)}`;

export const popupFlay = (opus: string) =>
  openWindow(page("flay", `opus=${enc(opus)}`), `flay.${opus}`, 900, 1400);

export const popupFlayCard = (opus: string) =>
  openWindow(page("flay-card", `opus=${enc(opus)}`), `flay.card.${opus}`, 800, 536);

export const popupCover = (opus: string) =>
  openWindow(page("cover", `opus=${enc(opus)}`), `cover.${opus}`, 800, 538);

export const popupStudio = (name: string, start = "", end = "") =>
  openWindow(page("studio", `name=${enc(name)}${range(start, end)}`), `studio.${name}`, 1080, 1200);

export const popupActress = (name: string, start = "", end = "") =>
  openWindow(
    page("actress", `name=${enc(name)}${range(start, end)}`),
    `actress.${name}`,
    1080,
    1200
  );

export const popupTag = (id: number) =>
  openWindow(page("tag", `id=${id}`), `tag.${id}`, 1080, 1200);

export const popupImage = (idx: number, width = 800, height = 800) =>
  openWindow(`/library/popup/image#${idx}`, `image.${idx}`, width, height);

/** 원본 데이터(JSON) 창 */
export const popupFlayJson = (opus: string) =>
  openWindow(libraryUrl(`/flays/${enc(opus)}`), `flay.json.${opus}`, 800, 1200);
export const popupVideoJson = (opus: string) =>
  openWindow(libraryUrl(`/info/videos/${enc(opus)}`), `video.json.${opus}`, 400, 600);
export const popupActressJson = (name: string) =>
  openWindow(libraryUrl(`/info/actresses/${enc(name)}`), `actress.json.${name}`, 640, 800);

/** 바깥 사이트에서 찾기 */
export const search = {
  google: (q: string) =>
    openWindow(`https://www.google.co.kr/search?q=${enc(q)}`, "googleSearch", 800, 1000),
  avdbs: (q: string) =>
    openWindow(
      `https://www.avdbs.com/menu/search.php?kwd=${enc(q)}&seq=${Date.now()}`,
      "avdbsSearch",
      800,
      1000
    ),
  arzon: (q: string) =>
    openWindow(
      `https://www.arzon.jp/itemlist.html?t=&m=all&s=&q=${enc(q)}`,
      "arzonSearch",
      1500,
      1000
    ),
  dondeth: (q: string) =>
    openWindow(
      `http://www.dondetch.com/dvd/database2.cgi?index=${enc(q)}`,
      "dondethSearch",
      1500,
      1000
    ),
  minnano: (q: string) =>
    openWindow(
      `https://www.minnano-av.com/search_result.php?search_scope=actress&search=+Go+&search_word=${enc(q)}`,
      "MINNANO",
      1200,
      950
    ),
  nextjav: (q: string) =>
    openWindow(`https://nextjav.com/torrent/detail/${enc(q)}`, "nextjavSearch", 800, 1000),
  googleTorrent: (q: string) =>
    openWindow(
      `https://www.google.co.kr/search?q=${enc(q)}+FHD+torrent`,
      "torrentSearch",
      900,
      950
    ),
  /** 검색어가 없으면 첫 화면 */
  nonojav: (q?: string) =>
    openWindow(
      q
        ? `https://www.nanojav.com/jav/search/?q=${enc(q)}`
        : "https://www.nanojav.com/jav/?order=new&page=1",
      "nonojavSearch",
      1000,
      1600
    ),
  /** 검색어가 없으면 첫 화면 */
  ijav: (q?: string) =>
    openWindow(
      `https://ijavtorrent.com/${q ? `?searchTerm=${enc(q)}` : ""}`,
      "ijavSearch",
      1000,
      1600
    ),
  subtitlecat: (q: string, width = 900, height = 950) =>
    openWindow(
      `https://www.subtitlecat.com/index.php?search=${enc(q)}`,
      "Subtitlecat",
      width,
      height
    ),
  papago: (text: string) =>
    openWindow(
      `https://papago.naver.com/?sk=auto&tk=ko&st=${enc(text)}`,
      "translateByPapago",
      1000,
      500
    ),
  deepl: (text: string) =>
    openWindow(
      `https://www.deepl.com/translator#ja/ko/${enc(text)}`,
      "translateByDeepL",
      1000,
      500
    ),
  /** 토렌트 파일 주소를 클립보드에 담고 연다 */
  torrentFile(opus: string) {
    const url = `https://nextjav.com/save/${enc(opus)}/nextjav-torrent-${enc(opus)}.torrent`;
    void navigator.clipboard.writeText(url);
    return openWindow(url, "nextjavDownload", 800, 100);
  },
};
