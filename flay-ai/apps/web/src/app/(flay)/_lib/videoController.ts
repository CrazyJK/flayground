import { coverUrl, movieUrl } from "./client";
import { randomInt } from "./format";
import { loadPlayTime, savePlayTime } from "./playTime";

const SAVE_INTERVAL_MS = 5000;
/** 첫 파일을 재생할 수 없을 때 이어서 시도할 파일 수 */
const MAX_FALLBACK = 2;

/** 다른 영상으로 바뀌어 그만둔 작업인지 */
export const isAborted = (error: unknown): boolean =>
  error instanceof DOMException && error.name === "AbortError";

/** `<video>` 하나로 작품을 재생하고 본 위치를 기록한다 */
export class VideoController {
  /** 불러온 품번 */
  opus = "";
  playing = false;
  #abort = new AbortController();
  #savedAt = 0;

  /**
   * @param video 재생할 요소
   * @param onPlayChange 재생을 시작하거나 멈출 때 부를 함수
   */
  constructor(
    readonly video: HTMLVideoElement,
    readonly onPlayChange: (playing: boolean) => void = () => {}
  ) {}

  /**
   * 영상 요소의 이벤트를 듣기 시작한다.
   * @returns 그만두는 함수. 본 위치를 저장하고 서버 연결도 끊는다
   */
  attach(): () => void {
    const abort = new AbortController();
    const on = (type: string, listener: () => void) =>
      this.video.addEventListener(type, listener, { signal: abort.signal });
    on("playing", () => this.#setPlaying(true));
    on("waiting", () => this.#setPlaying(false));
    on("pause", () => {
      this.#setPlaying(false);
      this.#save(true);
    });
    on("ended", () => {
      this.#setPlaying(false);
      this.#save(true);
    });
    on("seeking", () => this.#save(true));
    on("timeupdate", () => {
      if (this.playing) this.#save(false);
    });
    return () => {
      abort.abort();
      this.unload();
    };
  }

  /** 영상을 내려놓는다 */
  unload(): void {
    this.#save(true);
    this.#abort.abort();
    this.#setPlaying(false);
    this.opus = "";
    this.video.removeAttribute("src");
    this.video.load();
  }

  /**
   * 작품을 불러와 재생할 수 있을 때까지 기다린다. 첫 파일이 안 되면 다음 파일을 시도한다.
   * 그 사이 다른 작품을 부르면 AbortError 를 던진다.
   */
  async load(opus: string): Promise<void> {
    this.#save(true);
    this.#abort.abort();
    const { signal } = (this.#abort = new AbortController());
    this.opus = opus;
    this.#setPlaying(false);
    this.video.poster = coverUrl(opus);
    for (let index = 0; ; index++) {
      this.video.src = movieUrl(opus, index);
      this.video.load();
      try {
        await this.#loaded(signal);
        return;
      } catch (error) {
        if (signal.aborted || index === MAX_FALLBACK) throw error;
      }
    }
  }

  async play(): Promise<void> {
    await this.video.play();
  }

  pause(): void {
    this.video.pause();
  }

  /** 정한 자리(초)부터 재생 */
  async seek(seconds: number): Promise<void> {
    this.video.currentTime = seconds;
    await this.play();
  }

  /**
   * 전에 보던 자리부터, 본 적이 없거나 거의 끝까지 봤으면 아무 자리부터 재생한다.
   * @param tail 끝에서 이만큼(초)은 다 본 것으로 친다
   * @returns 재생을 시작한 자리(초)
   */
  async playFromLastOrRandom(tail = 0): Promise<number> {
    const { signal } = this.#abort;
    const record = await loadPlayTime(this.opus);
    signal.throwIfAborted();
    const end = this.video.duration - tail;
    const seconds =
      record && record.time > 0 && record.time <= end ? record.time : randomInt(1, end);
    await this.seek(seconds);
    return seconds;
  }

  #loaded(signal: AbortSignal): Promise<void> {
    const { video, opus } = this;
    return new Promise((resolve, reject) => {
      const listeners = new AbortController();
      const settle = (finish: () => void) => () => {
        listeners.abort();
        finish();
      };
      const options = { signal: listeners.signal };
      video.addEventListener("loadeddata", settle(resolve), options);
      video.addEventListener(
        "error",
        settle(() =>
          reject(new Error(`[${opus}] ${video.error?.message ?? "영상을 열 수 없습니다"}`))
        ),
        options
      );
      signal.addEventListener(
        "abort",
        settle(() => reject(signal.reason)),
        options
      );
    });
  }

  #setPlaying(playing: boolean) {
    if (this.playing === playing) return;
    this.playing = playing;
    this.onPlayChange(playing);
  }

  #save(force: boolean) {
    const { currentTime, duration } = this.video;
    if (!this.opus || !(currentTime > 0) || !duration) return;
    if (!force && Date.now() - this.#savedAt < SAVE_INTERVAL_MS) return;
    this.#savedAt = Date.now();
    savePlayTime(this.opus, currentTime, duration);
  }
}
