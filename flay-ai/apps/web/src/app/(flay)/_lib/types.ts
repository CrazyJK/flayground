/** Flay 서버가 주고받는 데이터 형식. 시각은 모두 epoch ms. */

export interface Tag {
  id: number;
  name: string;
  group: string;
  description: string;
  lastModified: number;
  count?: number;
}

export interface TagGroup {
  id: string;
  name: string;
  desc: string;
  lastModified: number;
}

export interface Video {
  opus: string;
  play: number;
  rank: number;
  lastPlay: number;
  lastAccess: number;
  lastModified: number;
  comment: string;
  title: string;
  desc: string;
  tags: Tag[];
  likes: number[];
}

export interface Actress {
  favorite: boolean;
  name: string;
  localName: string;
  otherNames: string[];
  birth: string;
  body: string;
  height: number;
  debut: number;
  comment: string;
  lastModified: number;
  coverSize: number;
}

export interface Studio {
  name: string;
  company: string;
  homepage: string;
  lastModified: number;
}

export interface FlayFileSet {
  movie: string[];
  subtitles: string[];
  cover: string[];
  candidate: string[];
}

export interface Flay {
  studio: string;
  opus: string;
  title: string;
  actressList: string[];
  release: string;
  score: number;
  actressPoint: number;
  studioPoint: number;
  archive: boolean;
  video: Video;
  files: FlayFileSet;
  length: number;
  lastModified: number;
}

/** 작품과 출연 배우 정보 */
export interface FullyFlay {
  flay: Flay;
  actress: Actress[];
}

export type HistoryAction = "PLAY" | "UPDATE" | "DELETE";

export interface FlayHistory {
  date: string;
  opus: string;
  action: HistoryAction;
  desc: string;
}

export const SORTS = [
  "STUDIO",
  "OPUS",
  "TITLE",
  "ACTRESS",
  "RELEASE",
  "PLAY",
  "RANK",
  "LASTPLAY",
  "LASTSHOT",
  "LASTACCESS",
  "LASTMODIFIED",
  "SCORE",
  "LENGTH",
  "SHOT",
] as const;
export type FlaySort = (typeof SORTS)[number];

export interface SearchCondition {
  sort: FlaySort;
  reverse: boolean;
  studio: string;
  opus: string;
  title: string;
  actress: string;
  release: string;
  rank: number[];
  search: string;
  withSubtitles: boolean;
  withFavorite: boolean;
  withNoFavorite: boolean;
  withLikes: boolean;
}

/** 빠진 항목을 채울 때 쓰는 빈 작품 */
export const BLANK_FLAY: Flay = {
  studio: "",
  opus: "",
  title: "",
  actressList: [],
  release: "",
  score: 0,
  actressPoint: 0,
  studioPoint: 0,
  archive: false,
  video: {
    opus: "",
    play: 0,
    rank: 0,
    lastPlay: 0,
    lastAccess: 0,
    lastModified: 0,
    comment: "",
    title: "",
    desc: "",
    tags: [],
    likes: [],
  },
  files: { cover: [], subtitles: [], candidate: [], movie: [] },
  length: 0,
  lastModified: 0,
};

export interface ImageInfo {
  idx: number;
  length: number;
  modified: number;
  name: string;
  /** 이미지가 있는 폴더 */
  path: string;
  /** 이미지 파일 경로 */
  file: string;
  width?: number;
  height?: number;
}
