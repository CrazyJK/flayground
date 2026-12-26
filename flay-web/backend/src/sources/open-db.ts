import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { BACKEND_ROOT } from '../config';

/**
 * `flay-web/backend/data` 의 SQLite DB 를 연다. 폴더가 없으면 만든다.
 * 백엔드 루트 기준이라 개발(src/)·운영(dist/ 번들)과 실행 위치에 상관없이 같은 파일이다.
 * @param name DB 파일 이름(절대 경로를 주면 그 파일)
 * @returns 열린 DB (PRAGMA 설정은 호출자 몫)
 */
export function openDb(name: string): Database.Database {
  const dbPath = path.resolve(BACKEND_ROOT, 'data', name);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  return new Database(dbPath);
}
