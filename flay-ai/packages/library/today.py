"""오늘의 선택 — `todayisPaths` 의 영상 파일 목록."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
from typing import TypedDict

from packages.library import flay_file
from packages.library.flay_source import list_files
from packages.library.settings import ensure_writable, flay_config

log = logging.getLogger(__name__)


class TodayPick(TypedDict):
    """영상 하나. 키 이름은 `/api/v1/today-picks` 응답과 같다."""

    uuid: str
    fileName: str
    filePath: str
    fileLength: int


# 마지막으로 목록을 내준 때의 uuid → 항목 (스트리밍은 여기 있는 것만 보낸다)
_listed: dict[str, TodayPick] = {}


def pick_id(file_path: str) -> str:
    """경로의 SHA-256 앞 32자리. 같은 경로는 목록을 다시 받아도 같은 값이다."""
    return hashlib.sha256(file_path.encode()).hexdigest()[:32]


def scan() -> list[TodayPick]:
    """폴더를 하위까지 훑어 영상 파일 목록을 만든다."""
    return [
        {
            "uuid": pick_id(path),
            "fileName": os.path.basename(path),
            "filePath": path,
            "fileLength": stat.st_size,
        }
        for folder in flay_config()["todayisPaths"]
        for path, stat in list_files(folder).items()
        if flay_file.is_video(path)
    ]


async def refresh() -> list[TodayPick]:
    """목록을 다시 읽고 스트리밍 대상을 갱신한다."""
    found = await asyncio.to_thread(scan)
    _listed.clear()
    _listed.update((pick["uuid"], pick) for pick in found)
    return found


def find(uuid: str) -> TodayPick | None:
    """마지막 목록에서 찾는다."""
    return _listed.get(uuid)


async def is_listed(file_path: object) -> bool:
    """지금 폴더에 있는 영상의 경로인지. 재생·삭제 요청이 다른 파일을 가리키지 못하게 확인한다."""
    return any(pick["filePath"] == file_path for pick in await asyncio.to_thread(scan))


def delete(file_path: str) -> None:
    """파일을 지운다. `is_listed` 로 확인한 경로만 넘긴다."""
    ensure_writable()
    os.remove(file_path)
    log.info("[Todayis] 삭제: %s", file_path)
