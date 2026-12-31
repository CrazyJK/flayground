"""정보 DB(flay-info.db) — 영상·배우·제작사·태그·태그 그룹과 재생·수정 기록의 표와 읽기·쓰기.

컬럼 이름은 `models.py` 의 키와 같다. 이름은 대소문자를 구분해 저장한다(대소문자만 다른 품번·제작사가 있다).
목록은 넣은 순서(`seq`)로 돌려준다.
"""

from __future__ import annotations

import json
import sqlite3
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


def db_path() -> Path:
    """정보 DB 의 경로."""
    return data_dir() / "flay-info.db"


def connect(path: Path) -> sqlite3.Connection:
    """DB 를 연다. 파일이나 표가 없으면 만든다. 쓰기는 `with conn:` 으로 묶는다."""
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=5.0)
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(_SCHEMA)
    return conn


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


def read_histories(conn: sqlite3.Connection) -> list[History]:
    """기록 전체를 쌓인 순서로 읽는다."""
    rows = conn.execute('SELECT "date", "opus", "action", "desc" FROM history ORDER BY "seq"')
    return [{"date": d, "opus": o, "action": a, "desc": s} for d, o, a, s in rows]


def add_history(conn: sqlite3.Connection, history: History) -> None:
    """기록 한 건을 더한다."""
    conn.execute(
        'INSERT INTO history ("date", "opus", "action", "desc") '
        "VALUES (:date, :opus, :action, :desc)",
        history,
    )
