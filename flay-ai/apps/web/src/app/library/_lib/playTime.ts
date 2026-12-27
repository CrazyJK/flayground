/** 영상을 어디까지 봤는지 브라우저(IndexedDB)에 기록한다 */

const DB_NAME = "flay-play-time-db";
const DB_VERSION = 5;
const STORE = "FlayTime";

export interface PlayTimeRecord {
  opus: string;
  time: number;
  duration: number;
  lastPlayed: number;
}

let db: Promise<IDBDatabase> | null = null;
let saving: Promise<unknown> = Promise.resolve();

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

function openDb(): Promise<IDBDatabase> {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const target = request.result;
      Array.from(target.objectStoreNames).forEach((name) => target.deleteObjectStore(name));
      const store = target.createObjectStore(STORE, { keyPath: "opus" });
      store.createIndex("time", "time", { unique: false });
      store.createIndex("duration", "duration", { unique: false });
      store.createIndex("lastPlayed", "lastPlayed", { unique: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      db = null;
      reject(request.error);
    };
  });
  return db;
}

const store = async (mode: IDBTransactionMode) =>
  (await openDb()).transaction(STORE, mode).objectStore(STORE);

/** 본 위치를 저장한다. 저장은 부른 차례대로 한다 */
export function savePlayTime(opus: string, time: number, duration: number): void {
  if (time <= 0 || !duration) return;
  const record: PlayTimeRecord = { opus, time, duration, lastPlayed: Date.now() };
  saving = saving
    .then(async () => done((await store("readwrite")).put(record)))
    .catch((error) => console.error("본 위치 저장 실패", opus, error));
}

/** 본 위치. 먼저 부른 저장이 끝난 뒤 읽는다 */
export async function loadPlayTime(opus: string): Promise<PlayTimeRecord | undefined> {
  await saving;
  return done<PlayTimeRecord | undefined>((await store("readonly")).get(opus));
}

/** 본 기록 지우기 */
export async function deletePlayTime(opus: string): Promise<void> {
  await done((await store("readwrite")).delete(opus));
}

/** 최근에 본 것부터 모든 기록 */
export async function listPlayTimes(): Promise<PlayTimeRecord[]> {
  const records = await done<PlayTimeRecord[]>((await store("readonly")).getAll());
  return records.sort((a, b) => b.lastPlayed - a.lastPlayed);
}
