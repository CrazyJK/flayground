"""이미지 폴더(`imagePaths`)의 이미지 목록과 폴더 감시.

목록의 번호(`idx`)는 목록 안의 순서라서 삭제하거나 다시 읽으면 바뀐다.
"""

from __future__ import annotations

import asyncio
import logging
import os
import random
import re
import shutil
import time
from typing import BinaryIO, TypedDict

from watchfiles import Change, awatch

from packages.library import flay_file
from packages.library.errors import HttpError
from packages.library.flay_source import list_files
from packages.library.settings import ensure_writable, flay_config

log = logging.getLogger(__name__)

RELOAD_SECONDS = 30


class Image(TypedDict):
    """이미지 하나. 키 이름은 `/api/v1/images` 응답과 같다."""

    idx: int
    name: str
    path: str
    length: int
    modified: float
    file: str


_images: list[Image] = []
_changed = False


def _scan(folders: list[str]) -> list[Image]:
    """폴더들을 하위까지 훑어 이미지 목록을 만든다."""
    result: list[Image] = []
    for folder in folders:
        before = len(result)
        for path, stat in list_files(folder).items():
            if not flay_file.is_image(path):
                continue
            parent, filename = os.path.split(path)
            result.append(
                {
                    "idx": len(result),
                    "name": os.path.splitext(filename)[0],
                    "path": parent,
                    "length": stat.st_size,
                    "modified": stat.st_mtime_ns / 1e6,
                    "file": path,
                }
            )
        log.info("[Image] %5d 파일    - %s", len(result) - before, folder)
    return result


async def load() -> None:
    """목록을 다시 읽는다. 훑기가 끝난 뒤 교체하므로 도중에 실패하면 이전 목록이 남는다."""
    global _images
    _images = await asyncio.to_thread(_scan, flay_config()["imagePaths"])
    log.info("[Image] %5d Image", len(_images))


def all_images() -> list[Image]:
    return _images


def get(idx: int | None) -> Image:
    """번호로 찾는다. 번호가 아니거나 범위 밖이면 404."""
    if idx is None or not 0 <= idx < len(_images):
        raise HttpError(404, f"Image not found: idx={'NaN' if idx is None else idx}")
    return _images[idx]


def pick_random() -> Image:
    """아무 이미지 하나. 목록이 비면 404."""
    if not _images:
        raise HttpError(404, "이미지가 없습니다")
    return random.choice(_images)


def delete(idx: int | None) -> None:
    """목록에서 빼고 번호를 다시 매긴 뒤 파일을 지운다. 파일 삭제 실패는 기록만 한다."""
    ensure_writable()
    image = get(idx)
    _images.remove(image)
    for i, other in enumerate(_images):
        other["idx"] = i
    try:
        os.remove(image["file"])
    except OSError as e:
        log.error("[Image] 파일 삭제 실패: %s (%s)", image["file"], e)


def save_upload(filename: str, source: BinaryIO) -> Image:
    """올린 파일을 첫 이미지 폴더의 `_upload` 에 저장한다. 작업 스레드에서 불러도 된다.

    Args:
        filename: 올린 쪽의 파일 이름. 경로가 붙어 있으면 이름만 쓴다.
        source: 파일 내용.

    Returns:
        저장한 파일의 정보. `name` 은 확장자를 포함한 원래 이름이고 `idx` 는 호출한 쪽이 정한다.
    """
    ensure_writable()
    name = re.split(r"[\\/]", filename)[-1]
    folder = os.path.normpath(os.path.join(flay_config()["imagePaths"][0], "_upload"))
    now = int(time.time() * 1000)
    path = os.path.join(folder, f"{now}-{random.randrange(10**9)}.{name}")
    with open(path, "xb") as out:
        shutil.copyfileobj(source, out)
    return {
        "idx": 0,
        "name": name,
        "path": folder,
        "length": os.path.getsize(path),
        "modified": now,
        "file": path,
    }


def mark_changed() -> None:
    """다음 확인 때 목록을 다시 읽게 한다."""
    global _changed
    _changed = True


async def reload_if_changed() -> None:
    """바뀐 것이 있으면 다시 읽는다. 실패하면 다음 확인 때 다시 시도한다."""
    global _changed
    if not _changed:
        return
    # 읽는 동안 생긴 변경은 다음 확인 때 반영되도록 먼저 내린다
    _changed = False
    log.info("[Image] 변경 감지, 리로드")
    try:
        await load()
    except OSError as e:
        _changed = True
        log.error("[Image] 리로드 실패: %s", e)


def _is_relevant(change: Change, path: str) -> bool:
    """이미지의 추가·삭제만 본다. 폴더를 통째로 옮기면 폴더만 알려 오므로 확장자 없는 경로도 포함한다."""
    return change != Change.modified and (flay_file.is_image(path) or not flay_file.file_ext(path))


async def _watch(folders: list[str]) -> None:
    async for changes in awatch(*folders, watch_filter=_is_relevant):
        for change, path in changes:
            log.info("[DirectoryWatcher] %s: %s", change.name, path)
        mark_changed()


async def start() -> None:
    """목록을 적재하고 폴더를 감시한다. 30초마다 바뀐 것을 반영하며, 태스크를 취소하면 멈춘다."""
    try:
        await load()
    except OSError as e:
        log.error("[Image] 적재 실패: %s", e)
        mark_changed()
    folders = [f for f in flay_config()["imagePaths"] if os.path.isdir(f)]
    async with asyncio.TaskGroup() as tasks:
        if folders:
            log.info("[DirectoryWatcher] 감시 시작: %s", ", ".join(folders))
            tasks.create_task(_watch(folders))
        while True:
            await asyncio.sleep(RELOAD_SECONDS)
            await reload_if_changed()
