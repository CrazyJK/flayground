"""정보 DB(flay-info.db) — 영상·배우·제작사·태그·태그 그룹과 재생·수정 기록의 표와 읽기·쓰기.

컬럼 이름은 `models.py` 의 키와 같다. 이름은 대소문자를 구분해 저장한다(대소문자만 다른 품번·제작사가 있다).
목록은 넣은 순서(`seq`)로 돌려준다.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any

from packages.flay.models import History
from packages.flay.settings import data_dir

# desc·group 은 SQL 예약어라 컬럼 이름을 모두 따옴표로 감싼다
_SCHEMA = """
CREATE TABLE IF NOT EXISTS video (
  "seq" INTEGER PRIMARY KEY, "opus" TEXT NOT NULL UNIQUE,
  "play" INTEGER, "rank" INTEGER, "lastPlay" INTEGER, "lastAccess" INTEGER, "lastModified" INTEGER,
  "comment" TEXT, "title" TEXT, "desc" TEXT);
CREATE TABLE IF NOT EXISTS actress (
  "seq" INTEGER PRIMARY KEY, "name" TEXT NOT NULL UNIQUE,
  "favorite" INTEGER, "localName" TEXT, "otherNames" TEXT, "birth" TEXT, "body" TEXT,
  "height" INTEGER, "debut" INTEGER, "comment" TEXT, "lastModified" INTEGER, "coverSize" INTEGER);
CREATE TABLE IF NOT EXISTS studio (
  "seq" INTEGER PRIMARY KEY, "name" TEXT NOT NULL UNIQUE,
  "company" TEXT, "homepage" TEXT, "lastModified" INTEGER);
CREATE TABLE IF NOT EXISTS tag (
  "seq" INTEGER PRIMARY KEY, "id" INTEGER NOT NULL UNIQUE,
  "name" TEXT, "group" TEXT, "description" TEXT, "lastModified" INTEGER);
CREATE TABLE IF NOT EXISTS tag_group (
  "seq" INTEGER PRIMARY KEY, "id" TEXT NOT NULL UNIQUE,
  "name" TEXT, "desc" TEXT, "lastModified" INTEGER);
CREATE TABLE IF NOT EXISTS video_tag (
  "seq" INTEGER PRIMARY KEY,
  "opus" TEXT NOT NULL REFERENCES video("opus") ON DELETE CASCADE,
  "tagId" INTEGER NOT NULL REFERENCES tag("id") ON DELETE CASCADE,
  UNIQUE ("opus", "tagId"));
CREATE INDEX IF NOT EXISTS idx_video_tag_tag ON video_tag("tagId");
CREATE TABLE IF NOT EXISTS video_like (
  "seq" INTEGER PRIMARY KEY,
  "opus" TEXT NOT NULL REFERENCES video("opus") ON DELETE CASCADE,
  "time" INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_video_like_opus ON video_like("opus");
CREATE TABLE IF NOT EXISTS history (
  "seq" INTEGER PRIMARY KEY,
  "date" TEXT NOT NULL, "opus" TEXT NOT NULL, "action" TEXT NOT NULL, "desc" TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_history_opus ON history("opus");
CREATE INDEX IF NOT EXISTS idx_history_action ON history("action", "date");
"""

# 표 → 컬럼(첫 번째가 키). video 의 tags·likes 는 video_tag·video_like 에 따로 둔다
COLUMNS = {
    "video": (
        "opus", "play", "rank", "lastPlay", "lastAccess", "lastModified", "comment", "title", "desc",
    ),
    "actress": (
        "name", "favorite", "localName", "otherNames", "birth", "body", "height", "debut",
        "comment", "lastModified", "coverSize",
    ),
    "studio": ("name", "company", "homepage", "lastModified"),
    "tag": ("id", "name", "group", "description", "lastModified"),
    "tag_group": ("id", "name", "desc", "lastModified"),
}  # fmt: skip


# 서버가 쓰는 연결 하나. 목록처럼 한 번에 한 요청만 쓴다(라우트가 모두 이벤트 루프에서 돈다)
_shared: sqlite3.Connection | None = None


def db_path() -> Path:
    """정보 DB 의 경로."""
    return data_dir() / "flay-info.db"


def connect(path: Path) -> sqlite3.Connection:
    """DB 를 연다. 파일이나 표가 없으면 만든다. 쓰기는 `with conn:` 으로 묶는다."""
    path.parent.mkdir(parents=True, exist_ok=True)
    # 테스트 클라이언트가 요청마다 다른 스레드를 쓰므로 스레드 검사를 끈다
    conn = sqlite3.connect(path, timeout=5.0, check_same_thread=False)
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(_SCHEMA)
    return conn


def _require(path: Path) -> Path:
    """DB 가 없으면 FileNotFoundError.

    빈 DB 를 만들어 이어 가면 모든 정보가 없는 것처럼 보이고, 그대로 새로 쌓이거나 검색 인덱스에서 지워진다.
    """
    if not path.exists():
        raise FileNotFoundError(
            f"정보 DB 가 없습니다: {path} — python -m packages.flay.info_convert import 로 만드세요"
        )
    return path


@contextmanager
def snapshot(path: Path) -> Iterator[sqlite3.Connection]:
    """읽기 전용 연결. 서버가 그사이 값을 바꿔도 처음 읽은 때의 내용만 보인다. DB 가 없으면 FileNotFoundError."""
    # mode=ro 로 열면 닫을 때 -wal 파일을 정리하지 못해 옆에 남는다
    uri = f"{_require(path).as_uri()}?mode=rw"
    with closing(sqlite3.connect(uri, uri=True, timeout=5.0)) as conn:
        conn.execute("PRAGMA query_only = ON")
        conn.execute("BEGIN")
        yield conn


def open_shared() -> None:
    """서버가 쓸 연결을 (다시) 연다. DB 가 없으면 FileNotFoundError."""
    global _shared
    path = _require(db_path())
    if _shared is not None:
        _shared.close()
    _shared = connect(path)


def shared() -> sqlite3.Connection:
    """서버가 쓰는 연결. `open_shared` 를 먼저 불러야 한다."""
    if _shared is None:
        raise RuntimeError("정보 DB 를 열지 않았습니다")
    return _shared


@contextmanager
def transaction() -> Iterator[sqlite3.Connection]:
    """안에서 쓴 것을 한꺼번에 저장한다. 오류가 나면 모두 되돌린다. 겹쳐 부르면 바깥 묶음에 합쳐진다."""
    conn = shared()
    if conn.in_transaction:
        yield conn
        return
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        yield conn


def _names(columns: tuple[str, ...]) -> str:
    """SQL 에 넣을 컬럼 이름 목록."""
    return ", ".join(f'"{c}"' for c in columns)


def read_items(conn: sqlite3.Connection, table: str) -> list[Any]:
    """표 전체를 `models.py` 형식의 dict 목록으로 읽는다.

    Args:
        conn: `connect` 로 연 연결.
        table: `COLUMNS` 의 표 이름.
    """
    columns = COLUMNS[table]
    rows = conn.execute(f'SELECT {_names(columns)} FROM {table} ORDER BY "seq"')
    items: list[dict[str, Any]] = [dict(zip(columns, row, strict=True)) for row in rows]
    if table == "actress":
        for item in items:
            item["favorite"] = bool(item["favorite"])
            item["otherNames"] = json.loads(item["otherNames"])
    elif table == "video":
        tags = {tag["id"]: tag for tag in read_items(conn, "tag")}
        videos = {}
        for item in items:
            item["tags"], item["likes"] = [], []
            videos[item["opus"]] = item
        for opus, tag_id in conn.execute('SELECT "opus", "tagId" FROM video_tag ORDER BY "seq"'):
            videos[opus]["tags"].append(dict(tags[tag_id]))
        for opus, time in conn.execute('SELECT "opus", "time" FROM video_like ORDER BY "seq"'):
            videos[opus]["likes"].append(time)
    return items


def save_item(conn: sqlite3.Connection, table: str, item: Any) -> None:
    """한 항목을 넣거나, 키가 같은 항목을 바꾼다. 영상의 태그 중 태그 표에 없는 것은 저장하지 않는다.

    Args:
        conn: `connect` 로 연 연결.
        table: `COLUMNS` 의 표 이름.
        item: `models.py` 형식의 dict.
    """
    columns = COLUMNS[table]
    values = [item[c] for c in columns]
    if table == "actress":
        i = columns.index("otherNames")
        values[i] = json.dumps(values[i], ensure_ascii=False)
    changes = ", ".join(f'"{c}" = excluded."{c}"' for c in columns[1:])
    conn.execute(
        f"INSERT INTO {table} ({_names(columns)}) VALUES ({', '.join('?' * len(columns))}) "
        f'ON CONFLICT ("{columns[0]}") DO UPDATE SET {changes}',
        values,
    )
    if table == "video":
        opus = item["opus"]
        conn.execute('DELETE FROM video_tag WHERE "opus" = ?', (opus,))
        conn.execute('DELETE FROM video_like WHERE "opus" = ?', (opus,))
        conn.executemany(
            'INSERT OR IGNORE INTO video_tag ("opus", "tagId") SELECT ?, "id" FROM tag WHERE "id" = ?',
            [(opus, tag["id"]) for tag in item["tags"]],
        )
        conn.executemany(
            'INSERT INTO video_like ("opus", "time") VALUES (?, ?)',
            [(opus, time) for time in item["likes"]],
        )


def delete_item(conn: sqlite3.Connection, table: str, key: Any) -> None:
    """키가 같은 항목을 지운다. 영상이나 태그를 지우면 둘 사이의 연결도 지워진다."""
    conn.execute(f'DELETE FROM {table} WHERE "{COLUMNS[table][0]}" = ?', (key,))


def read_histories(
    conn: sqlite3.Connection, where: str = "", params: tuple[Any, ...] = ()
) -> list[History]:
    """기록을 쌓인 순서로 읽는다. `where` 는 고를 조건(`WHERE …`)이고 없으면 전체."""
    sql = f'SELECT "date", "opus", "action", "desc" FROM history {where} ORDER BY "seq"'
    rows = conn.execute(sql, params)
    return [{"date": d, "opus": o, "action": a, "desc": s} for d, o, a, s in rows]


def add_history(conn: sqlite3.Connection, history: History) -> None:
    """기록 한 건을 더한다."""
    conn.execute(
        'INSERT INTO history ("date", "opus", "action", "desc") '
        "VALUES (:date, :opus, :action, :desc)",
        history,
    )
