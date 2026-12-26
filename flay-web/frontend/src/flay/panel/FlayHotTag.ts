import GroundFlay from '@base/GroundFlay';
import StringUtils from '@lib/common/StringUtils';
import FlayFetch from '@lib/services/FlayFetch';
import { popupTag } from '@lib/services/FlaySearch';
import './FlayHotTag.scss';

/**
 * 핫 태그 통계 페이지 커스텀 엘리먼트.
 * likes가 있는 Flay를 태그별로 그룹화하여 태그 정보, 전체 flay 수, liked flay 수를 리스트로 보여준다.
 */
export class FlayHotTag extends GroundFlay {
  constructor() {
    super();
    this.innerHTML = `<div class="loading">로딩 중...</div>`;
  }

  async connectedCallback() {
    const loaded = await Promise.all([FlayFetch.getFlayAll(), FlayFetch.getTags()]).catch((error: unknown) => {
      console.error('Failed to load hot tags:', error);
      return null;
    });
    if (!loaded) {
      this.innerHTML = `<div class="loading">데이터를 불러오지 못했습니다</div>`;
      return;
    }
    const [allFlays, allTags] = loaded;

    // tag별 전체 Flay 수 및 liked Flay 수 집계
    const tagMap = new Map<number, { totalCount: number; likedCount: number }>();
    for (const flay of allFlays) {
      for (const tag of flay.video.tags) {
        const entry = tagMap.get(tag.id);
        const liked = flay.video.likes.length > 0 ? 1 : 0;
        if (entry) {
          entry.totalCount++;
          entry.likedCount += liked;
        } else {
          tagMap.set(tag.id, { totalCount: 1, likedCount: liked });
        }
      }
    }

    // 로그 가중 점수(ln(1 + likedCount) × rate)로 내림차순 정렬
    const sorted = allTags
      .map((tag) => {
        const { totalCount, likedCount } = tagMap.get(tag.id) ?? { totalCount: 0, likedCount: 0 };
        const rate = totalCount > 0 ? likedCount / totalCount : 0;
        const hotScore = Math.log(1 + likedCount) * rate;
        return { tag, totalCount, likedCount, hotScore };
      })
      .sort((a, b) => b.hotScore - a.hotScore);

    // 렌더링
    this.innerHTML = `
      <div class="hot-tag-header">
        <h1>Hot Tags</h1>
        <div class="hot-tag-summary">전체 Flay ${allFlays.length}개 · ${sorted.length}개 태그</div>
      </div>
      <ul class="hot-tag-list">
        ${sorted
          .map(
            ({ tag, totalCount, likedCount, hotScore }) => `
          <li class="hot-tag-item">
            <span class="tag-name" data-tag-id="${tag.id}">${StringUtils.escapeHtml(String(tag.name))}</span>
            <span class="tag-group">${StringUtils.escapeHtml(String(tag.group))}</span>
            <span class="tag-desc">${StringUtils.escapeHtml(String(tag.description))}</span>
            <span class="tag-total">${totalCount}</span>
            <span class="tag-liked">${likedCount}</span>
            <span class="tag-rate">${totalCount > 0 ? Math.round((likedCount / totalCount) * 100) : 0}%</span>
            <span class="tag-score">${hotScore.toFixed(2)}</span>
          </li>`
          )
          .join('')}
      </ul>
    `;

    // tag-name 클릭 시 popupTag 팝업 열기
    this.querySelectorAll<HTMLSpanElement>('.tag-name').forEach((el) => {
      el.addEventListener('click', () => popupTag(Number(el.dataset.tagId)));
    });
  }
}

customElements.define('flay-hot-tag', FlayHotTag);
