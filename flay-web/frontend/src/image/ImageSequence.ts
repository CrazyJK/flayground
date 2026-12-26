import GroundImage from '@base/GroundImage';
import FlayImage from '@image/part/FlayImage';
import FlayFetch from '@lib/services/FlayFetch';
import RandomUtils from '@lib/common/RandomUtils';
import { addResizeListener } from '@lib/browser/windowAddEventListener';
import './ImageSequence.scss';

export class ImageSequence extends GroundImage {
  private header: HTMLDivElement;
  private footer: HTMLDivElement;
  private imageLength: number = 0;
  private startIndex: number = 0;
  private offset: number = 0;
  private generation: number = 0; // 반복 루프의 세대 번호. 값이 바뀌면 이전 루프는 종료
  private removeResizeListener: (() => void) | null = null;

  constructor() {
    super();

    this.innerHTML = `
      <header></header>
      <main></main>
      <footer></footer>
    `;

    this.header = this.querySelector('header') as HTMLDivElement;
    this.footer = this.querySelector('footer') as HTMLDivElement;
  }

  connectedCallback(): void {
    void this.start();
    this.removeResizeListener = addResizeListener(() => void this.start());
  }

  disconnectedCallback(): void {
    // 정리 작업: 이미지 요소들의 메모리 정리
    this.generation++; // 무한 루프 중지
    this.cleanupImages();
    this.removeResizeListener?.();
    this.removeResizeListener = null;
  }

  async start(): Promise<void> {
    const generation = ++this.generation;
    const imageLength = await FlayFetch.getImageSize();
    if (generation !== this.generation) return;

    this.imageLength = imageLength;
    this.startIndex = RandomUtils.getRandomInt(0, this.imageLength);
    this.offset = 0;

    await this.addImage(generation);
    if (generation !== this.generation) return;
    await this.changeImage(generation);
  }

  private getImage(index: number): FlayImage {
    const img = new FlayImage({ magnifier: false });
    img.dataset.idx = index.toString();
    return img;
  }

  private imageAnimate(image: FlayImage, toggle: boolean, duration: number = 1000): Promise<void> {
    const hideOpacity = 0.25;
    const keyframes = toggle ? [{ opacity: hideOpacity }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: hideOpacity }];

    return new Promise((resolve) => {
      const animation = image.animate(keyframes, {
        duration,
        easing: 'ease-in-out',
        fill: 'forwards', // 애니메이션 완료 후 최종 상태 유지
      });

      animation.onfinish = () => resolve();
      animation.oncancel = () => resolve(); // 애니메이션이 취소되어도 resolve
    });
  }

  private cleanupImages(): void {
    // 기존 이미지 요소들 정리
    this.header.innerHTML = '';
    this.footer.innerHTML = '';
  }

  private getValidIndex(index: number): number {
    // 인덱스를 유효 범위로 정규화 (모듈로 연산 사용)
    return ((index % this.imageLength) + this.imageLength) % this.imageLength;
  }

  private async addImage(generation: number): Promise<void> {
    // 기존 이미지들 정리 (메모리 누수 방지)
    this.cleanupImages();

    let showCondition = true;
    do {
      // 인덱스 계산 최적화
      const headerIndex = this.getValidIndex(this.startIndex - this.offset);
      const footerIndex = this.getValidIndex(this.startIndex + this.offset);

      const imageOfHeader = this.getImage(headerIndex);
      const imageOfFooter = this.getImage(footerIndex);
      this.header.prepend(imageOfHeader);
      this.footer.append(imageOfFooter);

      await Promise.all([this.imageAnimate(imageOfHeader, true), this.imageAnimate(imageOfFooter, true)]);
      if (generation !== this.generation) return;

      const { right } = imageOfFooter.getBoundingClientRect();
      showCondition = this.clientWidth > right;

      this.offset++;
    } while (showCondition);
  }

  private async changeImage(generation: number): Promise<void> {
    const headerImages = Array.from(this.querySelectorAll('header > flay-image'));
    const footerImages = Array.from(this.querySelectorAll('footer > flay-image'));
    const columnCount = footerImages.length;
    let columnIndex = 0;

    const loopCondition = columnCount > 0;
    do {
      if (generation !== this.generation) return; // 새 루프가 시작됐거나 분리되면 중지

      const index = columnIndex++ % columnCount;
      const backIndex = columnCount - index - 1;

      const imageOfHeader = headerImages[backIndex] as FlayImage;
      const imageOfFooter = footerImages[index] as FlayImage;

      imageOfHeader.classList.add('current');
      imageOfFooter.classList.add('current');

      await Promise.all([this.imageAnimate(imageOfHeader, false, 300), this.imageAnimate(imageOfFooter, false, 300)]);
      if (generation !== this.generation) return;
      imageOfHeader.dataset.idx = this.getValidIndex(this.startIndex - this.offset).toString();
      imageOfFooter.dataset.idx = this.getValidIndex(this.startIndex + this.offset).toString();
      await Promise.all([this.imageAnimate(imageOfHeader, true, 700), this.imageAnimate(imageOfFooter, true, 700)]);

      imageOfHeader.classList.remove('current');
      imageOfFooter.classList.remove('current');

      await new Promise((resolve) => setTimeout(resolve, 1000)); // 1000ms 대기
      if (generation !== this.generation) return;
      this.offset++;

      // offset이 너무 커지면 리셋 (메모리 효율성)
      if (this.offset >= this.imageLength) {
        this.offset = 0;
        this.startIndex = RandomUtils.getRandomInt(0, this.imageLength);
      }
    } while (loopCondition);
  }
}

customElements.define('image-sequence', ImageSequence);
