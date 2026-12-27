/** 라이브러리 조회 함수 모음. 작품은 빠진 항목을 빈 값으로 채워 돌려준다. */
import { getJson, imageUrl, LibraryError, request, sendJson } from "./client";
import {
  BLANK_FLAY,
  type Actress,
  type Flay,
  type FlayHistory,
  type FullyFlay,
  type ImageInfo,
  type SearchCondition,
  type Studio,
  type Tag,
  type TagGroup,
  type Video,
} from "./types";

const enc = encodeURIComponent;

/** 빠졌거나 null 인 항목을 빈 값으로 채운다 */
function withBlank<T extends object>(blank: T, value: T): T {
  const known = Object.entries(value).filter(([, v]) => v !== null);
  return { ...blank, ...Object.fromEntries(known) };
}
const fill = (flay: Flay): Flay => ({
  ...withBlank(BLANK_FLAY, flay),
  video: withBlank(BLANK_FLAY.video, flay.video),
  files: withBlank(BLANK_FLAY.files, flay.files),
});

async function flays(path: string): Promise<Flay[]> {
  return ((await getJson<Flay[]>(path)) ?? []).map(fill);
}

/* ── 작품 ── */

/** 작품과 출연 배우 정보. 없으면 null */
export async function getFullyFlay(opus: string, signal?: AbortSignal): Promise<FullyFlay | null> {
  const found = await getJson<FullyFlay>(`/flays/${enc(opus)}?expand=actress`, signal);
  return found && { ...found, flay: fill(found.flay) };
}

/** 모든 작품과 출연 배우 정보 */
export async function getFullyFlayList(): Promise<FullyFlay[]> {
  const list = (await getJson<FullyFlay[]>("/flays?expand=actress")) ?? [];
  return list.map((item) => ({ ...item, flay: fill(item.flay) }));
}

/** 작품 하나. 없으면 null */
export async function getFlay(opus: string): Promise<Flay | null> {
  const flay = await getJson<Flay>(`/flays/${enc(opus)}`);
  return flay && fill(flay);
}

/** 모든 작품 */
export const getFlayAll = (): Promise<Flay[]> => flays("/flays");

/** 품번 목록에 해당하는 작품들 */
export async function getFlayList(opusList: string[]): Promise<Flay[]> {
  // 서버는 빈 목록을 받으면 모든 작품을 돌려준다
  if (opusList.length === 0) return [];
  return ((await sendJson<Flay[]>("POST", "/flays", opusList)) ?? []).map(fill);
}

/** 조건에 맞는 품번 목록 */
export async function getOpusList(condition: Partial<SearchCondition>): Promise<string[]> {
  return (await sendJson<string[]>("POST", "/flays/search?groupBy=opus", condition)) ?? [];
}

/** 조건에 맞는 제작사 이름 목록 */
export async function getStudioNames(): Promise<string[]> {
  const condition = { sort: "STUDIO" };
  return (await sendJson<string[]>("POST", "/flays/search?groupBy=studio", condition)) ?? [];
}

/** 점수 순으로 정렬한 작품들 */
export const getFlayListByScore = (order: "asc" | "desc"): Promise<Flay[]> =>
  flays(`/flays?sort=score&order=${order}`);

/** 품번별 점수 */
export async function getFlayScores(): Promise<Map<string, number>> {
  return new Map(
    Object.entries((await getJson<Record<string, number>>("/flays?fields=score")) ?? {})
  );
}

/** 새로 받은 파일이 짝지어진 작품들 */
export const getFlayCandidates = (): Promise<Flay[]> => flays("/flays/candidates");

/** 작품이 있는지 */
export async function existsFlay(opus: string): Promise<boolean> {
  try {
    return (await request(`/flays/${enc(opus)}`, "HEAD")).ok;
  } catch (error) {
    if (error instanceof LibraryError) return false;
    throw error;
  }
}

/** 품번별로 작품이 있는지 */
export async function existsFlayList(opusList: string[]): Promise<Record<string, boolean>> {
  return (await sendJson<Record<string, boolean>>("POST", "/flays/exists", opusList)) ?? {};
}

/** 작품 점수 */
export async function getScore(opus: string, signal?: AbortSignal): Promise<number> {
  return Number((await getJson<number>(`/flays/${enc(opus)}/score`, signal)) ?? 0);
}

/** 배우의 작품 수 */
export async function getFlayCountOfActress(name: string, signal?: AbortSignal): Promise<number> {
  const path = `/flays?field=actress&value=${enc(name)}&count=true`;
  return (await getJson<number>(path, signal)) ?? 0;
}

/** 태그가 달렸거나 제목·설명이 태그와 비슷한 작품들 */
export const getFlayListByTagId = (tagId: number): Promise<Flay[]> =>
  flays(`/flays?tag=${tagId}&match=similar`);

/** 제작사의 작품들 */
export const getFlayListByStudio = (name: string): Promise<Flay[]> =>
  flays(`/flays?field=studio&value=${enc(name)}`);

/** 배우의 작품들 */
export const getFlayListByActress = (name: string): Promise<Flay[]> =>
  flays(`/flays?field=actress&value=${enc(name)}`);

/* ── 보관 작품 ── */

/** 보관 작품 하나. 없으면 null */
export async function getArchive(opus: string): Promise<Flay | null> {
  const flay = await getJson<Flay>(`/archives/${enc(opus)}`);
  return flay && fill(flay);
}

/** 모든 보관 작품 */
export const getArchiveAll = (): Promise<Flay[]> => flays("/archives");

/** 모든 보관 작품의 품번 */
export async function getArchiveOpusList(): Promise<string[]> {
  return (await getJson<string[]>("/archives?fields=opus")) ?? [];
}

/** 제작사의 보관 작품들 */
export const getArchiveListByStudio = (name: string): Promise<Flay[]> =>
  flays(`/archives?key=studio&value=${enc(name)}`);

/** 배우의 보관 작품들 */
export const getArchiveListByActress = (name: string): Promise<Flay[]> =>
  flays(`/archives?key=actress&value=${enc(name)}`);

/* ── 제작사·배우·영상 정보 ── */

/** 모든 제작사 */
export async function getStudioAll(): Promise<Studio[]> {
  return (await getJson<Studio[]>("/info/studios")) ?? [];
}

/** 제작사 하나. 없으면 null */
export const getStudio = (name: string): Promise<Studio | null> =>
  getJson<Studio>(`/info/studios/${enc(name)}`);

/** 품번으로 짐작한 제작사. 없으면 null */
export const getStudioByOpus = (opus: string): Promise<Studio | null> =>
  getJson<Studio>(`/info/studios?opus=${enc(opus)}`);

/** 모든 배우 */
export async function getActressAll(): Promise<Actress[]> {
  return (await getJson<Actress[]>("/info/actresses")) ?? [];
}

/** 배우 하나. 없으면 null */
export const getActress = (name: string): Promise<Actress | null> =>
  getJson<Actress>(`/info/actresses/${enc(name)}`);

/** 영상 정보 하나. 없으면 null */
export const getVideo = (opus: string): Promise<Video | null> =>
  getJson<Video>(`/info/videos/${enc(opus)}`);

/* ── 이력 ── */

/** 작품의 이력 */
export async function getHistories(opus: string, signal?: AbortSignal): Promise<FlayHistory[]> {
  return (await getJson<FlayHistory[]>(`/info/histories?search=${enc(opus)}`, signal)) ?? [];
}

/**
 * 동작별 이력
 * @param action 이력 동작
 * @param days 최근 며칠(0 이면 전체)
 */
export async function getHistoriesByAction(action: string, days = 0): Promise<FlayHistory[]> {
  const range = days === 0 ? "" : `&days=${days}`;
  return (await getJson<FlayHistory[]>(`/info/histories?action=${enc(action)}${range}`)) ?? [];
}

/* ── 태그 ── */

let tagGroups: Promise<TagGroup[]> | null = null;
let tags: Promise<Tag[]> | null = null;

/** 태그 그룹 목록. 태그가 바뀔 때까지 다시 부르지 않는다 */
export function getTagGroups(): Promise<TagGroup[]> {
  tagGroups ??= getJson<TagGroup[]>("/info/tag-groups").then((list) => list ?? []);
  tagGroups.catch(() => (tagGroups = null));
  return tagGroups;
}

/** 이름 순 태그 목록. 태그가 바뀔 때까지 다시 부르지 않는다 */
export function getTags(): Promise<Tag[]> {
  tags ??= getJson<Tag[]>("/info/tags").then((list) =>
    (list ?? []).sort((a, b) => a.name.localeCompare(b.name))
  );
  tags.catch(() => (tags = null));
  return tags;
}

/** 태그가 바뀌었으니 다음에 새로 부르게 한다 */
export function clearTagCache(): void {
  tagGroups = null;
  tags = null;
}

/** 태그 하나. 없으면 null */
export const getTag = (id: number): Promise<Tag | null> => getJson<Tag>(`/info/tags/${id}`);

/** 작품 수가 붙은 태그 목록 */
export async function getTagsWithCount(): Promise<Tag[]> {
  return (await getJson<Tag[]>("/info/tags?include=count")) ?? [];
}

/* ── 이미지 ── */

/** 모든 이미지 정보 */
export async function getImageAll(): Promise<ImageInfo[]> {
  return (await getJson<ImageInfo[]>("/images")) ?? [];
}

/** 이미지 하나의 정보. 없으면 null */
export const getImage = (idx: number): Promise<ImageInfo | null> =>
  getJson<ImageInfo>(`/images/${idx}`);

/** 이미지 개수 */
export async function getImageCount(): Promise<number> {
  return Number((await getJson<number>("/images?count=true")) ?? 0);
}

export { imageUrl };
