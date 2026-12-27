"""브라우저 푸시 — 구독 저장과 VAPID 알림 발송.

키는 `data_dir/webpush.json`(`publicKey`·`privateKey`·`subject`)에서 읽는다. 파일이 없으면 푸시를 끈다.
"""

from __future__ import annotations

import json
import logging
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from packages.library import events
from packages.library.errors import HttpError
from packages.library.settings import data_dir, ensure_writable, is_writable

log = logging.getLogger(__name__)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS push_subscription (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
)
"""

# 알림을 보내는 쪽을 막지 않도록 발송은 따로 돈다
_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="web-push")


def _db_path() -> Path:
    return data_dir() / "push-subscriptions.db"


def _writer() -> sqlite3.Connection:
    """쓰기 연결. 표가 없으면 만든다."""
    ensure_writable()
    path = _db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=5.0)
    conn.execute(_SCHEMA)
    return conn


def _query(where: str = "", params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    """구독 조회. 파일이나 표가 아직 없으면 빈 목록."""
    path = _db_path()
    if not path.exists():
        return []
    with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True, timeout=5.0)) as conn:
        conn.row_factory = sqlite3.Row
        try:
            rows = conn.execute(
                f"SELECT endpoint, p256dh, auth FROM push_subscription {where}", params
            )
            return [dict(r) for r in rows]
        except sqlite3.OperationalError as e:
            if "no such table" not in str(e):
                raise
            return []


def subscribe(user_id: str, subscription: dict[str, Any]) -> None:
    """구독을 저장한다. 같은 endpoint 가 있으면 사용자·키를 바꾼다."""
    keys = subscription["keys"]
    now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    with closing(_writer()) as conn, conn:
        conn.execute(
            "INSERT INTO push_subscription (user_id, endpoint, p256dh, auth, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, "
            "p256dh = excluded.p256dh, auth = excluded.auth, updated_at = excluded.updated_at",
            (user_id, subscription["endpoint"], keys["p256dh"], keys["auth"], now, now),
        )


def unsubscribe(endpoint: str) -> None:
    with closing(_writer()) as conn, conn:
        conn.execute("DELETE FROM push_subscription WHERE endpoint = ?", (endpoint,))


def find_subscription(user_id: str) -> dict[str, Any] | None:
    """사용자의 첫 구독을 브라우저 형식으로 돌려준다."""
    rows = _query("WHERE user_id = ? ORDER BY id LIMIT 1", (user_id,))
    if not rows:
        return None
    row = rows[0]
    return {"endpoint": row["endpoint"], "keys": {"p256dh": row["p256dh"], "auth": row["auth"]}}


def _vapid() -> dict[str, str] | None:
    """VAPID 설정. 파일이 없거나 키가 비었으면 None."""
    path = data_dir() / "webpush.json"
    if not path.exists():
        return None
    config: dict[str, str] = json.loads(path.read_text(encoding="utf-8"))
    return config if config.get("publicKey") and config.get("privateKey") else None


def public_key() -> str:
    """VAPID 공개 키. 푸시가 꺼져 있으면 503."""
    config = _vapid()
    if config is None:
        raise HttpError(503, "Web Push 가 꺼져 있습니다 (data_dir/webpush.json 필요)")
    return config["publicKey"]


def broadcast(title: str, body: str, data: dict[str, Any] | None = None) -> None:
    """모든 구독에 보낸다. 만료된 구독(404·410)은 지운다. 푸시가 꺼져 있으면 아무 일도 하지 않는다."""
    config = _vapid()
    if config is None:
        return
    subscriptions = _query()
    if not subscriptions:
        return
    try:
        from pywebpush import webpush
    except ImportError as e:
        raise HttpError(503, "pywebpush 가 필요합니다 (flay-ai/.venv 에 pywebpush 설치)") from e
    payload: dict[str, Any] = {"title": title, "body": body, "icon": "/dist/favicon/flay.png"}
    if data:
        payload["data"] = data
    message = json.dumps(payload, ensure_ascii=False)
    for sub in subscriptions:
        try:
            webpush(
                subscription_info={
                    "endpoint": sub["endpoint"],
                    "keys": {"p256dh": sub["p256dh"], "auth": sub["auth"]},
                },
                data=message,
                vapid_private_key=config["privateKey"],
                vapid_claims={"sub": config["subject"]},
                timeout=30,
            )
        except Exception as e:
            status = getattr(getattr(e, "response", None), "status_code", None)
            if status in (404, 410) and is_writable():
                unsubscribe(sub["endpoint"])
                log.info("[WebPush] 만료된 구독 삭제: %s...", sub["endpoint"][:50])
            else:
                log.error("[WebPush] 발송 실패 (%s): %s", status, e)


def _send_notice(message: str, timestamp: int) -> None:
    try:
        broadcast("🔔 중요 알림", message, {"type": "Notice", "timestamp": timestamp})
    except Exception as e:
        log.error("[WebPush] 알림 발송 실패: %s", e)


def _on_notice(message: str) -> None:
    _executor.submit(_send_notice, message, int(time.time() * 1000))


def init() -> None:
    """`Notice` 알림을 푸시로도 보내도록 등록한다. 기동할 때 부른다."""
    events.set_notice_handler(_on_notice)
    if _vapid() is None:
        log.warning("[WebPush] VAPID 키가 없어 Web Push 가 꺼져 있습니다")
