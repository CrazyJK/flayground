import { Flay } from '../domain/flay';

/**
 * Flay 목록 검색.
 * Instance·Archive 가 함께 쓰도록 검색할 목록을 인자로 받는다.
 */

/**
 * query 문자열이 들어 있는 Flay 를 찾는다. 대소문자를 구분하지 않는다.
 * @param flayList 검색할 목록
 * @param query 검색어
 * @returns 기본 정렬된 새 목록
 */
export function findByQuery(flayList: Flay[], query: string): Flay[] {
  const q = query.toLowerCase();
  return flayList.filter((f) => toQueryString(f).toLowerCase().includes(q)).sort(defaultComparator);
}

/**
 * 필드별 검색.
 * Java FlayServiceAdapter.findByField() 대응
 * @param flayList 검색할 목록
 * @param field 필드 이름(studio, title, actress, release, rank, play, comment, tag)
 * @param value 찾을 값
 * @returns 기본 정렬된 새 목록
 */
export function findByField(flayList: Flay[], field: string, value: string): Flay[] {
  return flayList.filter(createFieldFilter(field, value)).sort(defaultComparator);
}

/** 필드 이름과 값으로 검색 조건 함수를 만든다 */
function createFieldFilter(field: string, value: string): (flay: Flay) => boolean {
  switch (field.toLowerCase()) {
    case 'studio':
      return (f) => f.studio === value;
    case 'title':
      return (f) => f.title.includes(value);
    case 'actress':
      return (f) => f.actressList.some((a) => a === value);
    case 'release':
      return (f) => f.release.startsWith(value);
    case 'rank': {
      const rank = parseInt(value, 10);
      return (f) => f.video.rank === rank;
    }
    case 'play': {
      const play = parseInt(value, 10);
      return (f) => f.video.play === play;
    }
    case 'comment':
      return (f) => f.video.comment.includes(value);
    case 'tag': {
      const tagId = parseInt(value, 10);
      return (f) => f.video.tags.some((t) => t.id === tagId);
    }
    default:
      throw new Error(`알 수 없는 검색 필드: ${field}`);
  }
}

/**
 * 요청 쿼리에서 필드 검색 조건을 뽑는다.
 * `?field=actress&value=xxx`, `?key=actress&value=xxx`, `?actress=xxx` 형식을 지원한다.
 * @param query 요청 쿼리
 * @param reservedKeys 필드 이름으로 보지 않을 예약어
 * @returns 필드 검색 조건. 없으면 null
 */
export function parseFieldQuery(query: Record<string, unknown>, reservedKeys: string[]): { field: string; value: string } | null {
  const field = (query.field || query.key) as string | undefined;
  const value = query.value as string | undefined;
  if (field && value) return { field, value };

  const entry = Object.entries(query).find(([key]) => ![...reservedKeys, 'field', 'key', 'value'].includes(key));
  return entry ? { field: entry[0], value: entry[1] as string } : null;
}

/** Flay를 query용 문자열로 변환 */
export function toQueryString(flay: Flay): string {
  return `${flay.studio} ${flay.opus} ${flay.title} ${flay.actressList.join(' ')} ${flay.release} ${flay.video.comment || ''}`;
}

/** 기본 정렬: release 내림, studio 내림, opus 내림 */
function defaultComparator(a: Flay, b: Flay): number {
  const relCmp = b.release.localeCompare(a.release);
  if (relCmp !== 0) return relCmp;
  const stCmp = b.studio.localeCompare(a.studio);
  if (stCmp !== 0) return stCmp;
  return b.opus.localeCompare(a.opus);
}
