import FlayCard from '@flay/domain/FlayCard';
import GridControl from '@lib/components/GridControl';
import FlayAction from '@lib/services/FlayAction';
import FlayFetch, { Actress, Flay } from '@lib/services/FlayFetch';
import FlaySearch from '@lib/services/FlaySearch';
import favoriteSVG from '@svg/favorite';
import { AI_ENABLED, generate } from '../ai/index-proxy';
import './inc/Popup';
import './popup.actress.scss';

class PopupActress {
  flayCardMap: Map<string, FlayCard>;
  name!: string;
  startDate?: string | null;
  endDate?: string | null;

  favorite!: HTMLInputElement;
  favLabel!: HTMLElement;
  actressName!: HTMLInputElement;
  localName!: HTMLInputElement;
  otherNames!: HTMLInputElement;
  rankFilter!: HTMLElement;
  birth!: HTMLInputElement;
  age!: HTMLInputElement;
  body!: HTMLInputElement;
  height!: HTMLInputElement;
  debut!: HTMLInputElement;
  comment!: HTMLInputElement;
  saveBtn!: HTMLButtonElement;
  likeFilter!: HTMLElement;
  sortByShot!: HTMLInputElement;
  tagList!: HTMLSelectElement;
  toggleArchive!: HTMLButtonElement;

  searchAvdbsBtn!: HTMLButtonElement;
  searchMinnanoBtn!: HTMLButtonElement;
  searchAIBtn!: HTMLButtonElement;

  actress!: Actress;
  allFlayList!: Flay[];

  constructor() {
    this.flayCardMap = new Map();

    // get Parameter
    const urlParams = new URL(location.href).searchParams;
    const name = urlParams.get('name');
    if (!name) {
      console.error('Name parameter is missing');
      return;
    }
    this.name = name;
    this.startDate = urlParams.get('s');
    this.endDate = urlParams.get('e');

    // 주요 엘리먼트
    this.favorite = document.querySelector('#favorite')!;
    this.favLabel = document.querySelector('#favorite + label')!;
    this.actressName = document.querySelector('#name')!;
    this.localName = document.querySelector('#localName')!;
    this.otherNames = document.querySelector('#otherNames')!;
    this.rankFilter = document.querySelector('.rank-filter')!;
    this.birth = document.querySelector('#birth')!;
    this.age = document.querySelector('#age')!;
    this.body = document.querySelector('#body')!;
    this.height = document.querySelector('#height')!;
    this.debut = document.querySelector('#debut')!;
    this.comment = document.querySelector('#comment')!;
    this.saveBtn = document.querySelector('#saveBtn')!;
    this.likeFilter = document.querySelector('.like-filter')!;
    this.sortByShot = document.querySelector('#sortByShot')!;
    this.tagList = document.querySelector('.tag-list')!;
    this.toggleArchive = document.querySelector('#toggleArchive')!;

    this.searchAvdbsBtn = document.querySelector('#searchAvdbsBtn')!;
    this.searchMinnanoBtn = document.querySelector('#searchMinnanoBtn')!;
    this.searchAIBtn = document.querySelector('#searchAI')!;
    this.searchAIBtn.classList.toggle('hide', !AI_ENABLED);

    this.favLabel.innerHTML = favoriteSVG;
    document.title = this.name;

    // 조건에 맞는 카드 토글 이벤트
    this.rankFilter.addEventListener('change', () => {
      this.#resetTagList();
      this.#toggleFlayCard();
      this.#renderLikeCount();
      this.#renderTagList();
    });
    this.likeFilter.addEventListener('change', () => {
      this.#resetTagList();
      this.#toggleFlayCard();
      this.#renderTagList();
    });
    this.tagList.addEventListener('change', () => {
      this.#toggleFlayCard();
    });
    // 정렬 토글
    this.sortByShot.addEventListener('change', () => this.#applySort());
    // 검색 이벤트
    this.searchAvdbsBtn.addEventListener('click', () => FlaySearch.Avdbs(this.localName.value));
    this.searchMinnanoBtn.addEventListener('click', () => FlaySearch.actress.Minnano(this.localName.value));
    this.searchAIBtn.addEventListener('click', () => this.showSummary());

    // 저장 이벤트
    this.saveBtn.addEventListener('click', () => {
      void FlayAction.updateActress({
        favorite: this.favorite.checked,
        name: this.actressName.value.trim(),
        localName: this.localName.value.trim(),
        otherNames: this.otherNames.value
          .split(',')
          .filter((name) => name.trim() !== '')
          .map((name) => name.trim()),
        debut: parseInt(this.debut.value.trim()),
        birth: this.birth.value.trim(),
        body: this.body.value.trim(),
        height: parseInt(this.height.value.trim()),
        comment: this.comment.value.trim(),
      });
    });
    // archive 토글: 'off' = archive 카드 숨김. 상태만 바꾸고 다른 필터와 같은 흐름으로 다시 계산한다
    // (태그 목록도 보이는 카드 기준으로 다시 그려 숨긴 archive 의 태그가 섞이지 않게)
    this.toggleArchive.addEventListener('click', () => {
      this.toggleArchive.dataset.archive = this.toggleArchive.dataset.archive === 'on' ? 'off' : 'on';
      this.#resetTagList();
      this.#toggleFlayCard();
      this.#renderTagList();
    });

    // sse 수신 이벤트
    window.emitActress = (actress) => {
      if (this.name === actress.name) void this.#fetchActress();
    };
  }

  async start() {
    await this.#fetchActress();
    await this.#fetchFlay();

    document.querySelector('body > footer')!.appendChild(new GridControl('body > article'));
  }

  async #fetchActress() {
    const actress = await FlayFetch.getActress(this.name);
    if (!actress) {
      console.error('Actress not found');
      return;
    }
    this.actress = actress;
    console.log('actress', this.actress);

    this.favorite.checked = this.actress.favorite;
    this.actressName.value = this.actress.name;
    this.localName.value = this.actress.localName;
    this.otherNames.value = this.actress.otherNames?.join(', ') || '';
    this.birth.value = this.actress.birth;
    this.age.value = calcAge(this.actress.birth) + 'y';
    this.body.value = this.actress.body;
    this.height.value = String(this.actress.height);
    this.debut.value = String(this.actress.debut);
    this.comment.value = this.actress.comment;
  }

  private async showSummary() {
    const prompt = `다음 배우에 대한 최근 소식을 알려주세요.
    이름: ${this.actress.name}
    현지 이름: ${this.actress.localName}
    다른 이름: ${this.actress.otherNames?.join(', ') || ''}
    생년월일: ${this.actress.birth}
    신체 정보: ${this.actress.body}, ${this.actress.height}cm
    데뷔 연도: ${this.actress.debut}

    답변은 한국어로 자유 형식으로 작성하되, 사실에 기초한 구체적이고 흥미로운 정보 위주로 작성해주세요.`;

    const response = await generate(prompt, { maxTokens: 1000, temperature: 0.7 }).catch((error: unknown) => ({ text: 'AI 정보 생성 실패: ' + (error instanceof Error ? error.message : String(error)), vendor: 'github' as const, duration: 0 }));
    console.log('AI response', response);

    document.querySelector('#summary')!.innerHTML = response.text.trim();
    document.querySelector('.ai-meta')!.textContent = `${'model' in response && response.model ? response.model : response.vendor} · ${response.duration.toLocaleString()}ms`;
    const floatingPanel = document.querySelector('#floating-panel')!;
    floatingPanel.classList.toggle('show', true);
    floatingPanel.querySelector('.close-btn')!.addEventListener('click', () => {
      floatingPanel.classList.toggle('show', false);
    });
  }

  async #fetchFlay() {
    this.allFlayList = [];

    for (const name of [this.name, ...(this.actress.otherNames ?? [])]) {
      const instanceFlayList = await FlayFetch.getFlayListByActress(name);
      const archiveFlayList = await FlayFetch.getArchiveListByActress(name);

      this.allFlayList.push(...instanceFlayList);
      archiveFlayList.forEach((archiveFlay) => {
        if (!this.allFlayList.some((flay) => flay.opus === archiveFlay.opus)) {
          this.allFlayList.push(archiveFlay);
        }
      });
    }

    const opusList = this.allFlayList
      .sort((f1, f2) => f2.release.localeCompare(f1.release))
      .filter((flay) => {
        if (this.startDate && this.endDate) {
          return this.startDate < flay.release && flay.release < this.endDate;
        } else {
          return true;
        }
      })
      .map((flay) => flay.opus);

    void this.#renderFlayCardList(opusList)
      .then(() => this.#renderRankCount())
      .then(() => this.#applySort()) // 카드 로딩 중에 정렬을 켠 경우 나머지 카드에도 반영
      .then(() => this.rankFilter.dispatchEvent(new Event('change')))
      .then(() => this.toggleArchive.dispatchEvent(new Event('click')));
  }

  async #renderFlayCardList(opusList: string[]) {
    for (const opus of opusList) {
      const flayCard = document.querySelector('article')!.appendChild(new FlayCard({ excludes: ['FlayActress'] }));
      this.flayCardMap.set(opus, flayCard);

      await flayCard.set(opus).then(() => {
        return new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }

  #flayCardList(): FlayCard[] {
    return Array.from(this.flayCardMap.values());
  }

  /**
   * 정렬 토글 반영: 켜면 shot(video.likes) 많은 순, 끄면 기본(발매일 최신순).
   * DOM 순서(발매일 최신순)는 그대로 두고 CSS order 만 바꾼다 — shot 수가 같으면 발매일 최신순이 유지된다.
   */
  #applySort(): void {
    const byShot = this.sortByShot.checked;
    this.#flayCardList().forEach((flayCard) => {
      flayCard.style.order = byShot ? String(-(flayCard.flay.video.likes?.length ?? 0)) : '';
    });
  }

  /** 선택된 랭크 목록(복수 선택). 비어 있으면 전체 */
  #selectedRanks(): number[] {
    return Array.from(this.rankFilter.querySelectorAll('input:checked')).map((input) => parseInt((input as HTMLInputElement).value));
  }

  /** 랭크 체크박스 라벨에 건수(instance 🆚 archive), 요약 줄에 평균 랭크와 합계를 표시한다 */
  #renderRankCount() {
    const flayCountMap = new Map();
    for (let i = -1; i <= 5; i++) {
      flayCountMap.set(i, { instance: 0, archive: 0 });
    }

    let [instanceTotal, archiveTotal] = [0, 0];
    let [sum, count] = [0, 0];
    this.allFlayList.forEach((flay) => {
      const rank = flay.video.rank;
      const countObj = flayCountMap.get(rank);
      if (flay.archive) {
        countObj.archive++;
        archiveTotal++;
      } else {
        countObj.instance++;
        instanceTotal++;
      }
      if (rank !== 0) {
        sum += rank;
        count++;
      }
    });
    flayCountMap.forEach((countObj, rank) => {
      this.rankFilter.querySelector(`label[for="rank${rank}"]`)!.textContent = `${rank} : ${countObj.instance}${countObj.archive > 0 ? ' 🆚 ' + countObj.archive : ''}`; // 🔺🔻⛔⭕🚫🆚
    });
    const avg = count > 0 ? (sum / count).toFixed(1) : 0;
    document.querySelector('#rankSummary')!.textContent = `Rank ${avg} : ${instanceTotal} 🆚 ${archiveTotal}`;
  }

  #resetTagList() {
    document.querySelector('.tag-list')!.textContent = null;
  }

  /**
   * 좋아요 필터 라벨에 건수를 표시한다. 선택된 rank 들에 해당하는 카드 기준(좋아요 선택 자체와는 무관).
   */
  #renderLikeCount() {
    const ranks = this.#selectedRanks();
    let [liked, unliked] = [0, 0];
    this.#flayCardList().forEach((flayCard) => {
      if (ranks.length > 0 && !ranks.includes(flayCard.flay.video.rank)) return;
      if (flayCard.flay.video.likes?.length > 0) liked++;
      else unliked++;
    });
    this.likeFilter.querySelector('label[for="likeYes"]')!.textContent = `Shot ${liked}`;
    this.likeFilter.querySelector('label[for="likeNo"]')!.textContent = `No shot ${unliked}`;
  }

  #renderTagList() {
    const tagMap = new Map();
    this.#flayCardList().forEach((flayCard) => {
      // 필터로 숨긴 카드(display none)와 archive 토글로 숨긴 카드(.hide) 모두 제외
      if (flayCard.style.display === 'none' || flayCard.classList.contains('hide')) {
        return;
      }
      flayCard.flay.video.tags.forEach((tag) => {
        if (!tagMap.has(tag.id)) {
          tagMap.set(tag.id, tag);
        }
      });
    });
    document.querySelector('.tag-list')!.innerHTML = Array.from(tagMap.values())
      .sort((t1, t2) => t1.name.localeCompare(t2.name))
      .map((tag) => `<input type="checkbox" id="tagId_${tag.id}" value="${tag.id}"><label for="tagId_${tag.id}" title=${tag.description}>${tag.name}</label>`)
      .join('');
  }

  /**
   * 선택된 rank, 좋아요 유무, 선택된 tag로 flayCard toggle 이벤트
   */
  #toggleFlayCard() {
    const ranks = this.#selectedRanks();
    // 좋아요 필터: 하나만 선택됐을 때만 거른다(둘 다 선택·둘 다 해제 = 전체)
    const likeSel = Array.from(this.likeFilter.querySelectorAll('input:checked')).map((input) => (input as HTMLInputElement).value);
    const tags = Array.from(this.tagList.querySelectorAll('input:checked')).map((input) => parseInt((input as HTMLInputElement).value));

    // console.log(`
    //   ranks: ${ranks.join(', ')}
    //   likes: ${likeSel.join(', ')}
    //   tags: ${tags.join(', ')}
    // `);

    const archiveHidden = this.toggleArchive.dataset.archive === 'off';
    let archiveCount = 0;
    this.#flayCardList().forEach((flayCard) => {
      let show = true;
      // 조건에 맞쳐 숨길 카드 선택
      // rank로 filter
      if (ranks.length > 0 && !ranks.includes(flayCard.flay.video.rank)) {
        // 선택한 rank 가 아니면 숨기기
        show = false;
      }
      // 좋아요 유무로 filter (video.likes.length > 0 인 것 / 아닌 것)
      if (likeSel.length === 1) {
        const liked = flayCard.flay.video.likes?.length > 0;
        if ((likeSel[0] === 'liked') !== liked) {
          show = false;
        }
      }
      // 선택된 tag로 filter
      if (tags.length > 0) {
        let foundTag = false;
        flayCard.flay.video.tags
          .map((tag) => tag.id)
          .forEach((tagId) => {
            if (tags.includes(tagId)) {
              foundTag = true;
            }
          });
        if (!foundTag) {
          show = false;
        }
      }

      flayCard.dataset.show = String(show);
      flayCard.style.display = show ? 'block' : 'none';
      flayCard.classList.toggle('hide', archiveHidden && flayCard.hasAttribute('archive'));
      if (show) {
        flayCard.hasAttribute('archive') && archiveCount++;
      }
    });

    this.toggleArchive.innerHTML = archiveCount + ' F';
  }
}

function calcAge(birth: string | null) {
  if (birth === null || birth.trim().length === 0) {
    return '';
  }
  const birthYear = parseInt(birth.substring(0, 4));
  const todayYear = new Date().getFullYear();
  return todayYear - birthYear + 1;
}

const popupActress = new PopupActress();
void popupActress.start();
