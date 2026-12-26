import GroundFlay from '@base/GroundFlay';
import FlayActress from '@flay/domain/part/FlayActress';
import FlayComment from '@flay/domain/part/FlayComment';
import FlayCover from '@flay/domain/part/FlayCover';
import FlayFiles from '@flay/domain/part/FlayFiles';
import FlayOpus from '@flay/domain/part/FlayOpus';
import FlayRank from '@flay/domain/part/FlayRank';
import FlayRelease from '@flay/domain/part/FlayRelease';
import FlayStudio from '@flay/domain/part/FlayStudio';
import FlayTag from '@flay/domain/part/FlayTag';
import FlayTitle from '@flay/domain/part/FlayTitle';
import FlayFetch, { Actress, BlankFlay, Flay, FullyFlay } from '@lib/services/FlayFetch';
import { addResizeListener } from '@lib/browser/windowAddEventListener';
import './FlayCard.scss';

/**
 * Custom element of Card
 */
export default class FlayCard extends GroundFlay {
  opus: string = '';
  flay: Flay = BlankFlay;
  actress: Actress[] = [];
  excludes: string[] = [];

  flayCover: FlayCover;
  flayInfo: HTMLElement;
  flayTitle: FlayTitle;
  flayStudio: FlayStudio;
  flayOpus: FlayOpus;
  flayComment: FlayComment;
  flayActress: FlayActress;
  flayFiles: FlayFiles;
  flayRank: FlayRank;
  flayRelease: FlayRelease;
  flayTag: FlayTag;

  /** set() 호출 순번. 늦게 끝난 이전 호출을 버리는 데 쓴다 */
  #requestSeq = 0;
  #removeResizeListener: (() => void) | null = null;

  constructor(options?: { excludes?: string[] }) {
    super();

    if (options?.excludes) {
      this.excludes = options.excludes;
    } else {
      this.excludes = [];
    }

    this.flayCover = this.appendChild(new FlayCover().setCard());
    this.flayInfo = this.appendChild(document.createElement('div'));
    this.flayInfo.classList.add('flay-info');

    this.flayTitle = this.flayInfo.appendChild(new FlayTitle().setCard());
    this.flayStudio = this.flayInfo.appendChild(new FlayStudio().setCard());
    this.flayOpus = this.flayInfo.appendChild(new FlayOpus().setCard());
    this.flayComment = this.flayInfo.appendChild(new FlayComment().setCard());
    this.flayActress = this.flayInfo.appendChild(new FlayActress().setCard());
    this.flayFiles = this.flayInfo.appendChild(new FlayFiles().setCard());
    this.flayRank = this.flayInfo.appendChild(new FlayRank().setCard());
    this.flayRelease = this.flayInfo.appendChild(new FlayRelease().setCard());
    this.flayTag = this.flayInfo.appendChild(new FlayTag().setCard());

    this.#resize();
  }

  connectedCallback() {
    this.#removeResizeListener = addResizeListener(() => this.#resize());
  }

  disconnectedCallback() {
    this.#removeResizeListener?.();
  }

  #resize() {
    const domRect = this.getBoundingClientRect();
    this.flayInfo.classList.toggle('small', domRect.width <= 400);

    this.flayCover.resize(domRect);
    this.flayTitle.resize(domRect);
    this.flayStudio.resize(domRect);
    this.flayOpus.resize(domRect);
    this.flayComment.resize(domRect);
    this.flayActress.resize(domRect);
    this.flayFiles.resize(domRect);
    this.flayRank.resize(domRect);
    this.flayRelease.resize(domRect);
    this.flayTag.resize(domRect);
  }

  /**
   * reload data
   */
  async reload() {
    return await this.set(this.opus);
  }

  /**
   *
   * @param opus
   * @param fullyFlay
   * @returns
   */
  async set(opus: string, fullyFlay?: FullyFlay) {
    const seq = ++this.#requestSeq;
    if (!opus) {
      this.style.display = 'none';
      return;
    }

    this.opus = opus;
    this.setAttribute('opus', opus);

    // if empty object
    if (!fullyFlay) {
      fullyFlay = (await FlayFetch.getFullyFlay(opus)) ?? undefined;
      if (seq !== this.#requestSeq) return fullyFlay; // 그 사이 새 요청이 들어와 화면에 반영하지 않는다
      if (!fullyFlay) {
        this.notfound(opus);
        return;
      }
    }
    this.#render(fullyFlay);

    return fullyFlay;
  }

  #render(fullyFlay: FullyFlay) {
    const { actress, flay } = fullyFlay;
    this.flay = flay;
    this.actress = actress;

    this.setAttribute('rank', String(flay.video.rank));
    // 카드를 다시 채우는 경우에 대비해 이전 flay 의 상태를 덮어쓴다
    this.flayInfo.classList.remove('notfound');
    if (flay.archive) {
      this.setAttribute('archive', 'true');
    } else {
      this.removeAttribute('archive');
    }
    this.classList.toggle('archive', flay.archive);
    this.classList.toggle('shot', flay.video.likes?.length > 0);

    const coverExclude = this.excludes.includes('FlayCover');
    const studioExclude = this.excludes.includes('FlayStudio');
    const opusExclude = this.excludes.includes('FlayOpus');
    const titleExclude = this.excludes.includes('FlayTitle');
    const commentExclude = this.excludes.includes('FlayComment');
    const actressExclude = this.excludes.includes('FlayActress');
    const releaseExclude = this.excludes.includes('FlayRelease');
    const filesExclude = this.excludes.includes('FlayFiles');
    const rankExclude = this.excludes.includes('FlayRank');
    const tagExclude = this.excludes.includes('FlayTag');

    if (!coverExclude) this.flayCover.set(flay);
    if (!studioExclude) this.flayStudio.set(flay);
    if (!opusExclude) this.flayOpus.set(flay);
    if (!titleExclude) this.flayTitle.set(flay);
    if (!commentExclude) this.flayComment.set(flay);
    if (!actressExclude) this.flayActress.set(flay, actress);
    if (!releaseExclude) this.flayRelease.set(flay);
    if (!filesExclude) this.flayFiles.set(flay);
    if (!rankExclude) this.flayRank.set(flay);
    if (!tagExclude) this.flayTag.set(flay);

    this.flayCover.classList.toggle('hide', coverExclude);
    this.flayStudio.classList.toggle('hide', studioExclude);
    this.flayOpus.classList.toggle('hide', opusExclude);
    this.flayTitle.classList.toggle('hide', titleExclude);
    this.flayComment.classList.toggle('hide', commentExclude);
    this.flayActress.classList.toggle('hide', actressExclude);
    this.flayRelease.classList.toggle('hide', releaseExclude);
    this.flayFiles.classList.toggle('hide', filesExclude);
    this.flayRank.classList.toggle('hide', rankExclude);
    this.flayTag.classList.toggle('hide', tagExclude);
  }

  getFlay() {
    return this.flay;
  }

  getActress() {
    return this.actress;
  }

  notfound(opus: string) {
    this.removeAttribute('rank');
    this.removeAttribute('archive');
    this.classList.remove('archive', 'shot');
    this.flayInfo.classList.add('notfound');

    const notFoundFlay: Flay = {
      studio: '',
      opus: opus,
      title: '',
      actressList: [],
      release: '',
      score: 0,
      actressPoint: 0,
      studioPoint: 0,
      archive: false,
      video: BlankFlay.video,
      files: BlankFlay.files,
      length: 0,
      lastModified: 0,
    };

    this.flayOpus.set(notFoundFlay);
    console.warn('notfound ' + opus);
  }
}

customElements.define('flay-card', FlayCard);
