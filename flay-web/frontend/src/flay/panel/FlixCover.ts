import GroundFlay from '@base/GroundFlay';
import ApiClient from '@lib/services/ApiClient';
import { Flay } from '@lib/services/FlayFetch';

/**
 * FlayFlix용 커버 커스텀 엘리먼트.
 * 이미지 + 호버 시 하단에 겹쳐 보이는 정보 패널 (title, opus, actress)
 */
export class FlixCover extends GroundFlay {
  private img!: HTMLImageElement;

  constructor() {
    super();
    this.innerHTML = `
      <img decoding="async" draggable="false" />
      <div class="flix-cover-info">
        <div class="flix-cover-title"></div>
        <div class="flix-cover-desc"></div>
      </div>
    `;
    this.img = this.querySelector('img') as HTMLImageElement;
  }

  /**
   * Flay 데이터로 커버를 설정한다
   * @param flay Flay 객체
   */
  setFlay(flay: Flay) {
    this.dataset.opus = flay.opus;
    this.img.dataset.src = ApiClient.buildUrl(`/static/cover/${flay.opus}`);
    this.img.alt = flay.title;

    const titleEl = this.querySelector('.flix-cover-title') as HTMLElement;
    const descEl = this.querySelector('.flix-cover-desc') as HTMLElement;
    titleEl.textContent = flay.title;
    descEl.textContent = `${flay.opus}  ${flay.actressList.join(', ')}`;
  }

  /** lazy load용 img 요소 반환 */
  getImg(): HTMLImageElement {
    return this.img;
  }
}

customElements.define('flix-cover', FlixCover);
