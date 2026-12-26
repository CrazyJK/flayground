import path from 'path';
import { config } from '../config';
import { Flay } from '../domain/flay';
import { createHistory } from '../domain/history';
import { HttpError } from '../middleware/error-handler';
import { getArchiveFlay, getInstanceFlay, getInstanceFlayList, isSubtitlesFile, isVideoFile } from '../sources/flay-source';
import { historyRepository } from '../sources/history-repository';
import { tagInfoSource, videoInfoSource } from '../sources/info-sources';
import * as actionHandler from './flay-action-handler';
import { collectCandidates, deleteFile, getFullname, moveFileToDirectory, renameFlay, renameFlayWith } from './flay-file-handler';
import * as flaySearch from './flay-search';
import { calcScore, listOrderByScoreDesc } from './score-calculator';
import { sseSend } from './sse-emitters';

/**
 * Flay 서비스.
 * Java FlayServiceImpl 대응 - Instance Flay에 대한 CRUD 및 비즈니스 로직
 */

/** opus로 Flay 조회 */
export function get(opus: string): Flay {
  return getInstanceFlay(opus);
}

/** 전체 Instance Flay 목록 */
export function list(): Flay[] {
  return getInstanceFlayList();
}

/** opus 목록으로 Flay 조회. 찾을 수 없는 opus는 제외한다. */
export function listByOpus(opusList: string[]): Flay[] {
  if (!opusList || opusList.length === 0) return getInstanceFlayList();
  return opusList
    .map((opus) => {
      try {
        return getInstanceFlay(opus);
      } catch {
        return null;
      }
    })
    .filter((flay): flay is Flay => flay !== null);
}

/** score 내림차순 정렬 목록 */
export function getListOrderbyScoreDesc(): Flay[] {
  return listOrderByScoreDesc(getInstanceFlayList());
}

/**
 * 저장 용량 초과 시 low score 목록을 반환한다.
 * Java FlayServiceImpl.listOfLowScore() 대응
 */
export function getListOfLowScore(): Flay[] {
  const storageLimit = config.flay.storageLimit * 1024 * 1024 * 1024; // GB -> bytes
  const sorted = listOrderByScoreDesc(getInstanceFlayList());
  const lowScoreList: Flay[] = [];
  let lengthSum = 0;

  for (const flay of sorted) {
    lengthSum += flay.length;
    if (lengthSum > storageLimit) {
      lowScoreList.push(flay);
    }
  }
  return lowScoreList;
}

/**
 * query 문자열로 Flay를 검색한다.
 * Flay의 fullname (studio + opus + title + actress + release)으로 검색
 */
export function findByQuery(query: string): Flay[] {
  return flaySearch.findByQuery(getInstanceFlayList(), query);
}

/**
 * 필드별 검색.
 * Java FlayServiceAdapter.findByField() 대응
 */
export function findByField(field: string, value: string): Flay[] {
  return flaySearch.findByField(getInstanceFlayList(), field, value);
}

/**
 * 태그와 유사한 Flay를 찾는다.
 * Java FlayServiceImpl.findByTagLike() 대응
 */
export function findByTagLike(tagId: number): Flay[] {
  const tag = tagInfoSource.get(tagId);
  const searchChars = `${tag.name},${tag.description || ''}`
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return getInstanceFlayList().filter((f) => {
    // 태그 포함 여부
    if (f.video.tags.some((t) => t.id === tagId)) return true;
    // fullname에 태그명/설명 포함 여부
    const fullname = flaySearch.toQueryString(f);
    return searchChars.some((c) => fullname.includes(c));
  });
}

/**
 * 후보 파일이 있는 Flay 목록을 반환한다.
 * Java FlayServiceImpl.findCandidates() 대응
 */
export function findCandidates(): Flay[] {
  return collectCandidates(getInstanceFlayList());
}

/**
 * 후보 파일을 수락한다.
 * Java FlayServiceImpl.acceptCandidates() 대응
 */
export async function acceptCandidates(opus: string): Promise<void> {
  const flay = getInstanceFlay(opus);
  const candiList = [...flay.files.candidate];
  const stagePath = config.flay.stagePaths[0];

  for (const file of candiList) {
    if (isVideoFile(file)) {
      await moveFileToDirectory(file, stagePath);
      flay.files.movie.push(path.join(stagePath, path.basename(file)));
    } else if (isSubtitlesFile(file)) {
      // 비디오 파일이 있으면 그 위치로
      const baseFolder = flay.files.movie.length > 0 ? path.dirname(flay.files.movie[0]) : stagePath;
      await moveFileToDirectory(file, baseFolder);
      flay.files.subtitles.push(path.join(baseFolder, path.basename(file)));
    } else {
      throw new Error('알 수 없는 파일 확장자: ' + file);
    }
  }
  flay.files.candidate = [];

  // Rank 조정
  if (flay.video.rank < 0) {
    flay.video.rank = 0;
  }

  // 파일명 정리
  renameFlay(flay);
}

/**
 * 영상을 재생한다.
 * Java FlayServiceImpl.play() 대응
 */
export function playFlay(opus: string, seekTime: number): void {
  const flay = getInstanceFlay(opus);
  actionHandler.play(flay, seekTime);

  flay.video.play++; // 재생 횟수 증가
  flay.video.lastPlay = Date.now(); // lastPlayed 업데이트
  videoInfoSource.update(flay.video);
  historyRepository.save(createHistory(opus, 'PLAY', getFullname(flay)));
}

/**
 * 자막 편집기를 연다.
 */
export function editFlay(opus: string): void {
  actionHandler.edit(getInstanceFlay(opus));
}

/**
 * Flay 이름을 변경한다.
 * Java FlayServiceImpl.rename() 대응
 */
export function renameFlaySvc(opus: string, newFlay: Flay): void {
  if (opus !== newFlay.opus) {
    throw new HttpError(400, 'opus 변경은 허용되지 않습니다');
  }
  for (const field of ['studio', 'title', 'release'] as const) {
    if (typeof newFlay[field] !== 'string' || !newFlay[field].trim()) {
      throw new HttpError(400, `${field} 값이 필요합니다`);
    }
  }
  // 배우가 없는 Flay 는 화면에서 빈 문자열 하나('')로 보내므로 빈 이름은 허용한다
  if (!Array.isArray(newFlay.actressList) || newFlay.actressList.some((name) => typeof name !== 'string')) {
    throw new HttpError(400, 'actressList 는 문자열 배열이어야 합니다');
  }

  const flay = getFlay(opus);
  renameFlayWith(flay, newFlay.studio, newFlay.title, newFlay.actressList, newFlay.release);
  sseSend(flay);
}

/**
 * 폴더를 탐색기로 연다.
 */
export function openFolderSvc(folder: string): void {
  actionHandler.openFolder(folder);
}

/**
 * 파일을 삭제한다.
 */
export async function deleteFileSvc(file: string): Promise<void> {
  await deleteFile(file);
  console.warn(`[FlayService] 파일 삭제: ${file}`);
}

/**
 * Flay에 속한 파일을 삭제한다.
 * Java FlayServiceImpl.deleteFileOnFlay() 대응
 */
export async function deleteFileOnFlay(opus: string, file: string): Promise<void> {
  const flay = getInstanceFlay(opus);

  // Flay의 파일 목록에서 제거
  for (const fileList of Object.values(flay.files)) {
    const idx = fileList.indexOf(file);
    if (idx !== -1) {
      fileList.splice(idx, 1);
    }
  }

  // 파일 삭제
  await deleteFile(file);

  // 파일명 정리
  renameFlay(flay);
}

/**
 * opus 목록의 존재 여부를 확인한다.
 */
export function exists(opusList: string[]): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  for (const opus of opusList) {
    try {
      getInstanceFlay(opus);
      result[opus] = true;
    } catch {
      result[opus] = false;
    }
  }
  return result;
}

/**
 * Flay의 score를 계산하여 반환한다.
 */
export function getScore(opus: string): number {
  const flay = getFlay(opus);
  calcScore(flay);
  return flay.score;
}

/**
 * 전체 Flay의 score 맵을 반환한다.
 */
export function getScoreMap(): Record<string, number> {
  const result: Record<string, number> = {};
  for (const flay of getInstanceFlayList()) {
    calcScore(flay);
    result[flay.opus] = flay.score;
  }
  return result;
}

/**
 * Instance 또는 Archive에서 Flay를 조회한다.
 */
export function getFlay(opus: string): Flay {
  try {
    return getInstanceFlay(opus);
  } catch {
    return getArchiveFlay(opus);
  }
}
