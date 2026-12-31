"""정보 DB(flay-info.db)의 재생·수정 기록 → 검색용 history 테이블.

AI_PLAN.md §6.1 [3].
- ts 는 epoch milliseconds 로 저장 (other 테이블과 통일)
- INSERT OR IGNORE (PK = ts,opus,action 중복 안전)
- 전량 다시 적재, 누적 ts 최댓값 → state.history_csv.last_ts
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime

from packages.flay import info_db
from packages.indexer.db import connect, init_schema
from packages.indexer.state import update_stage

log = logging.getLogger(__name__)


@dataclass
class HistoryStats:
    rows: int = 0
    inserted: int = 0
    last_ts: int = 0
    skipped: int = 0


def run() -> HistoryStats:
    """기록을 모두 비우고 다시 넣는다. 날짜 형식이 틀린 기록은 건너뛴다. 반환 = 통계."""
    stats = HistoryStats()
    with info_db.snapshot(info_db.db_path()) as info:
        histories = info_db.read_histories(info)

    rows: list[tuple[int, str, str, str]] = []
    for h in histories:
        stats.rows += 1
        try:
            ts = int(datetime.strptime(h["date"], "%Y-%m-%d %H:%M:%S").timestamp() * 1000)
        except ValueError:
            stats.skipped += 1
            continue
        rows.append((ts, h["opus"], h["action"], h["desc"]))
        stats.last_ts = max(stats.last_ts, ts)

    conn = connect()
    init_schema(conn)
    with conn:
        conn.execute("DELETE FROM history")
        cur = conn.executemany(
            "INSERT OR IGNORE INTO history(ts, opus, action, payload) VALUES (?, ?, ?, ?)", rows
        )
        stats.inserted = max(cur.rowcount, 0)
    conn.close()

    update_stage(
        "history_csv",
        last_ts=stats.last_ts,
        rows=stats.rows,
        inserted=stats.inserted,
        skipped=stats.skipped,
    )
    return stats
