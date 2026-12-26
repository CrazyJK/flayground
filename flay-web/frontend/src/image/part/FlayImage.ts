import GroundImage from '@base/GroundImage';
import ApiClient from '@lib/services/ApiClient';
import DateUtils from '@lib/common/DateUtils';
import FileUtils from '@lib/media/FileUtils';
import FlayFetch, { ImageDomain } from '@lib/services/FlayFetch';
import './FlayImage.scss';

export interface FlayImageOptions {
  magnifier: boolean;
}

/**
 * 이미지 확대 돋보기 기능을 제공하는 커스텀 이미지 엘리먼트
 * - 마우스 호버 시 돋보기 표시
 * - 이미지가 원본보다 클 때 자동 비활성화
 * - 성능 최적화된 requestAnimationFrame 기반 애니메이션
 */
export default class FlayImage extends GroundImage {
  #image: HTMLImageElement;
  #magnifier: HTMLDivElement | null = null;
  #magnifierSize: number = 300;
  #zoomLevel: number = 2;
  #rafId: number | null = null;
  #isEnlarged: boolean = false;
  #lastCheckTime: number = 0;
  #abortController: AbortController | null = null; // 돋보기 리스너 해제용
  #loadSequence: number = 0; // 정보 요청 순번. 늦게 온 응답을 버리는 데 사용
  #opts: FlayImageOptions = {
    magnifier: true,
  };

  constructor(options: Partial<FlayImageOptions> = {}) {
    super();

    this.#image = this.appendChild(document.createElement('img'));
    this.#opts = { ...this.#opts, ...options };
  }

  static get observedAttributes(): string[] {
    return ['data-idx'];
  }

  attributeChangedCallback(name: string, _: string | null, newValue: string | null): void {
    if (name !== 'data-idx') return;

    this.#image.src = ApiClient.buildUrl('/static/image/' + newValue);
    this.#loadInfo();
    this.#updateMagnifierImage();
  }

  connectedCallback(): void {
    if (this.#opts.magnifier) {
      this.#initMagnifier();
    }
  }

  disconnectedCallback(): void {
    // requestAnimationFrame 취소
    if (this.#rafId) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }

    // 돋보기 요소 정리
    if (this.#magnifier && this.#magnifier.parentElement) {
      this.#magnifier.parentElement.removeChild(this.#magnifier);
      this.#magnifier = null;
    }

    // 돋보기 이벤트 리스너 제거
    this.#abortController?.abort();
    this.#abortController = null;
  }

  #loadInfo(): void {
    const sequence = ++this.#loadSequence;
    const idx = this.dataset.idx ? parseInt(this.dataset.idx, 10) : -1;
    if (idx < 0) {
      this.removeAttribute('alt');
      return;
    }

    void this.#image
      .decode()
      .then(() => {
        FlayFetch.getImage(idx)
          .then((domain) => {
            if (sequence !== this.#loadSequence) return;
            if (domain === null) {
              this.removeAttribute('alt');
              return;
            }
            domain['width'] = this.#image.naturalWidth;
            domain['height'] = this.#image.naturalHeight;

            this.dataset.name = domain.name;
            this.dataset.path = domain.path;
            this.dataset.file = domain.file;
            this.dataset.fileSize = FileUtils.prettySize(domain.length).join('');
            this.dataset.modified = DateUtils.format(domain.modified, 'yyyy-MM-dd');
            this.dataset.width = String(domain.width);
            this.dataset.height = String(domain.height);
            this.#image.alt = `※ Idx: ${domain.idx}\n※ Path: ${domain.path}\n※ Name: ${domain.name}\n※ Size: ${domain.width} x ${domain.height}`;

            this.dispatchEvent(new CustomEvent<{ info: ImageDomain }>('loaded', { detail: { info: domain } }));
          })
          .catch((error: unknown) => {
            if (sequence !== this.#loadSequence) return;
            console.error('Error loading image info:', error);
            this.removeAttribute('alt');
          });
      })
      .catch((error: unknown) => {
        if (sequence !== this.#loadSequence) return; // 그림이 바뀌어 취소된 decode
        console.error('Error loading image info:', error);
        this.removeAttribute('alt');
      });
  }

  #initMagnifier(): void {
    this.style.position = 'relative';

    this.#abortController = new AbortController();
    const { signal } = this.#abortController;

    this.addEventListener('mouseenter', this.#handleMouseEnter.bind(this), { signal });
    this.addEventListener('mouseleave', this.#hideMagnifier.bind(this), { signal });
    this.addEventListener('mousemove', this.#handleMouseMove.bind(this), { signal });
    window.addEventListener('resize', this.#handleResize.bind(this), { signal });
  }

  #handleMouseMove(e: MouseEvent): void {
    // requestAnimationFrame으로 성능 최적화
    if (this.#rafId) {
      cancelAnimationFrame(this.#rafId);
    }

    this.#rafId = requestAnimationFrame(() => {
      this.#updateMagnifier(e);
      this.#rafId = null;
    });
  }

  #handleMouseEnter(): void {
    // 크기 체크를 캐시하여 성능 개선
    this.#updateEnlargedState();
    if (this.#isEnlarged) {
      return;
    }
    this.#showMagnifier();
  }

  #updateEnlargedState(): void {
    const now = performance.now();
    // 100ms마다만 크기 체크 (성능 최적화)
    if (now - this.#lastCheckTime > 100) {
      this.#isEnlarged = this.offsetWidth > this.#image.naturalWidth || this.offsetHeight > this.#image.naturalHeight;
      this.#lastCheckTime = now;
    }
  }

  #isImageEnlarged(): boolean {
    this.#updateEnlargedState();
    return this.#isEnlarged;
  }

  #handleResize(): void {
    // 리사이즈 시 이미지가 확대되었다면 돋보기 숨기기
    if (this.#isImageEnlarged() && this.#magnifier) {
      this.#hideMagnifier();
    }
  }

  #showMagnifier(): void {
    if (!this.#magnifier) {
      this.#createMagnifier();
    }
    if (this.#magnifier) {
      this.#magnifier.style.display = 'block';
    }
    this.style.cursor = 'none';
  }

  #hideMagnifier(): void {
    if (this.#magnifier) {
      this.#magnifier.style.display = 'none';
      this.style.cursor = 'initial'; // 기본 커서로 되돌리기
    }
  }

  #createMagnifier(): void {
    this.#magnifier = document.createElement('div');
    this.#magnifier.style.cssText = `
      position: absolute;
      width: ${this.#magnifierSize}px;
      height: ${this.#magnifierSize}px;
      border: 3px solid var(--dominated-color);
      border-radius: 50%;
      background-repeat: no-repeat;
      background-image: url('${this.#image.src}');
      box-shadow: 0 0 10px var(--dominated-color);
      pointer-events: none;
      z-index: 1000;
      display: none;
    `;

    // 이미지의 부모 요소에 추가 (relative positioning을 위해)
    const parent = this.parentElement ?? document.body;
    parent.appendChild(this.#magnifier);
  }

  #updateMagnifier(e: MouseEvent): void {
    if (!this.#magnifier) return;

    // 이미지가 원본보다 크게 표시되고 있으면 돋보기 숨기기
    if (this.#isImageEnlarged()) {
      this.#hideMagnifier();
      return;
    }

    const rect = this.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // 돋보기 위치 설정 (마우스 위치를 중심으로)
    const magnifierX = e.clientX - this.#magnifierSize / 2;
    const magnifierY = e.clientY - this.#magnifierSize / 2;

    // 배경 이미지 위치 및 크기 설정 (확대 효과)
    const bgX = -x * this.#zoomLevel + this.#magnifierSize / 2;
    const bgY = -y * this.#zoomLevel + this.#magnifierSize / 2;
    const bgSize = `${this.offsetWidth * this.#zoomLevel}px ${this.offsetHeight * this.#zoomLevel}px`;

    // CSS 변경을 한 번에 배치 처리 (성능 최적화)
    this.#magnifier.style.cssText += `
      left: ${magnifierX}px;
      top: ${magnifierY}px;
      background-position: ${bgX}px ${bgY}px;
      background-size: ${bgSize};
    `;
  }

  #updateMagnifierImage(): void {
    // 돋보기가 존재하고 src가 있을 때만 업데이트
    if (this.#magnifier && this.#image.src) {
      this.#magnifier.style.backgroundImage = `url('${this.#image.src}')`;
    }
  }
}

customElements.define('flay-image', FlayImage);
