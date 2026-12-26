import PlayTimeDB, { type PlayTimeRecord } from '@flay/idb/PlayTimeDB';

const db = new PlayTimeDB();

/** 저장을 요청 순서대로 처리하기 위한 큐 */
let saveQueue: Promise<void> = Promise.resolve();

/**
 * 재생 위치를 저장합니다. 유효하지 않은 값(0 이하 위치, 길이 미확정)은 저장하지 않습니다.
 * 저장은 비동기이므로 호출하는 쪽이 opus 와 그 영상의 위치·길이를 함께 넘깁니다. 실패는 로그만 남깁니다.
 * @param opus 위치를 저장할 영상의 opus
 * @param time 재생 위치 (초)
 * @param duration 영상 길이 (초)
 */
export function savePlayTime(opus: string, time: number, duration: number): void {
  if (time <= 0 || !duration) return;
  saveQueue = saveQueue.then(() => db.update(opus, time, duration)).catch((err: unknown) => console.error('Failed to update play time:', opus, err));
}

/**
 * 저장된 재생 위치를 조회합니다. 먼저 요청된 저장이 끝난 뒤 읽습니다.
 * @param opus 조회할 opus
 * @returns 재생 위치 기록. 없으면 undefined
 */
export async function loadPlayTime(opus: string): Promise<PlayTimeRecord | undefined> {
  await saveQueue;
  return await db.select(opus);
}
