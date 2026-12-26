import FlayCard from '@flay/domain/FlayCard';
import GridControl from '@lib/components/GridControl';
import { showConfirm } from '@lib/components/showConfirm';
import FlayAction from '@lib/services/FlayAction';
import FlayFetch, { Actress, Tag } from '@lib/services/FlayFetch';
import './inc/Popup';
import { appendFlayCards, summarizeRank } from './inc/popupFlayList';
import './popup.tag.scss';

// Window 객체 확장
declare global {
  interface Window {
    tagList?: Tag[];
    actressMap?: Map<number, Actress>;
  }
}

window.tagList = [];
window.actressMap = new Map();

const urlParams = new URL(location.href).searchParams;
const param = urlParams.get('id');

const id = parseInt(param!);

const flayMap = new Map<string, FlayCard>();
/** fetchTag 호출 순번. 늦게 끝난 이전 렌더링을 버리는 데 쓴다 */
let renderSeq = 0;

const tagId = document.querySelector('#tagId') as HTMLSpanElement;
const tagGroup = document.querySelector('#tagGroup') as HTMLInputElement;
const tagName = document.querySelector('#tagName') as HTMLInputElement;
const tagDesc = document.querySelector('#tagDesc') as HTMLInputElement;
const saveBtn = document.querySelector('#saveBtn') as HTMLButtonElement;
const delBtn = document.querySelector('#delBtn') as HTMLButtonElement;
const flayRank = document.querySelector('#flayRank') as HTMLSelectElement;

document.querySelector('body > footer')!.appendChild(new GridControl('body > article'));

function fetchTag() {
  const seq = ++renderSeq;
  const isStale = () => seq !== renderSeq;

  void FlayFetch.getTag(id).then((tag) => {
    if (!tag) {
      console.warn(`Tag with ID ${id} not found`);
      return;
    }
    tagId.innerHTML = String(tag.id);
    tagGroup.value = tag.group;
    tagName.value = tag.name;
    tagDesc.value = tag.description;

    document.title = `${tag.group}: ${tag.name} tag`;
  });

  void FlayFetch.getFlayListByTagId(id).then((list) => {
    if (isStale()) return;
    const opusList = Array.from(list).map((flay) => flay.opus);
    document.querySelector('article')!.textContent = null;
    flayMap.clear();
    void appendFlayCards(opusList, [], flayMap, isStale).then(() => {
      if (!isStale()) countFlaySizeByRank();
    });
  });
}

fetchTag();

flayRank.addEventListener('change', (e) => {
  toggleByRank((e.target as HTMLSelectElement).value);
});

saveBtn.addEventListener('click', () => {
  void FlayAction.putTag(parseInt(tagId.textContent), tagGroup.value, tagName.value, tagDesc.value);
});

delBtn.addEventListener('click', async () => {
  if (await showConfirm('A U sure?')) {
    void FlayAction.deleteTag(parseInt(tagId.textContent), tagName.value, tagDesc.value);
  }
});

function toggleByRank(selectedRank: string) {
  document.querySelectorAll('flay-card').forEach((element) => {
    const flayCard = element as FlayCard;

    if (selectedRank === '') {
      flayCard.style.display = 'block';
    } else {
      const rank = flayCard.getAttribute('rank');
      if (rank === selectedRank) {
        flayCard.style.display = 'block';
      } else {
        flayCard.style.display = 'none';
      }
    }
  });
}

/** rank 선택 목록에 rank 별 건수와 평균 rank 를 표시한다 */
function countFlaySizeByRank() {
  // 조회에 실패한 카드(rank 속성 없음)는 세지 않는다
  const flayList = Array.from(flayMap.values())
    .filter((flayCard) => flayCard.hasAttribute('rank'))
    .map((flayCard) => flayCard.flay);
  const { byRank, ratedCount, average } = summarizeRank(flayList);
  byRank.forEach(({ instance, archive }, rank) => {
    const option = document.querySelector(`#flayRank option[value="${rank}"]`);
    if (option) option.textContent = `Rank ${rank} : ${instance + archive}`;
  });
  document.querySelector(`#flayRank option:first-child`)!.textContent = `Rank ${average} : ${ratedCount} F`;
}

// sse 수신 이벤트
window.emitTag = (tag) => {
  if (id === tag.id) fetchTag();
};
