import { CONFIG } from './config';
import type { ActressItem, VideoInfo } from './types';

/**
 * 캐시 관리 클래스
 */
export default class CacheManager {
  private videoCache = new Map<string, VideoInfo>();
  private actressCache = new Map<string, ActressItem[]>();
  private recordCache = new Map<string, { date: number } | null>();

  /**
   * 비디오 캐시 관리
   */
  getVideo(opus: string): VideoInfo | null {
    return this.videoCache.get(opus) ?? null;
  }

  setVideo(opus: string, video: VideoInfo): void {
    this.videoCache.set(opus, video);
    this.#limitCacheSize(this.videoCache);
  }

  /**
   * 배우 캐시 관리
   */
  getActress(name: string): ActressItem[] {
    return this.actressCache.get(name) ?? [];
  }

  setActress(name: string, actress: ActressItem[]): void {
    this.actressCache.set(name, actress);
    this.#limitCacheSize(this.actressCache);
  }

  /**
   * 레코드 캐시 관리
   */
  getRecord(opus: string): { date: number } | null {
    return this.recordCache.get(opus) ?? null;
  }

  setRecord(opus: string, record: { date: number } | null): void {
    this.recordCache.set(opus, record);
    this.#limitCacheSize(this.recordCache);
  }

  /**
   * 캐시 크기 제한
   */
  #limitCacheSize<T>(cache: Map<string, T>): void {
    if (cache.size > CONFIG.CACHE_SIZE_LIMIT) {
      const firstKey = cache.keys().next().value;
      if (firstKey) {
        cache.delete(firstKey);
      }
    }
  }

  /**
   * 모든 캐시 정리
   */
  clearAll(): void {
    this.videoCache.clear();
    this.actressCache.clear();
    this.recordCache.clear();
  }
}
