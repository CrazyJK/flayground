"""첨부 파일 — `attachPath/<id>/` 에 파일과 정보 파일(`attach.json`)을 둔다."""

from __future__ import annotations

import json
import os
import re
import secrets
import shutil
from pathlib import Path
from typing import IO, Any

from packages.library.errors import HttpError
from packages.library.models import now_ms
from packages.library.settings import ensure_writable, flay_config

_META = "attach.json"
_DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz"


def new_id() -> str:
    """현재 시각(36진수)에 무작위 6자를 붙인 식별자."""
    value, stamp = now_ms(), ""
    while value:
        value, digit = divmod(value, 36)
        stamp = _DIGITS[digit] + stamp
    return stamp + "".join(secrets.choice(_DIGITS) for _ in range(6))


def _folder(attach_id: str) -> Path:
    return Path(flay_config()["attachPath"]) / attach_id


def load(attach_id: object) -> dict[str, Any] | None:
    """첨부 정보. 없거나 id 가 폴더 이름 하나가 아니면 None."""
    if (
        not isinstance(attach_id, str)
        or attach_id in ("", ".", "..")
        or re.search(r"[/\\:]", attach_id)
    ):
        return None
    path = _folder(attach_id) / _META
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def save(attach: dict[str, Any]) -> None:
    """첨부 정보를 쓴다."""
    ensure_writable()
    folder = _folder(attach["id"])
    folder.mkdir(parents=True, exist_ok=True)
    text = json.dumps(attach, ensure_ascii=False, indent=2)
    (folder / _META).write_text(text, encoding="utf-8", newline="\n")


def safe_name(filename: str) -> str:
    """올린 파일 이름에서 폴더 부분을 뗀다. 첨부 폴더에 그대로 만들 수 없는 이름이면 400."""
    name = re.split(r"[/\\]", filename)[-1]
    # Windows 는 끝의 점·공백을 떼고 만들므로 떼어 낸 이름으로 정보 파일과 비교한다
    trimmed = name.rstrip(" .")
    if not trimmed or ":" in name or "\0" in name or trimmed.lower() == _META:
        raise HttpError(400, f"사용할 수 없는 파일 이름입니다: {filename}")
    return name


def store(attach_id: str, name: str, source: IO[bytes]) -> dict[str, Any]:
    """파일 하나를 첨부 폴더에 복사한다. 첨부 정보에는 넣지 않는다.

    같은 이름의 파일이 있으면 덮어쓰지 않고 번호를 붙인 파일에 쓴다.

    Args:
        attach_id: 첨부 식별자(있는 첨부여야 한다).
        name: `safe_name` 을 거친 파일 이름.
        source: 올린 내용.

    Returns:
        첨부 정보의 `files` 에 넣을 항목.
    """
    ensure_writable()
    stem, ext = os.path.splitext(name)
    dest = _folder(attach_id) / name
    number = 0
    while True:
        try:
            with dest.open("xb") as target:
                shutil.copyfileobj(source, target)
            break
        except FileExistsError:
            number += 1
            dest = _folder(attach_id) / f"{stem} ({number}){ext}"
    return {
        "id": new_id(),
        "name": name,
        "size": dest.stat().st_size,
        "filePath": os.path.normpath(dest),
    }
