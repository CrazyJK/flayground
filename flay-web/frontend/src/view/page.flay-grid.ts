import './inc/Page';
import './page.flay-grid.scss';

import FlayArticle from '@flay/domain/FlayArticle';
import FlayCondition from '@flay/panel/FlayCondition';
import FlayFetch from '@lib/services/FlayFetch';
import { addResizeListener } from '@lib/browser/windowAddEventListener';
import GridControl from '@lib/components/GridControl';

class Page {
  #opusList: string[];
  /** #append 실행 중 여부. scroll·resize·change 가 겹쳐 불러도 한 번에 하나만 돈다 */
  #appending = false;

  constructor() {
    this.#opusList = [];
  }

  start() {
    document
      .querySelector('body > header')!
      .appendChild(new FlayCondition())
      .addEventListener('fetch', async (e) => {
        // 복사본을 둔다: 실행 중인 #append 가 목록이 바뀐 것을 참조 비교로 알아챈다
        this.#opusList = [...(e.target as FlayCondition).opusList];

        document.querySelector('#flayTotal')!.innerHTML = String(this.#opusList.length);
        document.querySelector('main')!.textContent = null;
        await this.#append();
      });

    document
      .querySelector('body > footer')!
      .appendChild(new GridControl('main'))
      .addEventListener('change', () => this.#append());

    window.addEventListener('scroll', () => {
      const isScrollAtBottom = window.innerHeight + window.scrollY >= document.body.offsetHeight;
      if (isScrollAtBottom) {
        console.log('scroll at bottom');
        void this.#append();
      }
    });

    addResizeListener(() => this.#append(), true);
  }

  async #append() {
    if (this.#appending) return;
    this.#appending = true;
    try {
      await this.#appendUntilFilled();
    } finally {
      this.#appending = false;
    }
  }

  /**
   * 마지막 항목이 화면 아래로 밀릴 때까지 목록에서 하나씩 추가한다.
   *
   * @returns 완료 Promise
   */
  async #appendUntilFilled(): Promise<void> {
    for (let i = 0; i < Number.MAX_SAFE_INTEGER; i++) {
      if (this.#opusList.length < 1) break;

      const lastArticleTop = document.querySelector('main > flay-article:last-child')?.getBoundingClientRect().top ?? 0;
      if (lastArticleTop > window.innerHeight) break;

      const opusList = this.#opusList;
      const opus = opusList.shift();
      const flay = await FlayFetch.getFlay(opus!);
      if (opusList !== this.#opusList) continue; // 조회 중에 조건이 바뀌었으면 버린다
      if (!flay) {
        console.warn(`Failed to fetch flay for opus: ${opus}`);
        continue;
      }
      document
        .querySelector('main')!
        .appendChild(new FlayArticle({ mode: 'cover' }))
        .set(flay);

      document.querySelector('#flayCount')!.innerHTML = String(this.#opusList.length);
    }
  }
}

new Page().start();
