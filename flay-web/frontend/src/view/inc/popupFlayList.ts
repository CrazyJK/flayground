/** 배우·스튜디오·태그 팝업이 함께 쓰는 카드 목록·rank 집계·태그 체크박스 */
import FlayCard from '@flay/domain/FlayCard';
import StringUtils from '@lib/common/StringUtils';
import { Flay, Tag } from '@lib/services/FlayFetch';

/** rank 집계 결과 */
export interface RankSummary {
  /** rank(-1~5)별 instance·archive 건수 */
  byRank: Map<number, { instance: number; archive: number }>;
  instanceTotal: number;
  archiveTotal: number;
  /** 평균을 낸 건수(rank 1 이상) */
  ratedCount: number;
  /** rank 1 이상의 평균(소수 1자리). 대상이 없으면 '0' */
  average: string;
}

/**
 * opus 순서대로 카드를 article 에 하나씩 추가한다.
 *
 * @param opusList - 표시할 opus 목록
 * @param excludes - 카드에서 뺄 부품 이름
 * @param cardMap - 추가한 카드를 담을 Map(opus → 카드)
 * @param isStale - true 를 돌려주면 남은 카드를 추가하지 않고 끝낸다
 * @returns 완료 Promise
 */
export async function appendFlayCards(opusList: string[], excludes: string[], cardMap: Map<string, FlayCard>, isStale: () => boolean = () => false): Promise<void> {
  for (const opus of opusList) {
    if (isStale()) return;

    const flayCard = document.querySelector('article')!.appendChild(new FlayCard({ excludes }));
    cardMap.set(opus, flayCard);

    await flayCard.set(opus);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * rank 별 건수와 평균 rank 를 집계한다. 평균에는 rank 0(미평가)과 -1 을 넣지 않는다.
 *
 * @param flayList - 집계할 flay 목록
 * @returns 집계 결과
 */
export function summarizeRank(flayList: Flay[]): RankSummary {
  const byRank = new Map<number, { instance: number; archive: number }>();
  for (let i = -1; i <= 5; i++) {
    byRank.set(i, { instance: 0, archive: 0 });
  }

  let [instanceTotal, archiveTotal] = [0, 0];
  let [sum, ratedCount] = [0, 0];
  flayList.forEach((flay) => {
    const rank = flay.video.rank;
    const countObj = byRank.get(rank)!;
    if (flay.archive) {
      countObj.archive++;
      archiveTotal++;
    } else {
      countObj.instance++;
      instanceTotal++;
    }
    if (rank > 0) {
      sum += rank;
      ratedCount++;
    }
  });
  const average = ratedCount > 0 ? (sum / ratedCount).toFixed(1) : '0';

  return { byRank, instanceTotal, archiveTotal, ratedCount, average };
}

/**
 * 카드들이 가진 태그를 이름순 체크박스 목록 HTML 로 만든다.
 *
 * @param cards - 태그를 모을 카드 목록
 * @returns 체크박스 목록 HTML(태그 이름·설명은 이스케이프)
 */
export function tagCheckboxesHTML(cards: FlayCard[]): string {
  const tagMap = new Map<number, Tag>();
  cards.forEach((flayCard) => {
    flayCard.flay.video.tags.forEach((tag) => {
      if (!tagMap.has(tag.id)) {
        tagMap.set(tag.id, tag);
      }
    });
  });
  return Array.from(tagMap.values())
    .sort((t1, t2) => t1.name.localeCompare(t2.name))
    .map((tag) => `<input type="checkbox" id="tagId_${tag.id}" value="${tag.id}"><label for="tagId_${tag.id}" title="${StringUtils.escapeHtml(tag.description ?? '')}">${StringUtils.escapeHtml(tag.name)}</label>`)
    .join('');
}
