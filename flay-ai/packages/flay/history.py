"""재생·수정 기록 — 정보 DB 의 `history` 표. 쌓인 순서로 돌려준다."""

from __future__ import annotations

from packages.flay import info_db
from packages.flay.models import History
from packages.flay.settings import ensure_writable


def all_histories() -> list[History]:
    return info_db.read_histories(info_db.shared())


def save(history: History) -> None:
    """한 건을 더한다."""
    ensure_writable()
    with info_db.transaction() as conn:
        info_db.add_history(conn, history)


def find_last_play(opus: str) -> History | None:
    """마지막에 쌓인 재생 기록."""
    where = """WHERE "seq" = (
        SELECT max("seq") FROM history WHERE "opus" = ? AND "action" = 'PLAY')"""
    return next(iter(info_db.read_histories(info_db.shared(), where, (opus,))), None)


def find_by_action(action: str, since: str = "") -> list[History]:
    """동작이 같고 날짜가 `since`(`yyyy-MM-dd`) 부터인 기록."""
    where = 'WHERE "action" = ? AND "date" >= ?'
    return info_db.read_histories(info_db.shared(), where, (action, since))


def search(query: str) -> list[History]:
    """날짜·설명은 부분 일치(대소문자 구분), 품번·동작은 완전 일치."""
    where = 'WHERE instr("date", ?) OR "opus" = ? OR "action" = ? OR instr("desc", ?)'
    return info_db.read_histories(info_db.shared(), where, (query,) * 4)
