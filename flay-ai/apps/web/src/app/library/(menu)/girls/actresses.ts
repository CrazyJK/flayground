/** 배우별로 작품을 모아 센 자료 */
import type { Actress, Flay, FullyFlay } from "../../_lib/types";

const UNKNOWN = "Unknown";
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;
/** 최근에 누른 좋아요를 더 쳐 준다 — 이만큼 지나면 절반 */
const HALF_LIFE_MONTHS = 12;

export interface ActressSummary {
  name: string;
  favorite: boolean;
  /** 모르면 0 */
  age: number;
  count: number;
  /** 좋아요가 있는 작품 수 */
  likes: number;
  /** 좋아요 합계 */
  likesSum: number;
  score: number;
  /** 평균 랭크 */
  rank: number;
  hotScore: number;
  /** 대표 작품이 맨 앞 */
  flays: Flay[];
}

const likesOf = (flay: Flay) => flay.video.likes.length;
const sumOf = (list: Flay[], pick: (flay: Flay) => number) =>
  list.reduce((sum, flay) => sum + pick(flay), 0);

/** 대표 작품을 고르는 순서 — 좋아요가 있고, 출연 배우가 적고, 점수가 높은 것부터 */
const byWeight = (a: Flay, b: Flay) =>
  Number(likesOf(b) > 0) - Number(likesOf(a) > 0) ||
  a.actressList.length - b.actressList.length ||
  b.score - a.score ||
  likesOf(b) - likesOf(a) ||
  b.release.localeCompare(a.release);

/** 배우별로 작품을 모아 센다. 배우를 모르는 작품은 Unknown 에 모은다 */
export function summarizeActresses(list: FullyFlay[]): ActressSummary[] {
  const groups = new Map<string, { actress?: Actress; flays: Flay[] }>();
  const add = (name: string, flay: Flay, actress?: Actress) => {
    const group = groups.get(name);
    if (group) group.flays.push(flay);
    else groups.set(name, { actress, flays: [flay] });
  };
  for (const { flay, actress } of list) {
    if (actress.length === 0) add(UNKNOWN, flay);
    for (const one of actress) add(one.name, flay, one);
  }

  const now = Date.now();
  const thisYear = new Date(now).getFullYear();
  return [...groups].map(([name, { actress, flays }]) => {
    flays.sort(byWeight);
    const count = flays.length;
    const likes = flays.filter((flay) => likesOf(flay) > 0).length;
    // ln(1 + 최근 것을 더 친 좋아요 합계) × 좋아요가 있는 작품의 비율
    const recentLikes = sumOf(flays, ({ video }) =>
      video.likes.reduce(
        (sum, time) => sum + 0.5 ** ((now - time) / MONTH_MS / HALF_LIFE_MONTHS),
        0
      )
    );
    return {
      name,
      favorite: actress?.favorite ?? false,
      age: thisYear - parseInt(actress?.birth ?? "") || 0,
      count,
      likes,
      likesSum: sumOf(flays, likesOf),
      score: sumOf(flays, (flay) => flay.score),
      rank: sumOf(flays, (flay) => flay.video.rank) / count,
      hotScore: name === UNKNOWN ? 0 : (Math.log(1 + recentLikes) * likes) / count,
      flays,
    };
  });
}

type Compare = (a: ActressSummary, b: ActressSummary) => number;

const byName: Compare = (a, b) => a.name.localeCompare(b.name);
const byFavorite: Compare = (a, b) => Number(b.favorite) - Number(a.favorite);

/** 정렬 기준. 이름은 저장하는 값과 같다 */
const COMPARE = {
  name: byName,
  favorite: byFavorite,
  age: (a, b) => b.age - a.age,
  count: (a, b) => b.count - a.count,
  likes: (a, b) => b.likes - a.likes,
  "likes-sum": (a, b) => b.likesSum - a.likesSum,
  "hot-score": (a, b) => b.hotScore - a.hotScore,
  rank: (a, b) => b.rank - a.rank,
  score: (a, b) => b.score - a.score,
} satisfies Record<string, Compare>;
export type SortBy = keyof typeof COMPARE;

export const isSortBy = (value: string | null): value is SortBy =>
  value !== null && Object.hasOwn(COMPARE, value);

/** 고른 기준으로 늘어놓고, 같으면 점수·좋아요·랭크·작품 수 순으로 견준다 */
export const sortActresses = (list: ActressSummary[], sortBy: SortBy): ActressSummary[] =>
  list.toSorted(
    (a, b) =>
      COMPARE[sortBy](a, b) ||
      COMPARE.score(a, b) ||
      COMPARE["likes-sum"](a, b) ||
      COMPARE.likes(a, b) ||
      COMPARE.rank(a, b) ||
      COMPARE.count(a, b) ||
      byFavorite(a, b) ||
      byName(a, b)
  );
