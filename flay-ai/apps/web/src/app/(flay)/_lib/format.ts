/** 날짜·크기 표시와 작은 계산 함수 */

const pad = (n: number, length = 2) => String(n).padStart(length, "0");

/**
 * 시각을 형식에 맞춰 적는다.
 * @param time epoch ms·날짜 문자열·Date. 음수거나 비면 모든 자리를 0 으로 적는다
 * @param pattern `yyyy` `yy` `MM` `dd` `HH` `mm` `ss` 를 섞은 형식
 */
export function formatDate(time: number | string | Date, pattern = "yyyy-MM-dd HH:mm:ss"): string {
  const none = time === "" || (typeof time === "number" && time < 0);
  const d = none ? null : new Date(time);
  const parts: Record<string, string> = {
    yyyy: pad(d?.getFullYear() ?? 0, 4),
    yy: pad((d?.getFullYear() ?? 0) % 100),
    MM: pad(d ? d.getMonth() + 1 : 0),
    dd: pad(d?.getDate() ?? 0),
    HH: pad(d?.getHours() ?? 0),
    mm: pad(d?.getMinutes() ?? 0),
    ss: pad(d?.getSeconds() ?? 0),
  };
  return pattern.replace(/yyyy|yy|MM|dd|HH|mm|ss/g, (key) => parts[key]);
}

/** 요일 한 글자(월·화…) */
export const dayOfWeek = (time: number | string | Date): string =>
  new Intl.DateTimeFormat("ko-KR", { weekday: "short" }).format(new Date(time));

const SIZE_UNITS: [string, number, number][] = [
  ["TB", 1024 ** 4, 2],
  ["GB", 1024 ** 3, 1],
  ["MB", 1024 ** 2, 0],
  ["KB", 1024, 0],
];

/** 파일 크기를 알맞은 단위로 나눈다. 예: `["1.2", "GB"]` */
export function prettySize(bytes: number): [string, string] {
  const unit = SIZE_UNITS.find(([, size]) => bytes >= size);
  return unit ? [(bytes / unit[1]).toFixed(unit[2]), unit[0]] : [bytes.toFixed(0), "B"];
}

/** `min` 이상 `max` 미만의 정수 */
export const randomInt = (min: number, max: number): number =>
  Math.floor(Math.random() * (max - min)) + min;

/** 비었거나 공백뿐인지 */
export const isBlank = (text: string | null | undefined): boolean => !text || text.trim() === "";

/**
 * cm 로 적힌 몸 치수(`90D-60-90`)를 인치로 바꾼다.
 * @returns `35D-24-35` 형식. 치수가 없으면 빈 문자열
 */
export function toInchBody(body: string): string {
  if (isBlank(body)) return "";
  const [bust = "", waist = "", hip = ""] = body.split("-");
  const inch = (cm: string) => Math.round(parseInt(cm.replace(/\D/g, "") || "0") / 2.54);
  return `${inch(bust)}${bust.replace(/\d/g, "").trim()}-${inch(waist)}-${inch(hip)}`;
}

/** 초를 `HH:mm:ss` 로 적는다 */
export const toTime = (seconds: number): string =>
  new Date(seconds * 1000).toISOString().slice(11, 19);
