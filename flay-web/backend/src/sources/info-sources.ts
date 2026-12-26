import path from 'path';
import { config } from '../config';
import { Actress, createActress } from '../domain/actress';
import { Studio, createStudio } from '../domain/studio';
import { Tag, createTag } from '../domain/tag';
import { TagGroup, createTagGroup } from '../domain/tag-group';
import { Video, createVideo } from '../domain/video';
import { InfoSource } from './info-source';

/** 정보 파일 이름 상수 (Ground.InfoFilename 대응) */
const INFO_FILENAMES = {
  VIDEO: 'video.json',
  ACTRESS: 'actress.json',
  TAG: 'tag.json',
  STUDIO: 'studio.json',
  TAG_GROUP: 'tagGroup.json',
};

/** Video 정보 소스 */
export const videoInfoSource = new InfoSource<Video, string>(
  path.join(config.flay.infoPath, INFO_FILENAMES.VIDEO),
  (v) => v.opus,
  createVideo,
  (v) => {
    v.lastModified = Date.now();
  }
);

/** Actress 정보 소스 */
export const actressInfoSource = new InfoSource<Actress, string>(
  path.join(config.flay.infoPath, INFO_FILENAMES.ACTRESS),
  (a) => a.name,
  createActress,
  (a) => {
    a.lastModified = Date.now();
  }
);

/** Tag 정보 소스 */
export const tagInfoSource = new InfoSource<Tag, number>(
  path.join(config.flay.infoPath, INFO_FILENAMES.TAG),
  (t) => t.id,
  createTag,
  (t) => {
    t.lastModified = Date.now();
  }
);

/** Studio 정보 소스 */
export const studioInfoSource = new InfoSource<Studio, string>(
  path.join(config.flay.infoPath, INFO_FILENAMES.STUDIO),
  (s) => s.name,
  createStudio,
  (s) => {
    s.lastModified = Date.now();
  }
);

/** TagGroup 정보 소스 */
export const tagGroupInfoSource = new InfoSource<TagGroup, string>(
  path.join(config.flay.infoPath, INFO_FILENAMES.TAG_GROUP),
  (tg) => tg.id,
  createTagGroup,
  (tg) => {
    tg.lastModified = Date.now();
  }
);

/**
 * 로드한 목록에서 같은 값이 둘 이상인 항목을 경고하는 콜백을 만든다.
 * @param label 로그에 붙일 정보 종류
 * @param field 중복을 확인할 필드 이름
 * @returns InfoSource.load 에 넘길 콜백
 */
function warnDuplicated<F extends string>(label: string, field: F): (list: Record<F, string>[]) => void {
  return (list) => {
    const counts = new Map<string, number>();
    for (const item of list) {
      counts.set(item[field], (counts.get(item[field]) || 0) + 1);
    }
    for (const [key, count] of counts) {
      if (count > 1) console.warn(`[${label}] 중복 ${field}: ${key} (${count}건)`);
    }
  };
}

/**
 * 모든 Info Source를 로드한다.
 * 서버 시작 시 호출되어야 한다.
 */
export function loadAllInfoSources(): void {
  console.log('[Info Sources] 로드 시작...');
  videoInfoSource.load(warnDuplicated('Video', 'opus'));
  actressInfoSource.load(warnDuplicated('Actress', 'name'));
  tagInfoSource.load(warnDuplicated('Tag', 'name'));
  studioInfoSource.load(warnDuplicated('Studio', 'name'));
  tagGroupInfoSource.load();

  console.log('[Info Sources] 로드 완료');
}
