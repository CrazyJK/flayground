import { Flay } from '../domain/flay';
import { getArchiveFlay, getArchiveFlayList, moveArchiveToInstance } from '../sources/flay-source';
import { moveCoverDirectory } from './flay-file-handler';
import * as flaySearch from './flay-search';
import { getFlay } from './flay.service';

/**
 * Archive Flay 서비스.
 * Java FlayArchiveServiceImpl 대응
 */

/** opus로 Flay 조회. Instance 를 먼저 찾고 없으면 Archive 에서 찾는다. */
export function get(opus: string): Flay {
  return getFlay(opus);
}

/** 전체 Archive Flay 목록 */
export function list(): Flay[] {
  return getArchiveFlayList();
}

/** Archive Flay opus 목록 */
export function listOpus(): string[] {
  return getArchiveFlayList().map((f) => f.opus);
}

/** query 문자열로 검색 */
export function find(query: string): Flay[] {
  return flaySearch.findByQuery(getArchiveFlayList(), query);
}

/** 필드별 검색 */
export function findByField(field: string, value: string): Flay[] {
  return flaySearch.findByField(getArchiveFlayList(), field, value);
}

/**
 * Archive Flay를 Instance로 이동한다.
 * Java FlayArchiveServiceImpl.toInstance() 대응
 */
export async function toInstance(opus: string): Promise<void> {
  const flay = getArchiveFlay(opus);
  await moveCoverDirectory(flay);
  moveArchiveToInstance(opus);
}
