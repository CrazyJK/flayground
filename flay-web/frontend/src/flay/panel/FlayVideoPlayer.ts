import GroundFlay from '@base/GroundFlay';
import FlayActress from '@flay/domain/part/FlayActress';
import FlayOpus from '@flay/domain/part/FlayOpus';
import FlayRank from '@flay/domain/part/FlayRank';
import FlayRelease from '@flay/domain/part/FlayRelease';
import FlayStudio from '@flay/domain/part/FlayStudio';
import FlayTag from '@flay/domain/part/FlayTag';
import FlayTitle from '@flay/domain/part/FlayTitle';
import FlayVideo from '@flay/panel/FlayVideoElement';
import { loadPlayTime } from '@flay/panel/playTimeStore';
import ApiClient from '@lib/services/ApiClient';
import FlayFetch, { Actress, BlankFlay, Flay } from '@lib/services/FlayFetch';
import RandomUtils from '@lib/common/RandomUtils';
import { addResizeListener } from '@lib/browser/windowAddEventListener';
import './FlayVideoPlayer.scss';

/** 로드·재생 상태가 바뀔 수 있는 미디어 이벤트 */
const STATE_EVENTS = ['loadeddata', 'playing', 'pause', 'waiting', 'ended', 'error'];

interface PlayerOptions {
  controls: boolean;
  volume: number;
  autoplay: boolean;
  info: boolean;
  poster: boolean;
}

/**
 * Flay Video Player implements HTMLVideoElement
 */
export class FlayVideoPlayer extends GroundFlay {
  options: PlayerOptions;
  opus: string | null = null;
  flayVideo: FlayVideo;
  flayVideoInfo: FlayVideoInfo;
  flayVideoPoster: FlayVideoPoster;
  /** 현재 영상에 대한 대기를 취소하는 컨트롤러. 다른 영상을 로드하거나 분리되면 abort 된다 */
  #loadController = new AbortController();

  static get observedAttributes() {
    return ['controls', 'volume', 'autoplay', 'info', 'poster'];
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string) {
    console.debug('attributeChangedCallback', name, oldValue, newValue);
    switch (name) {
      case 'controls':
        this.flayVideo.controls = newValue === 'true';
        break;
      case 'volume':
        this.flayVideo.volume = parseFloat(newValue);
        break;
      case 'autoplay':
        this.flayVideo.autoplay = newValue === 'true';
        break;
      case 'info':
        this.flayVideoInfo.classList.toggle('hide', newValue !== 'true');
        break;
      case 'poster':
        this.flayVideoPoster.classList.toggle('hide', newValue !== 'true');
        break;
    }
  }

  constructor(opts: Partial<PlayerOptions>) {
    super();

    this.options = {
      ...{
        controls: true,
        volume: 1,
        autoplay: false,
        info: true,
        poster: true,
      },
      ...opts,
    };

    this.flayVideo = this.appendChild(new FlayVideo());
    this.flayVideoInfo = this.appendChild(new FlayVideoInfo());
    this.flayVideoPoster = this.appendChild(new FlayVideoPoster());

    this.#setOptions();
  }

  /** 분리되었다가 다시 연결된 경우 대기 컨트롤러를 새로 만든다 */
  connectedCallback() {
    if (this.#loadController.signal.aborted) this.#loadController = new AbortController();
  }

  /** 진행 중인 로드·재생 대기를 취소한다 */
  disconnectedCallback() {
    this.#loadController.abort();
  }

  #setOptions() {
    console.log('FlayVideoPlayer #setOptions', this.options);

    this.setAttribute('controls', String(this.options.controls));
    this.setAttribute('volume', String(this.options.volume));
    this.setAttribute('autoplay', String(this.options.autoplay));
    this.setAttribute('info', String(this.options.info));
    this.setAttribute('poster', String(this.options.poster));
  }

  /**
   * flay 로드. 로딩까지 대기. 대기 중에 다른 영상을 로드하거나 분리되면 AbortError 로 거부된다
   * @param opus
   * @param flay
   * @param actress
   * @returns
   */
  load(opus: string, flay: Flay, actress: Actress[]) {
    this.classList.toggle('load', false);
    this.opus = opus;
    this.flayVideo.set(opus);
    this.#loadController.abort();
    this.#loadController = new AbortController();
    if (this.options.info) this.flayVideoInfo.set(flay, actress);
    if (this.options.poster) this.flayVideoPoster.set(flay);

    return this.#waitUntil(() => this.flayVideo.loaded, 'load').then(
      () => {
        this.classList.toggle('load', true);
        this.classList.toggle('error', false);
        return true;
      },
      (error: unknown) => {
        // 취소된 로드는 새 영상의 표시를 건드리지 않는다
        if (!isAbortError(error)) this.classList.toggle('error', true);
        throw error;
      }
    );
  }

  /**
   * 미디어 이벤트가 올 때마다 조건을 확인하여, 만족할 때까지 기다린다.
   * FlayVideo 가 같은 이벤트를 먼저 처리하므로, 오류는 FlayVideo 의 복구 시도가 모두 끝난 뒤에만 남아 있다
   * @param isDone 완료 조건
   * @param label 오류 메시지에 쓸 동작 이름
   * @returns 조건을 만족하면 이행된다. 영상 오류면 Error, 다른 영상 로드·분리로 취소되면 AbortError 로 거부된다
   */
  #waitUntil(isDone: () => boolean, label: string): Promise<void> {
    const { signal } = this.#loadController;
    const opus = this.opus;
    return new Promise((resolve, reject) => {
      const listeners = new AbortController();
      const check = () => {
        if (isDone()) resolve();
        else if (signal.aborted) reject(signal.reason as Error);
        else if (this.flayVideo.error) reject(new Error(`${label} Error: [${opus}] ${this.flayVideo.error.message}`));
        else return;
        listeners.abort();
      };
      STATE_EVENTS.forEach((type) => this.flayVideo.video.addEventListener(type, check, { signal: listeners.signal }));
      signal.addEventListener('abort', check, { signal: listeners.signal });
      check();
    });
  }

  /**
   * flay 정보 리로드
   */
  async reload() {
    if (this.options.info) {
      const opus = this.opus;
      if (opus) {
        const fullyFlay = await FlayFetch.getFullyFlay(opus);
        if (this.opus !== opus) return; // 조회하는 동안 다른 영상으로 바뀜
        if (!fullyFlay) {
          throw new Error(`Flay not found for opus: ${opus}`);
        }
        const { flay, actress } = fullyFlay;
        this.flayVideoInfo.set(flay, actress, true);
      }
    }
  }

  /**
   * playing의 상태 변화를 기다린다
   * @param isPlay
   * @returns
   */
  #wait(isPlay: boolean) {
    return this.#waitUntil(() => this.flayVideo.playing === isPlay, isPlay ? 'play' : 'pause');
  }

  /**
   * video play
   */
  async play() {
    if (!this.flayVideo.playing) {
      await this.flayVideo.play();
    }
    await this.#wait(true);
  }

  /**
   * video seek and play
   * @param seekTime
   */
  async seek(seekTime: number) {
    this.flayVideo.currentTime = seekTime;
    await this.play();
  }

  /**
   * 랜덤 타임을 플레이 하거나, 이전 플레이 타임에 이어서 플레이 한다
   *
   * [ 1 ] ---- [ seekTime ] ---- [ lastTime = totalTime - lastOffsetTime ] -- [ endTime ]
   *
   * @param lastOffsetTime 랜덤 타임 구할때, 총 플레이 시간에서 마이너스 할 초
   * @returns
   */
  async playRandomSeekOrContinuously(lastOffsetTime = 0) {
    const { signal } = this.#loadController;
    const dbFlayPlayTime = await loadPlayTime(this.opus!);
    signal.throwIfAborted(); // 조회하는 동안 바뀐 영상에 이전 영상의 위치를 적용하지 않는다

    const endTime = this.flayVideo.duration;
    const lastTime = endTime - lastOffsetTime;
    const prevTime = dbFlayPlayTime && dbFlayPlayTime.time > 0 ? dbFlayPlayTime.time : endTime + 1;
    const seekTime = lastTime < prevTime ? RandomUtils.getRandomInt(1, lastTime) : prevTime;

    await this.seek(seekTime);

    return seekTime;
  }

  /**
   * video pause
   */
  async pause() {
    if (this.flayVideo.playing) {
      this.flayVideo.pause();
    }
    await this.#wait(false);
  }

  get duration() {
    return this.flayVideo.duration;
  }

  get currentTime() {
    return this.flayVideo.currentTime;
  }

  get poster() {
    return this.flayVideo.poster;
  }

  get currentSrc() {
    return this.flayVideo.currentSrc;
  }

  get playing() {
    return this.flayVideo.playing;
  }

  get volume() {
    return this.flayVideo.volume;
  }
}

class FlayVideoInfo extends GroundFlay {
  private flayTitle: FlayTitle;
  private flayStudio: FlayStudio;
  private flayOpus: FlayOpus;
  private flayActress: FlayActress;
  private flayRelease: FlayRelease;
  private flayRank: FlayRank;
  private flayTag: FlayTag;

  constructor() {
    super();

    const header = this.appendChild(document.createElement('div'));
    const footer = this.appendChild(document.createElement('div'));
    header.classList.add('header');
    footer.classList.add('footer');

    this.flayTitle = header.appendChild(new FlayTitle());
    this.flayStudio = footer.appendChild(new FlayStudio());
    this.flayOpus = footer.appendChild(new FlayOpus());
    this.flayActress = footer.appendChild(new FlayActress());
    this.flayRelease = footer.appendChild(new FlayRelease());
    this.flayRank = footer.appendChild(new FlayRank());
    this.flayTag = footer.appendChild(new FlayTag());

    this.flayTitle.setCard();
    this.flayStudio.setCard();
    this.flayOpus.setCard();
    this.flayActress.setCard();
    this.flayRelease.setCard();
    this.flayRank.setCard();
    this.flayTag.setCard();
  }

  set(flay: Flay, actress: Actress[], reload = false) {
    this.flayStudio.set(flay);
    this.flayOpus.set(flay);
    this.flayTitle.set(flay);
    this.flayActress.set(flay, actress);
    this.flayRelease.set(flay);
    this.flayRank.set(flay);
    this.flayTag.set(flay, reload);
  }
}

class FlayVideoPoster extends GroundFlay {
  set(flay: Flay) {
    this.style.backgroundImage = `url(${ApiClient.buildUrl(`/static/cover/${flay.opus}`)})`;
  }
}

customElements.define('flay-video-player', FlayVideoPlayer);
customElements.define('flay-video-info', FlayVideoInfo);
customElements.define('flay-video-poster', FlayVideoPoster);

/**
 * 다른 영상 로드·일시정지·분리로 취소된 것인지 확인한다
 * @param error 거부 사유
 * @returns 취소이면 true
 */
const isAbortError = (error: unknown): boolean => error instanceof DOMException && error.name === 'AbortError';

let prevOpus: string | null = null;

/**
 * 현재 창에 플레이어를 레이어로 띄운다
 * @param opus
 */
export const playInLayer = async (opus: string) => {
  const dispatchPlayEvent = (isPlay: boolean) => document.dispatchEvent(new CustomEvent('videoPlayer', { composed: true, bubbles: true, detail: { isPlay: isPlay } }));
  const setPlayerPosition = () => {
    const flayCoverRect = document.querySelector('flay-page flay-cover')?.getBoundingClientRect();
    if (flayCoverRect) {
      const { top, left, width, height } = flayCoverRect;
      const article = layer!.querySelector('article');
      if (article) {
        article.style.cssText = `position: fixed; top: ${top}px; left: ${left}px; width: ${width}px; height: ${height}px;`;
      }
    }
  };

  console.log('playInLayer', opus, prevOpus);

  let layer = document.querySelector('#playInLayer');
  if (layer === null) {
    layer = document.body.appendChild(document.createElement('div'));
    layer.id = 'playInLayer';
    layer.appendChild(document.createElement('article')).appendChild(new FlayVideoPlayer({ info: false, poster: false, volume: 0.05 }));
    layer.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      console.debug('layer click', target.tagName);
      if (target.tagName !== 'FLAY-VIDEO-PLAYER') {
        layer!.classList.add('hide');
        void videoPlayer.pause();
        dispatchPlayEvent(false);
      }
    });
    addResizeListener(() => setPlayerPosition());
  }

  setPlayerPosition();

  layer.classList.remove('hide');

  const videoPlayer = layer.querySelector('flay-video-player') as FlayVideoPlayer;
  try {
    if (prevOpus !== opus) {
      prevOpus = null; // 로드가 끝나기 전에 이전 opus 를 다시 열면 새로 로드하도록 비운다
      await videoPlayer.load(opus, BlankFlay, [] as Actress[]);
      await videoPlayer.playRandomSeekOrContinuously();
    } else {
      await videoPlayer.play();
    }
  } catch (error) {
    if (isAbortError(error)) return;
    throw error;
  }
  dispatchPlayEvent(true);

  prevOpus = opus;
};
