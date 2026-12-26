import fs from 'fs';
import path from 'path';
import { HttpError } from '../middleware/error-handler';

/**
 * 제네릭 JSON 파일 기반 데이터 소스.
 * Java InfoSourceJsonAdapter 대응 - JSON 파일을 메모리에 로드하고 CRUD 시 전체 파일을 다시 쓴다.
 * @template T 도메인 타입
 * @template K 키 타입
 */
export class InfoSource<T, K> {
  private list: T[] = [];
  /** 키 → 목록에서 그 키를 가진 첫 아이템 */
  private index = new Map<K, T>();
  private readonly filePath: string;
  private readonly getKey: (item: T) => K;
  private readonly newInstance: (key: K) => T;
  private readonly touch: (item: T) => void;

  /**
   * @param filePath JSON 파일 경로
   * @param getKey 아이템에서 키를 추출하는 함수
   * @param newInstance 새 아이템을 생성하는 함수
   * @param touch lastModified를 갱신하는 함수
   */
  constructor(filePath: string, getKey: (item: T) => K, newInstance: (key: K) => T, touch: (item: T) => void) {
    this.filePath = filePath;
    this.getKey = getKey;
    this.newInstance = newInstance;
    this.touch = touch;
  }

  /**
   * JSON 파일을 읽어 메모리에 로드한다.
   * @param onLoaded 로드 후 추가 처리 콜백
   */
  load(onLoaded?: (list: T[]) => void): void {
    if (!fs.existsSync(this.filePath)) {
      console.warn(`[InfoSource] 파일 없음, 빈 목록으로 시작: ${this.filePath}`);
      this.list = [];
      this.reindex();
      return;
    }
    const raw = fs.readFileSync(this.filePath, 'utf-8');
    this.list = JSON.parse(raw) as T[];
    this.reindex();
    console.log(`[InfoSource] ${String(this.list.length).padStart(5)} 건 로드 - ${path.basename(this.filePath)}`);
    if (onLoaded) {
      onLoaded(this.list);
    }
  }

  /** 목록으로부터 키 인덱스를 다시 만든다. 중복 키는 앞의 아이템이 우선한다. */
  private reindex(): void {
    this.index = new Map();
    for (const item of this.list) {
      const key = this.getKey(item);
      if (!this.index.has(key)) this.index.set(key, item);
    }
  }

  /** 전체 목록 반환 */
  getList(): T[] {
    return this.list;
  }

  /** 키로 아이템 조회. 없으면 null */
  find(key: K): T | null {
    return this.index.get(key) ?? null;
  }

  /** 키로 아이템 조회. 없으면 404 에러 */
  get(key: K): T {
    const item = this.find(key);
    if (!item) {
      throw new HttpError(404, `Not found: ${String(key)}`);
    }
    return item;
  }

  /** 키로 조회하되, 없으면 새로 생성하여 추가 후 반환 */
  getOrNew(key: K): T {
    const existing = this.find(key);
    if (existing) return existing;

    const newItem = this.newInstance(key);
    this.list.push(newItem);
    this.index.set(key, newItem);
    this.save();
    return newItem;
  }

  /** 새 아이템 추가. 키 중복 시 409 에러 */
  create(item: T): T {
    const key = this.getKey(item);
    if (this.find(key)) {
      throw new HttpError(409, `Duplicated key: ${String(key)}`);
    }
    this.touch(item);
    this.list.push(item);
    this.index.set(key, item);
    this.save();
    return item;
  }

  /** 기존 아이템 업데이트. 없으면 404 에러 */
  update(item: T): void {
    const key = this.getKey(item);
    const existing = this.index.get(key);
    if (!existing) {
      throw new HttpError(404, `Not found for update: ${String(key)}`);
    }
    this.touch(item);
    this.list[this.list.indexOf(existing)] = item;
    this.index.set(key, item);
    this.save();
  }

  /** 키에 해당하는 아이템 삭제. 없으면 404 에러 */
  delete(key: K): void {
    const existing = this.index.get(key);
    if (!existing) {
      throw new HttpError(404, `Not found for delete: ${String(key)}`);
    }
    this.list.splice(this.list.indexOf(existing), 1);
    this.reindex();
    this.save();
  }

  /** 키 존재 여부 확인 */
  contains(key: K): boolean {
    return this.find(key) !== null;
  }

  /**
   * 현재 메모리 목록을 JSON 파일에 쓴다.
   * 쓰는 도중 끊겨도 파일이 잘리지 않도록 임시 파일에 쓴 뒤 이름을 바꾼다.
   */
  save(): void {
    const json = JSON.stringify(this.list, null, 2);
    const tempPath = `${this.filePath}.tmp`;
    try {
      fs.writeFileSync(tempPath, json, 'utf-8');
      try {
        fs.renameSync(tempPath, this.filePath);
      } catch (e) {
        // Windows 는 다른 프로세스가 대상 파일을 열고 있으면 이름 바꾸기를 거부하므로 직접 쓴다
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw e;
        fs.writeFileSync(this.filePath, json, 'utf-8');
      }
    } finally {
      fs.rmSync(tempPath, { force: true });
    }
  }
}
