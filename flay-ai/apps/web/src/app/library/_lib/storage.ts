/** localStorage·sessionStorage 에 값을 JSON 으로 넣고 꺼낸다 */

/**
 * 저장한 JSON 을 읽는다.
 * @param key 저장 이름
 * @param fallback 없거나 읽을 수 없을 때 쓸 값
 * @param storage 저장소(기본 localStorage)
 */
export function readStored<T>(key: string, fallback: T, storage: Storage = localStorage): T {
  try {
    const value = storage.getItem(key);
    return value === null ? fallback : (JSON.parse(value) as T);
  } catch {
    return fallback;
  }
}

/** 값을 JSON 으로 저장한다 */
export function writeStored(key: string, value: unknown, storage: Storage = localStorage): void {
  storage.setItem(key, JSON.stringify(value));
}
