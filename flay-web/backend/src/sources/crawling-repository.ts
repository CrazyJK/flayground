import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { BACKEND_ROOT } from '../config';
import { CrawlParsedPost, CrawlPost, CrawlRecord } from '../domain/crawling';

/** crawl_post 행 */
interface CrawlPostRow {
  opus: string;
  opus_href: string;
  cover: string;
  release: string;
  posted: string;
  posted_href: string;
  title: string;
  actress_json: string;
  download_json: string;
  tag_json: string;
  collected_at: number;
  seen_at: number | null;
}

let db: Database.Database;

/**
 * SQLite DB 를 초기화하고 테이블을 생성한다.
 * flay-ai API(별도 프로세스)도 같은 파일을 직접 읽고 쓰므로 WAL 모드와 busy_timeout 을 설정한다.
 */
function init(): void {
  // 백엔드 루트 기준(개발 src/·운영 dist/ 번들 양쪽에서 flay-web/backend/data/crawling.db)
  const dbPath = path.join(BACKEND_ROOT, 'data', 'crawling.db');
  const dataDir = path.dirname(dbPath);
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS crawl_seen (
      opus TEXT PRIMARY KEY,
      date INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS crawl_post (
      opus          TEXT PRIMARY KEY,
      opus_href     TEXT,
      cover         TEXT,
      release       TEXT,
      posted        TEXT,
      posted_href   TEXT,
      title         TEXT,
      actress_json  TEXT,
      download_json TEXT,
      tag_json      TEXT,
      src_page_no   INTEGER,
      collected_at  INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS crawl_meta (
      key   TEXT PRIMARY KEY,
      value INTEGER NOT NULL
    );
  `);
  const seenCount = countSeen();
  const postCount = (db.prepare('SELECT COUNT(*) AS cnt FROM crawl_post').get() as { cnt: number }).cnt;
  console.log(`[Crawling] 본 기록 ${seenCount} 건, 수집 포스트 ${postCount} 건 - ${dbPath}`);
}

/* ── 본 기록(crawl_seen) ── */

/**
 * 품번 목록 중 본 기록이 있는 것만 조회한다.
 * @param opusList 품번 목록
 * @returns 품번 → 본 기록(존재하는 것만)
 */
function lookupSeen(opusList: string[]): Record<string, CrawlRecord> {
  const result: Record<string, CrawlRecord> = {};
  if (opusList.length === 0) return result;
  const placeholders = opusList.map(() => '?').join(',');
  const rows = db.prepare(`SELECT opus, date FROM crawl_seen WHERE opus IN (${placeholders})`).all(...opusList) as CrawlRecord[];
  for (const row of rows) result[row.opus] = row;
  return result;
}

/**
 * 본 기록을 저장한다(있으면 덮어씀).
 * @param opus 품번
 * @param date 본 시각(ms epoch)
 * @returns 저장한 기록
 */
function putSeen(opus: string, date: number): CrawlRecord {
  db.prepare('INSERT INTO crawl_seen (opus, date) VALUES (?, ?) ON CONFLICT(opus) DO UPDATE SET date = excluded.date').run(opus, date);
  return { opus, date };
}

/**
 * 본 기록을 일괄 저장한다. 기존 date 가 더 크거나 같으면 유지한다.
 * @param records 가져올 기록
 * @returns 실제로 추가·갱신된 건수
 */
function importSeen(records: CrawlRecord[]): number {
  const stmt = db.prepare('INSERT INTO crawl_seen (opus, date) VALUES (?, ?) ON CONFLICT(opus) DO UPDATE SET date = excluded.date WHERE excluded.date > crawl_seen.date');
  return db.transaction((list: CrawlRecord[]) => list.reduce((sum, r) => sum + stmt.run(r.opus, r.date).changes, 0))(records);
}

/**
 * 본 기록 전체 건수
 * @returns 건수
 */
function countSeen(): number {
  return (db.prepare('SELECT COUNT(*) AS cnt FROM crawl_seen').get() as { cnt: number }).cnt;
}

/* ── 수집 포스트(crawl_post) ── */

/**
 * 수집 실행 시작을 기록하고 "미완료 구간의 시작 시각"을 돌려준다.
 * 이전 실행이 아는 구간에 닿지 못하고 끝났으면(상한·오류·강제 종료) 그 실행의 시작 시각이 남아 있어 그대로 돌려준다.
 * 이 시각 이후에 수집된 포스트는 아래쪽에 빈 구간이 있을 수 있어 "이미 아는 항목"으로 세지 않는다.
 * @param startedAt 이번 실행 시작 시각(ms epoch)
 * @returns 미완료 구간의 시작 시각(이전 실행이 모두 완료됐으면 startedAt)
 */
function beginCollect(startedAt: number): number {
  db.prepare("INSERT OR IGNORE INTO crawl_meta (key, value) VALUES ('open_since', ?)").run(startedAt);
  return (db.prepare("SELECT value FROM crawl_meta WHERE key = 'open_since'").get() as { value: number }).value;
}

/** 수집이 아는 구간(또는 목록 끝)까지 닿아 빈 구간이 없음을 기록한다. */
function completeCollect(): void {
  db.prepare("DELETE FROM crawl_meta WHERE key = 'open_since'").run();
}

/**
 * 한 페이지에서 파싱한 포스트를 한 트랜잭션으로 upsert 한다(페이지 단위로 짧게 커밋).
 * 이미 있는 포스트는 내용만 갱신하고 collected_at·src_page_no(처음 수집 위치)는 유지한다.
 * 단 앞선 미완료 실행(openSince 이후)이 넣은 포스트는 지우고 이번 실행의 위치로 다시 넣는다 —
 * 이어받은 실행 하나의 순서(collected_at·src_page_no·삽입 순서)로 맞춰야 목록 정렬이 사이트 순서와 같아진다.
 * @param posts 파싱한 포스트 목록
 * @param srcPageNo 목록 페이지 번호
 * @param collectedAt 수집 실행 시작 시각(ms epoch)
 * @param openSince 미완료 구간의 시작 시각(beginCollect 반환값)
 * @returns 새로 넣은 건수와 "이미 아는 항목"(openSince 전에 수집된 포스트이거나 crawl_seen 에 있는 품번) 수
 */
function savePostPage(posts: CrawlParsedPost[], srcPageNo: number, collectedAt: number, openSince: number): { inserted: number; known: number } {
  const existsPost = db.prepare('SELECT collected_at FROM crawl_post WHERE opus = ?');
  const existsSeen = db.prepare('SELECT 1 FROM crawl_seen WHERE opus = ?');
  const remove = db.prepare('DELETE FROM crawl_post WHERE opus = ?');
  const upsert = db.prepare(`
    INSERT INTO crawl_post (opus, opus_href, cover, release, posted, posted_href, title, actress_json, download_json, tag_json, src_page_no, collected_at)
    VALUES (@opus, @opusHref, @cover, @release, @posted, @postedHref, @title, @actressJson, @downloadJson, @tagJson, @srcPageNo, @collectedAt)
    ON CONFLICT(opus) DO UPDATE SET
      opus_href = excluded.opus_href, cover = excluded.cover, release = excluded.release, posted = excluded.posted,
      posted_href = excluded.posted_href, title = excluded.title, actress_json = excluded.actress_json,
      download_json = excluded.download_json, tag_json = excluded.tag_json
  `);

  return db.transaction(() => {
    let inserted = 0;
    const known = new Set<string>();
    for (const post of posts) {
      const existing = existsPost.get(post.opus) as { collected_at: number } | undefined;
      if ((existing && existing.collected_at < openSince) || existsSeen.get(post.opus) !== undefined) known.add(post.opus);
      // 앞선 미완료 실행의 포스트: 이번 실행의 위치로 다시 넣는다(이번 실행에서 이미 넣은 것은 그대로)
      if (existing && existing.collected_at >= openSince && existing.collected_at !== collectedAt) remove.run(post.opus);
      upsert.run({
        opus: post.opus,
        opusHref: post.opusHref,
        cover: post.cover,
        release: post.release,
        posted: post.posted,
        postedHref: post.postedHref,
        title: post.title,
        actressJson: JSON.stringify(post.actressList),
        downloadJson: JSON.stringify(post.downloadList),
        tagJson: JSON.stringify(post.tagList),
        srcPageNo,
        collectedAt,
      });
      if (!existing) inserted++;
    }
    return { inserted, known: known.size };
  })();
}

/**
 * 수집 포스트 목록을 조회한다. collected_at 내림차순, 동률이면 src_page_no·삽입 순서 오름차순.
 * @param unseen true 면 본 기록이 없는 것만
 * @param limit 최대 건수
 * @param offset 건너뛸 건수
 * @returns 전체 건수(필터 적용)와 항목
 */
function listPosts(unseen: boolean, limit: number, offset: number): { total: number; items: CrawlPost[] } {
  const where = unseen ? 'WHERE s.opus IS NULL' : '';
  const total = (db.prepare(`SELECT COUNT(*) AS cnt FROM crawl_post p LEFT JOIN crawl_seen s ON s.opus = p.opus ${where}`).get() as { cnt: number }).cnt;
  const rows = db
    .prepare(
      `SELECT p.opus, p.opus_href, p.cover, p.release, p.posted, p.posted_href, p.title, p.actress_json, p.download_json, p.tag_json, p.collected_at, s.date AS seen_at
       FROM crawl_post p LEFT JOIN crawl_seen s ON s.opus = p.opus ${where}
       ORDER BY p.collected_at DESC, p.src_page_no ASC, p.rowid ASC
       LIMIT ? OFFSET ?`
    )
    .all(limit, offset) as CrawlPostRow[];
  const items = rows.map((r) => ({
    opus: r.opus,
    opusHref: r.opus_href,
    cover: r.cover,
    release: r.release,
    posted: r.posted,
    postedHref: r.posted_href,
    title: r.title,
    actressList: JSON.parse(r.actress_json || '[]'),
    downloadList: JSON.parse(r.download_json || '[]'),
    tagList: JSON.parse(r.tag_json || '[]'),
    collectedAt: r.collected_at,
    seenAt: r.seen_at,
  }));
  return { total, items };
}

/** DB 연결 닫기 */
function close(): void {
  if (db) db.close();
}

export const crawlingRepository = {
  init,
  lookupSeen,
  putSeen,
  importSeen,
  countSeen,
  beginCollect,
  completeCollect,
  savePostPage,
  listPosts,
  close,
};
