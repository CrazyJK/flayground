/** 라이브러리를 바꾸는 요청 모음. 결과를 화면 오른쪽 아래에 잠깐 알리고, 실패하면 오류를 그대로 던진다. */
import { request } from "./client";
import { notify } from "./notify";
import type { Actress, Studio, Tag, Video } from "./types";

const enc = encodeURIComponent;
const MESSAGE_MS = 2000;

/** 요청을 보내고 결과를 알린다. 본문이 없으면 null */
async function act<T = unknown>(method: string, path: string, body?: unknown): Promise<T | null> {
  const label = `[${method}] ${decodeURIComponent(path)}`;
  let response: Response;
  try {
    response = await request(path, method, body);
  } catch (error) {
    notify(`${label} - ${error instanceof Error ? error.message : error}`, true, MESSAGE_MS);
    throw error;
  }
  notify(`${label} - ${response.status}`, false, MESSAGE_MS);
  return response.status === 204 ? null : ((await response.json()) as T);
}

const video = (opus: string) => `/info/videos/${enc(opus)}`;
const flay = (opus: string) => `/flays/${enc(opus)}`;

/**
 * 클릭 처리처럼 결과를 기다리지 않는 곳에서 쓴다. 실패는 이미 화면에 알렸으므로 기록만 남긴다.
 * @param work 실행한 요청
 */
export function run(work: Promise<unknown>): void {
  work.catch((error) => console.error(error));
}

/** 서버 PC 의 재생기로 재생 */
export const playMovie = (opus: string, seekTime = -1) =>
  act("POST", `${flay(opus)}/play?seekTime=${seekTime}`);

/** 서버 PC 의 편집기로 자막 열기 */
export const editSubtitles = (opus: string) => act("POST", `${flay(opus)}/edit`);

/** 서버 PC 의 탐색기로 폴더 열기 */
export const openFolder = (path: string) => act("POST", "/flays/open-folder", { path });

/** 작품 파일 이름 바꾸기 */
export const renameFlay = (
  opus: string,
  name: { studio: string; opus: string; title: string; actressList: string[]; release: string }
) => act("PUT", flay(opus), name);

/** 짝지어진 새 파일을 작품에 넣기 */
export const acceptCandidates = (opus: string) => act("PATCH", `${flay(opus)}/candidates/accept`);

export const setRank = (opus: string, rank: number) => act("PUT", `${video(opus)}/rank`, { rank });

export const setLike = (opus: string) => act("PUT", `${video(opus)}/like`);

export const toggleTag = (opus: string, tagId: number, checked: boolean) =>
  act("PUT", `${video(opus)}/tags/${tagId}`, { checked });

export const setComment = (opus: string, comment: string) =>
  act("PUT", `${video(opus)}/comment`, { comment: `${comment} ` });

export const putVideo = (info: Partial<Video>) => act<Video>("PUT", "/info/videos", info);

export const setFavorite = (name: string, checked: boolean) =>
  act("PATCH", `/info/actresses/${enc(name)}/favorite`, { checked });

export const putActress = (actress: Partial<Actress>) =>
  act<Actress>("PUT", "/info/actresses", actress);

export const patchStudio = (studio: Partial<Studio>) =>
  act<Studio>("PATCH", "/info/studios", studio);

/**
 * 태그 만들기
 * @param name 태그 이름
 * @param opus 만들면서 바로 붙일 작품(선택)
 */
export const createTag = (name: string, opus?: string) =>
  act<Tag>("POST", `/info/tags${opus ? `?opus=${enc(opus)}` : ""}`, {
    id: -1,
    name,
    description: "",
  });

export const patchTag = (tag: Pick<Tag, "id" | "name" | "description">) =>
  act<Tag>("PATCH", "/info/tags", tag);

export const putTag = (tag: Pick<Tag, "id" | "group" | "name" | "description">) =>
  act<Tag>("PUT", "/info/tags", tag);

export const deleteTag = (tag: Pick<Tag, "id" | "name" | "description">) =>
  act("DELETE", "/info/tags", tag);

/** 작품 목록 다시 읽기 */
export const reloadLibrary = () => act("POST", "/batches/reload");

/** 일괄 작업 시작 */
export const startBatch = <T = unknown>(operation: string) =>
  act<T>("POST", `/batches/operations/${enc(operation)}`);

/** 일괄 작업 선택 항목 뒤집기 */
export const toggleBatchOption = (option: string) =>
  act<boolean>("PUT", `/batches/options/${enc(option)}`);

export const deleteImage = (idx: number) => act("DELETE", `/images/${idx}`);
