"""대화(talk) 저장소: 세션·메시지·프로필·인물 CRUD. 호출마다 connect() 하고 try/finally 로 닫는다."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any

from packages.indexer.db import connect
from packages.settings import load_config, repo_path

# 첨부 파일 URL 접두사 — 파일명은 내용 SHA1 + 확장자
ASSET_URL_PREFIX = "/static/talk-assets/"


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _rows(rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
    return [dict(r) for r in rows]


def assets_dir() -> Path:
    """첨부 사진·동영상 저장 폴더(config data.talk_assets, 기본 data/talk_assets)."""
    return repo_path(load_config()["data"].get("talk_assets", "data/talk_assets"))


# --- 세션 ---------------------------------------------------------


def create_session() -> dict[str, Any]:
    """빈 세션 생성 → {id, title, updated_at, message_count: 0}."""
    now = _now()
    conn = connect()
    try:
        cur = conn.execute(
            "INSERT INTO talk_sessions(title, created_at, updated_at) VALUES('', ?, ?)", (now, now)
        )
        conn.commit()
        return {"id": cur.lastrowid, "title": "", "updated_at": now, "message_count": 0}
    finally:
        conn.close()


def list_sessions() -> list[dict[str, Any]]:
    """세션 목록(updated_at 내림차순) — {id, title, updated_at, message_count}."""
    conn = connect()
    try:
        return _rows(
            conn.execute(
                "SELECT s.id, s.title, s.updated_at, "
                "(SELECT COUNT(*) FROM talk_messages m WHERE m.session_id = s.id) AS message_count "
                "FROM talk_sessions s ORDER BY s.updated_at DESC, s.id DESC"
            ).fetchall()
        )
    finally:
        conn.close()


def get_session(session_id: int) -> dict[str, Any] | None:
    """세션 행 전체(요약·토큰 포함). 없으면 None."""
    conn = connect()
    try:
        r = conn.execute("SELECT * FROM talk_sessions WHERE id = ?", (session_id,)).fetchone()
        return dict(r) if r else None
    finally:
        conn.close()


def rename_session(session_id: int, title: str) -> None:
    """세션 이름 변경(updated_at 은 건드리지 않는다)."""
    conn = connect()
    try:
        conn.execute("UPDATE talk_sessions SET title = ? WHERE id = ?", (title, session_id))
        conn.commit()
    finally:
        conn.close()


def delete_session(session_id: int) -> None:
    """세션과 그 메시지 삭제. 첨부 파일도 지운다(다른 대화가 같은 파일을 쓰면 남긴다)."""
    conn = connect()
    try:
        rows = conn.execute(
            "SELECT attachments FROM talk_messages WHERE session_id = ? AND attachments != '[]'",
            (session_id,),
        ).fetchall()
        names = {a["url"].rsplit("/", 1)[-1] for r in rows for a in json.loads(r["attachments"])}
        conn.execute("DELETE FROM talk_messages WHERE session_id = ?", (session_id,))
        conn.execute("DELETE FROM talk_sessions WHERE id = ?", (session_id,))
        conn.commit()
        for name in names:
            used = conn.execute(
                "SELECT 1 FROM talk_messages WHERE attachments LIKE ? LIMIT 1", (f"%{name}%",)
            ).fetchone()
            if not used:
                (assets_dir() / name).unlink(missing_ok=True)
    finally:
        conn.close()


def update_session(session_id: int, **fields: Any) -> None:
    """세션 컬럼 갱신(summary·summary_upto·last_prompt_tokens·title·updated_at·imagine 만 허용)."""
    allowed = {"summary", "summary_upto", "last_prompt_tokens", "title", "updated_at", "imagine"}
    bad = set(fields) - allowed
    if bad:
        raise ValueError(f"허용되지 않는 컬럼: {bad}")
    if not fields:
        return
    sets = ", ".join(f"{k} = ?" for k in fields)
    conn = connect()
    try:
        conn.execute(f"UPDATE talk_sessions SET {sets} WHERE id = ?", (*fields.values(), session_id))
        conn.commit()
    finally:
        conn.close()


# --- 메시지 -------------------------------------------------------


def add_message(
    session_id: int, role: str, content: str, attachments: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    """메시지 추가 → {id, role, content, created_at, attachments}.

    attachments: [{"kind": "image"|"video", "url", "caption"}] (없으면 빈 목록).
    """
    now = _now()
    attachments = attachments or []
    conn = connect()
    try:
        cur = conn.execute(
            "INSERT INTO talk_messages(session_id, role, content, created_at, attachments) "
            "VALUES(?,?,?,?,?)",
            (session_id, role, content, now, json.dumps(attachments, ensure_ascii=False)),
        )
        conn.commit()
        return {
            "id": cur.lastrowid,
            "role": role,
            "content": content,
            "created_at": now,
            "attachments": attachments,
        }
    finally:
        conn.close()


def set_attachments(message_id: int, attachments: list[dict[str, Any]]) -> None:
    """메시지의 첨부 목록을 바꾼다(묘사를 채운 뒤 다시 저장할 때 쓴다)."""
    conn = connect()
    try:
        conn.execute(
            "UPDATE talk_messages SET attachments = ? WHERE id = ?",
            (json.dumps(attachments, ensure_ascii=False), message_id),
        )
        conn.commit()
    finally:
        conn.close()


def list_messages(session_id: int, after_id: int = 0) -> list[dict[str, Any]]:
    """세션 메시지(id 오름차순) — {id, role, content, created_at, attachments}. after_id 보다 큰 id 만."""
    conn = connect()
    try:
        msgs = _rows(
            conn.execute(
                "SELECT id, role, content, created_at, attachments FROM talk_messages "
                "WHERE session_id = ? AND id > ? ORDER BY id",
                (session_id, after_id),
            ).fetchall()
        )
    finally:
        conn.close()
    for m in msgs:
        m["attachments"] = json.loads(m["attachments"])
    return msgs


def delete_last_assistant(session_id: int) -> bool:
    """마지막 메시지가 assistant 면 삭제하고 True."""
    conn = connect()
    try:
        r = conn.execute(
            "SELECT id, role FROM talk_messages WHERE session_id = ? ORDER BY id DESC LIMIT 1",
            (session_id,),
        ).fetchone()
        if not r or r["role"] != "assistant":
            return False
        conn.execute("DELETE FROM talk_messages WHERE id = ?", (r["id"],))
        conn.commit()
        return True
    finally:
        conn.close()


# --- 프로필 · 인물 ------------------------------------------------


# 프로필 키: persona(성격·말투) · me(내 정보) · imagine(상상 지시문) · imagine_tail(상상 모드에서 마지막 말 뒤에 붙는 지시)
# · emphasis(화면에서 강조색으로 칠할 단어 목록 — 모델에는 보내지 않는다)
PROFILE_KEYS = ("persona", "me", "imagine", "imagine_tail", "emphasis")


def get_profile() -> dict[str, str]:
    """PROFILE_KEYS 를 키로 하는 dict — 저장된 적 없는 키는 빈 문자열."""
    conn = connect()
    try:
        rows = conn.execute("SELECT key, value FROM talk_profile").fetchall()
    finally:
        conn.close()
    d = {r["key"]: r["value"] for r in rows}
    return {k: d.get(k, "") for k in PROFILE_KEYS}


def set_profile(**fields: str) -> None:
    """프로필 저장(upsert) — 넘긴 키만 바꾼다. 키는 PROFILE_KEYS 중에서."""
    bad = set(fields) - set(PROFILE_KEYS)
    if bad:
        raise ValueError(f"허용되지 않는 프로필 키: {bad}")
    now = _now()
    conn = connect()
    try:
        for k, v in fields.items():
            conn.execute(
                "INSERT INTO talk_profile(key, value, updated_at) VALUES(?,?,?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value, "
                "updated_at = excluded.updated_at",
                (k, v, now),
            )
        conn.commit()
    finally:
        conn.close()


def list_persons() -> list[dict[str, Any]]:
    """인물 목록 — {id, name, nickname, info}(id 오름차순)."""
    conn = connect()
    try:
        return _rows(
            conn.execute("SELECT id, name, nickname, info FROM talk_persons ORDER BY id").fetchall()
        )
    finally:
        conn.close()


def add_person(name: str, nickname: str, info: str) -> dict[str, Any]:
    """인물 추가(이름·별명·정보는 strip 해 저장) → {id, name, nickname, info}."""
    name, nickname, info = name.strip(), nickname.strip(), info.strip()
    conn = connect()
    try:
        cur = conn.execute(
            "INSERT INTO talk_persons(name, nickname, info, updated_at) VALUES(?,?,?,?)",
            (name, nickname, info, _now()),
        )
        conn.commit()
        return {"id": cur.lastrowid, "name": name, "nickname": nickname, "info": info}
    finally:
        conn.close()


def update_person(person_id: int, name: str, nickname: str, info: str) -> bool:
    """인물 수정(이름·별명·정보는 strip 해 저장). 대상이 없으면 False."""
    conn = connect()
    try:
        cur = conn.execute(
            "UPDATE talk_persons SET name = ?, nickname = ?, info = ?, updated_at = ? WHERE id = ?",
            (name.strip(), nickname.strip(), info.strip(), _now(), person_id),
        )
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def delete_person(person_id: int) -> None:
    """인물 삭제."""
    conn = connect()
    try:
        conn.execute("DELETE FROM talk_persons WHERE id = ?", (person_id,))
        conn.commit()
    finally:
        conn.close()
