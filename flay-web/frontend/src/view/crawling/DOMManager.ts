import { CONFIG } from './config';

/**
 * DOM 요소 관리 및 유틸리티 클래스
 */
export default class DOMManager {
  private elementCache = new Map<string, HTMLElement>();

  /**
   * 요소를 캐시하여 반복적인 DOM 쿼리를 최적화
   */
  getElement<T extends HTMLElement>(selector: string): T | null {
    if (!this.elementCache.has(selector)) {
      const element = document.querySelector(selector) as T;
      if (element) {
        this.elementCache.set(selector, element);
      }
      return element;
    }
    return this.elementCache.get(selector) as T;
  }

  /**
   * 안전한 텍스트 추출
   */
  getText(element: HTMLElement | null): string {
    return element?.textContent?.trim() ?? '';
  }

  /**
   * 안전한 href 속성 추출
   */
  getHref(element: HTMLElement | null): string {
    return element?.getAttribute('href') ?? '';
  }

  /**
   * 요소 애니메이션
   */
  animate(element: HTMLElement | null, keyframes: Keyframe[], options: KeyframeAnimationOptions): void {
    element?.animate(keyframes, options);
  }

  /**
   * 클립보드 복사
   */
  async copyToClipboard(text: string, targetElement?: HTMLElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      if (targetElement) {
        this.animate(targetElement, [{ transform: 'scale(1.25)' }, { transform: 'none' }], { duration: CONFIG.ANIMATION_DURATION, iterations: 1 });
      }
    } catch (error) {
      console.error('클립보드 복사 실패:', error);
    }
  }
}
