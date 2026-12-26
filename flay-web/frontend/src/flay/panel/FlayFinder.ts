import GroundFlay from '@base/GroundFlay';
import ApiClient from '@lib/services/ApiClient';
import DateUtils from '@lib/common/DateUtils';
import StringUtils from '@lib/common/StringUtils';
import { Actress, Flay, FlayHistory, Video } from '@lib/services/FlayFetch';
import { popupActress, popupActressInfo, popupFlay, popupVideoInfo } from '@lib/services/FlaySearch';
import './FlayFinder.scss';

const HTML = `
<div class="search-wrapper">
  <input type="search" id="search" placeholder="Search..." spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="none" />
</div>
<div class="result-wrapper">
  <h2>Instance</h2>
  <ol class="instance-list"></ol>
  <h2>Archive</h2>
  <ol class="archive-list"></ol>
  <h2>Actress</h2>
  <ol class="actress-list"></ol>
  <h2>Info</h2>
  <ol class="info-list"></ol>
  <h2>History</h2>
  <ol class="history-list"></ol>
</div>
`;

export default class FlayFinder extends GroundFlay {
  constructor() {
    super();

    this.innerHTML = HTML;
  }

  connectedCallback() {
    const SearchInput = this.querySelector('#search') as HTMLInputElement;
    const Instance = this.querySelector('.instance-list') as HTMLElement;
    const Archive = this.querySelector('.archive-list') as HTMLElement;
    const Actress = this.querySelector('.actress-list') as HTMLElement;
    const Info = this.querySelector('.info-list') as HTMLElement;
    const History = this.querySelector('.history-list') as HTMLElement;

    let keyword = '';
    /** 가장 최근 검색 순번 */
    let searchSeq = 0;

    SearchInput.addEventListener('change', (e: Event) => {
      keyword = (e.target as HTMLInputElement).value.trim();
      console.log('keyword', keyword);
      const seq = ++searchSeq;
      /** 그사이 새 검색이 시작됐는지 확인 */
      const isStale = (): boolean => seq !== searchSeq;
      if (keyword === '') {
        console.log('clean');
        Instance.textContent = null;
        Archive.textContent = null;
        Actress.textContent = null;
        Info.textContent = null;
        History.textContent = null;
      } else {
        console.log('search');
        fetchAndRender('/flays?search=', keyword, Instance, renderInstance, isStale);
        fetchAndRender('/archives?search=', keyword, Archive, renderArchive, isStale);
        fetchAndRender('/info/actresses?search=', keyword, Actress, renderActress, isStale);
        fetchAndRender('/info/videos?search=', keyword, Info, renderInfo, isStale);
        fetchAndRender('/info/histories?search=', keyword, History, renderHistory, isStale);
      }
    });

    this.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const action = target.dataset['action'];
      const opus = target.dataset['opus'];
      console.debug('click', target, action, opus);
      if (action === 'flay' && opus) {
        popupFlay(opus);
      } else if (action === 'info' && opus) {
        popupVideoInfo(opus);
      } else if (action === 'actressName') {
        const actressName = target.closest('li')?.dataset['actressName'];
        if (actressName) {
          popupActress(actressName);
        }
      } else if (action === 'actressLocalName') {
        const actressName = target.closest('li')?.dataset['actressName'];
        if (actressName) {
          popupActressInfo(actressName);
        }
      }
    });
  }
}

/**
 * 검색 API 를 호출해 release 역순으로 그립니다.
 * @param url 검색어 직전까지의 API 경로
 * @param keyword 검색어
 * @param wrapper 결과를 넣을 요소
 * @param callback 목록 렌더링 함수
 * @param isStale 새 검색이 시작돼 응답을 버려야 하면 true
 */
function fetchAndRender(url: string, keyword: string, wrapper: HTMLElement, callback: (list: unknown[], keyword: string, wrapper: HTMLElement) => void, isStale: () => boolean): void {
  void ApiClient.get(url + encodeURIComponent(keyword)).then((list: unknown) => {
    if (isStale()) return;
    const arrayList = Array.isArray(list) ? list : [];
    callback(
      arrayList.sort((t1: unknown, t2: unknown) => {
        const t1Release = (t1 as Record<string, unknown>)['release'] as string;
        const t2Release = (t2 as Record<string, unknown>)['release'] as string;
        return t2Release?.localeCompare(t1Release) || 0;
      }),
      keyword,
      wrapper
    );
  });
}

function renderInstance(list: unknown[], keyword: string, wrapper: HTMLElement) {
  console.log('renderInstance', list);
  if (list.length === 0) {
    wrapper.innerHTML = `<label class="notfound">Not found ${StringUtils.escapeHtml(keyword)}</label>`;
  } else {
    wrapper.textContent = null;
    list.forEach((item: unknown) => {
      const flay = item as Flay;
      const ITEM = document.createElement('li');
      ITEM.classList.add('flay-item', 'item');
      ITEM.innerHTML = `
        <label class="studio" >${StringUtils.escapeHtml(String(flay.studio))}</label>
        <label class="opus" data-action="flay">${StringUtils.escapeHtml(String(flay.opus))}</label>
        <label class="title"  >${StringUtils.escapeHtml(String(flay.title))}</label>
        <label class="actress">${StringUtils.escapeHtml(String(flay.actressList.join(', ')))}</label>
        <label class="release">${StringUtils.escapeHtml(String(flay.release))}</label>
      `;
      wrapper.append(ITEM);
      for (const child of ITEM.children) {
        (child as HTMLLabelElement).title = child.textContent ?? '';
        (child as HTMLLabelElement).dataset['opus'] = flay.opus;
      }
    });
  }
}

function renderArchive(list: unknown[], keyword: string, wrapper: HTMLElement) {
  console.log('renderArchive', list);
  if (list.length === 0) {
    wrapper.innerHTML = `<label class="notfound">Not found ${StringUtils.escapeHtml(keyword)}</label>`;
  } else {
    wrapper.textContent = null;
    list.forEach((item: unknown) => {
      const flay = item as Flay;
      const ITEM = document.createElement('li');
      ITEM.classList.add('flay-item', 'item');
      ITEM.innerHTML = `
        <label class="studio" >${StringUtils.escapeHtml(String(flay.studio))}</label>
        <label class="opus" data-action="flay">${StringUtils.escapeHtml(String(flay.opus))}</label>
        <label class="title"  >${StringUtils.escapeHtml(String(flay.title))}</label>
        <label class="actress">${StringUtils.escapeHtml(String(flay.actressList.join(', ')))}</label>
        <label class="release">${StringUtils.escapeHtml(String(flay.release))}</label>
      `;
      wrapper.append(ITEM);
      for (const child of ITEM.children) {
        (child as HTMLLabelElement).title = child.textContent ?? '';
        (child as HTMLLabelElement).dataset['opus'] = flay.opus;
      }
    });
  }
}

function renderHistory(list: unknown[], keyword: string, wrapper: HTMLElement) {
  console.log('renderHistory', list);
  if (list.length === 0) {
    wrapper.innerHTML = `<label class="notfound">Not found ${StringUtils.escapeHtml(keyword)}</label>`;
  } else {
    wrapper.textContent = null;
    list.forEach((item: unknown) => {
      const history = item as FlayHistory;
      const ITEM = document.createElement('li');
      ITEM.classList.add('history-item', 'item');
      ITEM.innerHTML = `
        <label class="opus"  data-action="flay">${StringUtils.escapeHtml(String(history.opus))}</label>
        <label class="date"  >${StringUtils.escapeHtml(String(history.date))}</label>
        <label class="action">${StringUtils.escapeHtml(String(history.action))}</label>
        <label class="desc"  >${StringUtils.escapeHtml(String(history.desc))}</label>
      `;
      wrapper.append(ITEM);
      for (const child of ITEM.children) {
        (child as HTMLLabelElement).title = child.textContent ?? '';
        (child as HTMLLabelElement).dataset['opus'] = history.opus;
      }
    });
  }
}

function renderInfo(list: unknown[], keyword: string, wrapper: HTMLElement) {
  console.log('renderInfo', list);
  if (list.length === 0) {
    wrapper.innerHTML = `<label class="notfound">Not found ${StringUtils.escapeHtml(keyword)}</label>`;
  } else {
    wrapper.textContent = null;
    list.forEach((item: unknown) => {
      const info = item as Video;
      const ITEM = document.createElement('li');
      ITEM.classList.add('info-item', 'item');
      ITEM.innerHTML = `
        <label class="opus" data-action="flay">${StringUtils.escapeHtml(String(info.opus))}</label>
        <label class="rank" data-action="info">Rank: ${StringUtils.escapeHtml(String(info.rank))} <small>${DateUtils.format(info.lastModified, 'yy/MM/dd')}</small></label>
        <label class="play" data-action="info">Play: ${StringUtils.escapeHtml(String(info.play))} <small>${DateUtils.format(info.lastPlay, 'yy/MM/dd')}</small></label>
        <label class="like" data-action="info">Shot: ${info.likes?.length > 0 ? info.likes.length : ''} <small>${info.likes?.length > 0 ? DateUtils.format(info.likes[info.likes.length - 1], 'yy/MM/dd') : ''}</small></label>
        <label class="tags">${StringUtils.escapeHtml(info.tags?.map((tag) => tag.name).join(', ') ?? '')}</label>
      `;
      wrapper.append(ITEM);
      for (const child of ITEM.children) {
        (child as HTMLLabelElement).title = child.textContent ?? '';
        (child as HTMLLabelElement).dataset['opus'] = info.opus;
      }
    });
  }
}

function renderActress(list: unknown[], keyword: string, wrapper: HTMLElement) {
  console.log('renderActress', list);
  if (list.length === 0) {
    wrapper.innerHTML = `<label class="notfound">Not found ${StringUtils.escapeHtml(keyword)}</label>`;
  } else {
    wrapper.textContent = null;
    list.forEach((item: unknown) => {
      const actress = item as Actress;
      const ITEM = document.createElement('li');
      ITEM.classList.add('actress-item', 'item');
      ITEM.innerHTML = `
        <label class="favorite">${actress.favorite ? '💛' : '🩶'}</label>
        <label class="name" data-action="actressName">${StringUtils.escapeHtml(String(actress.name))}</label>
        <label class="localName" data-action="actressLocalName">${StringUtils.escapeHtml(String(actress.localName))}</label>
        <label class="birth">${StringUtils.escapeHtml(String(actress.birth))}</label>
        <label class="body">${StringUtils.escapeHtml(String(actress.body))}</label>
        <label class="height">${StringUtils.escapeHtml(String(actress.height))}</label>
        <label class="debut">${StringUtils.escapeHtml(String(actress.debut))}</label>
        <label class="comment" title="${StringUtils.escapeHtml(String(actress.comment))}">${StringUtils.escapeHtml(String(actress.comment))}</label>
      `;
      wrapper.append(ITEM);
      ITEM.dataset['actressName'] = actress.name;
    });
  }
}

// Define the new element
customElements.define('flay-finder', FlayFinder);
