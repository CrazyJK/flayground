import FlayPartElement from '@flay/domain/part/FlayPartElement';
import DateUtils from '@lib/common/DateUtils';
import FlayAction from '@lib/services/FlayAction';
import FlayFetch, { Flay } from '@lib/services/FlayFetch';
import rankSVG from '@svg/ranks';
import './FlayRank.scss';

/** 카드마다 input 의 id·name 이 겹치지 않게 하는 인스턴스 순번 */
let instanceCount = 0;

/**
 * Custom element of Rank
 */
export default class FlayRank extends FlayPartElement {
  static readonly RANKs = [
    { rank: -1, title: `별루` },
    { rank: 0, title: '' },
    { rank: 1, title: `아쉽다` },
    { rank: 2, title: `그럭저럭` },
    { rank: 3, title: `처음보면 한번 정도 싼다` },
    { rank: 4, title: `상황따라 쌀 수 있다` },
    { rank: 5, title: `보면 무조건 싼다` },
  ];

  constructor() {
    super();

    const suffix = ++instanceCount;

    this.innerHTML = `
      <div class="rank-group">
        ${FlayRank.RANKs.map((rank) => `<input type="radio" name="rank-${suffix}" value="${rank.rank}" id="flay-rank${rank.rank}-${suffix}"><label for="flay-rank${rank.rank}-${suffix}" title="${rank.title}">${rankSVG[rank.rank + 1]}</label>`).join('')}
      </div>
      <label class="rank-label notyet"><span class="rank">0</span><small>R</small></label>
      <button type="button" class="like-btn notyet" title=""><span>Shot</span><i class="badge shot">0</i></button>
      <label class="play-label notyet" title=""><span>Play</span><i class="badge play">0</i></label>
      <label class="score-label notyet"><span>Score</span><i class="badge score">0</i></label>
    `;

    this.querySelectorAll('.rank-group input').forEach((rankRadio) =>
      rankRadio.addEventListener('change', (e) => {
        const target = e.target as HTMLInputElement;
        FlayAction.setRank(this.flay.opus, parseInt(target.value)).catch((error: unknown) => {
          console.error('Error setting rank:', error);
        });
      })
    );
    this.querySelector('.like-btn')!.addEventListener('click', () => FlayAction.setLike(this.flay.opus));
  }

  connectedCallback() {}

  /**
   *
   * @param flay
   */
  set(flay: Flay): void {
    this.setFlay(flay);

    const { opus } = flay;
    const playLabel = this.querySelector('.play-label') as HTMLLabelElement;
    const rankLabel = this.querySelector('.rank-label') as HTMLLabelElement;
    const scoreLabel = this.querySelector('.score-label') as HTMLLabelElement;
    const likeBtn = this.querySelector('.like-btn') as HTMLButtonElement;
    const likeCount = flay.video.likes?.length || 0;

    this.querySelectorAll<HTMLInputElement>('.rank-group input').forEach((input) => (input.checked = input.value === String(flay.video.rank)));

    rankLabel.classList.toggle('notyet', flay.video.rank < 1);
    rankLabel.querySelector('.rank')!.innerHTML = String(flay.video.rank);

    likeBtn.querySelector('.shot')!.innerHTML = String(likeCount);
    likeBtn.classList.toggle('notyet', likeCount === 0);
    likeBtn.title =
      [...(flay.video.likes ?? [])]
        .reverse()
        .map((like) => DateUtils.format(like, 'yyyy-MM-dd HH:mm'))
        .join(`\n`) || '';

    playLabel.querySelector('.play')!.innerHTML = String(flay.video.play);
    playLabel.classList.toggle('notyet', flay.video.play === 0);
    FlayFetch.getHistories(this.flay.opus)
      .then((histories) => {
        if (this.flay.opus !== opus) return; // 그 사이 다른 flay 로 바뀜
        playLabel.title = Array.from(histories)
          .filter((history) => history.action === 'PLAY')
          .map((history) => history.date.substring(0, 16))
          .join(`\n`);
      })
      .catch((error: unknown) => {
        console.error('Error fetching play history:', error);
      });

    !flay.archive &&
      FlayFetch.getScore(flay.opus)
        .then((score) => {
          if (this.flay.opus !== opus) return;
          scoreLabel.querySelector('.score')!.innerHTML = String(score);
          scoreLabel.classList.toggle('notyet', score === 0);
        })
        .catch((error: unknown) => {
          console.error('Error fetching score:', error);
        });
  }
}

customElements.define('flay-rank', FlayRank);
