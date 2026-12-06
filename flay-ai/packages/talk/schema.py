"""대화(talk) 스키마: 일기·영상 스키마와 같은 flay.db 를 쓰되 테이블은 분리. 멱등."""

from __future__ import annotations

import sqlite3

TALK_SCHEMA = """
-- 대화 세션. summary_upto = 요약에 반영된 마지막 메시지 id(이 id 이하는 모델 입력에서 제외),
-- last_prompt_tokens = 직전 응답의 prompt_eval_count + eval_count(요약 시점 판단용 근사치),
-- imagine = '상상해서 답하기' 스위치(1 이면 이 대화에서 모델이 장면을 지어내며 이야기를 끌고 간다)
CREATE TABLE IF NOT EXISTS talk_sessions (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  title               TEXT NOT NULL DEFAULT '',
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  summary             TEXT NOT NULL DEFAULT '',
  summary_upto        INTEGER NOT NULL DEFAULT 0,
  last_prompt_tokens  INTEGER NOT NULL DEFAULT 0,
  imagine             INTEGER NOT NULL DEFAULT 0
);

-- 대화 메시지: role = 'user' | 'assistant'
-- attachments = 첨부 사진·동영상 JSON 배열 [{kind: 'image'|'video', url, caption}]
--   url = /static/talk-assets/<sha1>.<확장자>(파일은 data/talk_assets), caption = 비전 모델 묘사
CREATE TABLE IF NOT EXISTS talk_messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id   INTEGER NOT NULL,
  role         TEXT NOT NULL,
  content      TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  attachments  TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_talk_msg_session ON talk_messages(session_id);

-- 프로필: key = 'persona'(챗봇 성격·말투) | 'me'(사용자 기본 정보)
CREATE TABLE IF NOT EXISTS talk_profile (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- 자주 언급하는 인물
CREATE TABLE IF NOT EXISTS talk_persons (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  nickname    TEXT NOT NULL DEFAULT '',
  info        TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL
);
"""


def init_talk_schema(conn: sqlite3.Connection) -> None:
    """대화 테이블 생성(멱등) + 마이그레이션. 매 기동마다 호출해도 안전."""
    conn.executescript(TALK_SCHEMA)
    # 기존 DB 마이그레이션: 없는 컬럼 추가(CREATE TABLE IF NOT EXISTS 는 컬럼 추가 안 함)
    cols = {r[1] for r in conn.execute("PRAGMA table_info(talk_persons)")}
    if "nickname" not in cols:
        conn.execute("ALTER TABLE talk_persons ADD COLUMN nickname TEXT NOT NULL DEFAULT ''")
    cols = {r[1] for r in conn.execute("PRAGMA table_info(talk_messages)")}
    if "attachments" not in cols:
        conn.execute("ALTER TABLE talk_messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'")
    cols = {r[1] for r in conn.execute("PRAGMA table_info(talk_sessions)")}
    if "imagine" not in cols:
        conn.execute("ALTER TABLE talk_sessions ADD COLUMN imagine INTEGER NOT NULL DEFAULT 0")
    conn.commit()
