"""재생·수정 기록(history.csv)."""

from __future__ import annotations

import logging
from pathlib import Path

from packages.library.models import History
from packages.library.settings import ensure_writable, info_path

log = logging.getLogger(__name__)

_list: list[History] = []
# 품번 → 마지막 PLAY 기록
_last_play: dict[str, History] = {}


def _path() -> Path:
    return info_path("history.csv")


def load() -> None:
    """CSV 를 읽는다. 한 줄은 `날짜, 품번, 동작, 설명`(설명에는 쉼표가 들어갈 수 있다)."""
    _list.clear()
    _last_play.clear()
    if not _path().exists():
        log.warning("[History] 파일 없음: %s", _path())
        return
    # \x1c 같은 문자를 줄바꿈으로 보지 않도록 splitlines 대신 \n 으로만 나눈다
    for line in _path().read_text(encoding="utf-8-sig").split("\n"):
        if not line.strip():
            continue
        parts = [p.strip() for p in line.strip().split(",")] + ["", "", ""]
        desc = ",".join(parts[3:-3]).strip()
        _add({"date": parts[0], "opus": parts[1], "action": parts[2], "desc": desc})
    log.info("[History] %5d 건", len(_list))


def _add(history: History) -> None:
    _list.append(history)
    if history["action"] == "PLAY":
        _last_play[history["opus"]] = history


def all_histories() -> list[History]:
    return _list


def save(history: History) -> None:
    """메모리와 파일 끝에 한 줄을 더한다."""
    ensure_writable()
    _add(history)
    line = f"{history['date']}, {history['opus']}, {history['action']}, {history['desc']}\r\n"
    with _path().open("a", encoding="utf-8", newline="") as f:
        f.write(line)


def find_last_play(opus: str) -> History | None:
    return _last_play.get(opus)


def search(query: str) -> list[History]:
    """날짜·설명은 부분 일치, 품번·동작은 완전 일치."""
    return [
        h for h in _list
        if query in h["date"] or h["opus"] == query or h["action"] == query or query in h["desc"]
    ]  # fmt: skip
