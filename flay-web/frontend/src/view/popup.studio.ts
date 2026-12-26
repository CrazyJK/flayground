import FlayCard from '@flay/domain/FlayCard';
import flayAction from '@lib/services/FlayAction';
import FlayFetch, { Flay } from '@lib/services/FlayFetch';
import GridControl from '@lib/components/GridControl';
import StringUtils from '@lib/common/StringUtils';
import './inc/Popup';
import { appendFlayCards, summarizeRank, tagCheckboxesHTML } from './inc/popupFlayList';
import './popup.studio.scss';

class PopupStudio {
  name!: string;
  flayCardMap: Map<string, FlayCard>;
  startDate?: string | null;
  endDate?: string | null;

  studioName!: HTMLInputElement;
  studioCompany!: HTMLInputElement;
  studioHomepage!: HTMLInputElement;
  flayRank!: HTMLSelectElement;
  saveBtn!: HTMLButtonElement;
  actressList!: HTMLSelectElement;
  tagList!: HTMLSelectElement;

  allFlayList!: Flay[];

  constructor() {
    this.flayCardMap = new Map();

    // get Parameter
    const urlParams = new URL(location.href).searchParams;
    this.name = urlParams.get('name')!;
    if (!this.name) {
      console.error('Name parameter is missing');
      return;
    }
    this.startDate = urlParams.get('s');
    this.endDate = urlParams.get('e');

    // 주요 엘리먼트
    this.studioName = document.querySelector('#studioName')!;
    this.studioCompany = document.querySelector('#studioCompany')!;
    this.studioHomepage = document.querySelector('#studioHomepage')!;
    this.flayRank = document.querySelector('#flayRank')!;
    this.saveBtn = document.querySelector('#saveBtn')!;
    this.actressList = document.querySelector('.actress-list')!;
    this.tagList = document.querySelector('.tag-list')!;

    document.title = this.name;

    // 조건에 맞는 카드 토글 이벤트
    this.flayRank.addEventListener('change', () => {
      this.#resetActressList();
      this.#resetTagList();
      this.#toggleFlayCard();
      this.#renderActressList();
      this.#renderTagList();
    });
    this.actressList.addEventListener('change', () => {
      this.#resetTagList();
      this.#toggleFlayCard();
      this.#renderTagList();
    });
    this.tagList.addEventListener('change', () => {
      this.#toggleFlayCard();
    });
    // 저장 이벤트
    this.saveBtn.addEventListener('click', () => {
      void flayAction.putStudio({
        name: this.studioName.value,
        company: this.studioCompany.value,
        homepage: this.studioHomepage.value,
      });
    });

    // sse 수신 이벤트
    window.emitStudio = (studio) => {
      if (this.name === studio.name) this.#fetchStudio();
    };
  }

  start() {
    this.#fetchStudio();
    void this.#fetchFlay();

    document.querySelector('body > footer')!.appendChild(new GridControl('body > article'));
  }

  #fetchStudio() {
    void FlayFetch.getStudio(this.name).then((studio) => {
      if (!studio) {
        console.warn(`Studio ${this.name} not found`);
        return;
      }
      this.studioName.value = studio.name;
      this.studioCompany.value = studio.company;
      this.studioHomepage.value = studio.homepage;
    });
  }

  async #fetchFlay() {
    const instanceFlayList = await FlayFetch.getFlayListByStudio(this.name);
    const archiveFlayList = await FlayFetch.getArchiveListByStudio(this.name);

    this.allFlayList = Array.from(instanceFlayList);
    archiveFlayList.forEach((archiveFlay) => {
      if (!this.allFlayList.some((flay) => flay.opus === archiveFlay.opus)) {
        this.allFlayList.push(archiveFlay);
      }
    });
    (document.querySelector('#totalCount') as HTMLInputElement).value = this.allFlayList.length + ' F';

    const opusList = instanceFlayList
      .sort((f1, f2) => f2.release.localeCompare(f1.release))
      .filter((flay) => {
        if (this.startDate && this.endDate) {
          return this.startDate < flay.release && flay.release < this.endDate;
        } else {
          return true;
        }
      })
      .map((flay) => flay.opus);

    void appendFlayCards(opusList, ['FlayStudio'], this.flayCardMap)
      .then(() => this.#renderRankSelectOption())
      .then(() => this.flayRank.dispatchEvent(new Event('change')));
  }

  #flayCardList() {
    return Array.from(this.flayCardMap.values());
  }

  #renderRankSelectOption() {
    const { byRank, instanceTotal, archiveTotal, average } = summarizeRank(this.allFlayList);
    byRank.forEach((countObj, rank) => {
      document.querySelector(`#flayRank option[value="${rank}"]`)!.innerHTML = `Rank ${rank} : ${countObj.instance} ${countObj.archive > 0 ? ' 🆚 ' + countObj.archive : ''}`; // 🔺🔻⛔⭕🚫🆚
    });
    document.querySelector(`#flayRank option:first-child`)!.innerHTML = `Rank ${average} : ${instanceTotal} 🆚 ${archiveTotal}`;
  }

  #resetActressList() {
    document.querySelector('.actress-list')!.textContent = null;
  }

  #resetTagList() {
    document.querySelector('.tag-list')!.textContent = null;
  }

  #renderActressList() {
    const list: string[] = [];
    this.#flayCardList().forEach((flayCard) => {
      if (flayCard.style.display === 'none') {
        return;
      }
      flayCard.flay.actressList.forEach((actress) => {
        if (!list.includes(actress)) {
          list.push(actress);
        }
      });
    });
    document.querySelector('.actress-list')!.innerHTML = list
      .sort((n1, n2) => n1.localeCompare(n2))
      .map((name) => StringUtils.escapeHtml(name))
      .map((name) => `<input type="checkbox" id="${name}" value="${name}"><label for="${name}">${name}</label>`)
      .join('');
  }

  #renderTagList() {
    const visible = this.#flayCardList().filter((flayCard) => flayCard.style.display !== 'none');
    document.querySelector('.tag-list')!.innerHTML = tagCheckboxesHTML(visible);
  }

  /**
   * 선택된 rank, 선택된 actress, 선택된 tag로 flayCard toggle 이벤트
   */
  #toggleFlayCard() {
    const rank = parseInt(this.flayRank.value);
    const actressList = Array.from(this.actressList.querySelectorAll('input:checked')).map((input) => (input as HTMLInputElement).value);
    const tags = Array.from(this.tagList.querySelectorAll('input:checked')).map((input) => parseInt((input as HTMLInputElement).value));

    console.log(`
      rank: ${rank}
      actress: ${actressList.join(', ')}
      tags: ${tags.join(', ')}
    `);

    this.#flayCardList().forEach((flayCard) => {
      let show = true;
      // 조건에 맞쳐 숨길 카드 선택
      // rank로 filter
      if (!isNaN(rank) && rank !== flayCard.flay.video.rank) {
        // 다른 rank면 숨기기
        show = false;
      }
      // 선택된 actress로 filter
      if (actressList.length > 0) {
        let foundActress = false;
        flayCard.flay.actressList.forEach((name) => {
          if (actressList.includes(name)) {
            foundActress = true;
          }
        });
        if (!foundActress) {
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

      flayCard.style.display = show ? 'block' : 'none';
    });
  }
}

const popupStudio = new PopupStudio();
popupStudio.start();
