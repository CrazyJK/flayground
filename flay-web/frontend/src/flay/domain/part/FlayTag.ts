import FlayPartElement from '@flay/domain/part/FlayPartElement';
import FlayAction from '@lib/services/FlayAction';
import FlayFetch, { Flay } from '@lib/services/FlayFetch';
import StringUtils from '@lib/common/StringUtils';
import './FlayTag.scss';

/** 카드마다 체크박스 id 가 겹치지 않게 하는 인스턴스 순번 */
let instanceCount = 0;

/**
 * Custom element of Tag
 */
export default class FlayTag extends FlayPartElement {
  #rendered = false;
  #suffix = ++instanceCount;

  connectedCallback() {
    this.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  }

  /**
   *
   * @param flay
   * @param reload
   */
  set(flay: Flay, reload: boolean = false): void {
    this.setFlay(flay);

    this.#displayTag(reload).catch((error: unknown) => console.error('Error displaying tags:', error));
  }

  async #renderTag(): Promise<void> {
    const tagGroupList = await FlayFetch.getTagGroups();
    const tagList = await FlayFetch.getTags();

    // 조회를 모두 마친 뒤 한 번에 그려, 렌더가 겹쳐도 체크박스가 중복되지 않게 한다
    this.innerHTML = tagGroupList.map(({ id, name, desc }) => `<div class="tag-list" id="${StringUtils.escapeHtml(String(id))}" title="${StringUtils.escapeHtml(`${name} ${desc}`)}"></div>`).join('');

    tagList
      .sort((t1, t2) => t1.name.localeCompare(t2.name))
      .forEach((tag) => {
        const input = document.createElement('input');
        input.type = 'checkbox';
        const inputId = `tag${tag.id}-${this.#suffix}`;
        input.id = inputId;
        input.value = String(tag.id);
        input.addEventListener('change', (e) => {
          const target = e.target as HTMLInputElement;
          FlayAction.toggleTag(this.flay.opus, parseInt(target.value), target.checked).catch((error: unknown) => console.error('Error toggling tag:', error));
        });

        const label = document.createElement('label');
        label.setAttribute('for', inputId);
        label.title = tag.description;
        label.textContent = tag.name;

        this.querySelector(`#etc`)!.append(input, label);
        if (tag.group) this.querySelector('#' + tag.group)?.append(input, label);
      });
  }

  async #displayTag(reload: boolean = false): Promise<void> {
    if (!this.#rendered || reload) {
      await this.#renderTag();
      this.#rendered = true;
    }

    this.querySelectorAll('input').forEach((input) => {
      input.checked = Array.from(this.flay.video.tags).some((tag) => tag.id === Number(input.value));
    });

    this.querySelectorAll('label').forEach((label) =>
      label.classList.toggle(
        'candidate',
        [label.textContent, ...label.title.split(',')]
          .filter((keyword) => keyword !== '')
          .map((keyword) => keyword.trim())
          .some((keyword) => (this.flay.title + this.flay.video.comment).includes(keyword))
      )
    );
  }
}

customElements.define('flay-tag', FlayTag);
