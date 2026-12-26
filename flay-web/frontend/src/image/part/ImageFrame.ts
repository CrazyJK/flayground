import GroundImage from '@base/GroundImage';
import { ColorFrequency, getDominatedColors } from '@lib/media/dominatedColor';
import FlayFetch, { ImageData } from '@lib/services/FlayFetch';
import './ImageFrame.scss';

export default class ImageFrame extends GroundImage {
  img!: HTMLImageElement;
  info?: { idx: number; name: string; path: string; modified: Date; width: number; height: number; colors: ColorFrequency[] };
  private sequence: number = 0; // set 호출 순번. 늦게 온 응답을 버리는 데 사용

  connectedCallback() {
    this.innerHTML = `
      <img>
      <div class="info">
        <label id="imgIdx"></label>
        <label id="imgName"></label>
      </div>
    `;

    this.img = this.querySelector('img')!;
  }

  async set(imageIdx: number): Promise<void> {
    const sequence = ++this.sequence;
    const { name, path, modified, imageBlob }: ImageData = await FlayFetch.getStaticImage(imageIdx);
    if (sequence !== this.sequence) return;

    URL.revokeObjectURL(this.img.src);
    this.img.src = URL.createObjectURL(imageBlob);
    await this.img.decode().catch((error: unknown) => {
      // 뒤의 호출이 그림을 바꾸면 decode 가 실패하므로 그 경우는 무시
      if (sequence === this.sequence) throw error;
    });
    if (sequence !== this.sequence) return;

    const colors = await getDominatedColors(this.img, { scale: 0.2, offset: 16, limit: 5 });
    if (sequence !== this.sequence) return;
    // 무채색 그림은 대표색이 없어 그림자를 지움
    this.img.style.boxShadow = colors[0] ? `0.25rem 0.5rem 2rem 0 rgba(${colors[0].rgba.join(',')})` : '';
    this.querySelector('#imgIdx')!.innerHTML = '#' + imageIdx;
    this.querySelector('#imgName')!.innerHTML = name;

    this.info = { idx: imageIdx, name: name, path: path, modified: modified, width: this.img.naturalWidth, height: this.img.naturalHeight, colors: colors };
    console.debug(imageIdx, 'info', this.info);
  }
}

customElements.define('image-frame', ImageFrame);
