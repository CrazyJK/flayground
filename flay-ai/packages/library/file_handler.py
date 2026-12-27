"""작품 파일의 이동·이름 변경·삭제.

어떤 경우에도 하나뿐인 사본을 잃지 않는다 — 다른 파일을 덮어쓰지 않고, 원본은 새 자리에 온전히 놓인 뒤에만 지운다.
"""

from __future__ import annotations

import asyncio
import contextlib
import errno
import logging
import os
import re
import shutil
from collections.abc import Callable
from typing import Any, cast

from packages.library.errors import HttpError
from packages.library.flay_file import is_same_file
from packages.library.models import Flay
from packages.library.settings import ensure_writable, flay_config

log = logging.getLogger(__name__)

# Windows 파일 이름에 쓸 수 없는 문자. 경로 구분자가 있어 다른 폴더로 벗어나는 이름도 걸러진다
_FORBIDDEN = re.compile(r'[\\/:*?"<>|]')
# `[스튜디오][품번][제목][배우][발매일]번호.확장자`
_NUMBERED = re.compile(r"(?:\[[^\]]*\]){5}([0-9]*)\.[^.]+")


def full_name(flay: Flay) -> str:
    """확장자를 뺀 파일 이름 `[스튜디오][품번][제목][배우,배우][발매일]`."""
    actress = ",".join(flay["actressList"])
    return f"[{flay['studio']}][{flay['opus']}][{flay['title']}][{actress}][{flay['release']}]"


def _file_number(path: str) -> float:
    """파일 이름 끝의 번호. 번호가 없으면 0, 작품 파일 이름 형식이 아니면 무한대."""
    m = _NUMBERED.fullmatch(os.path.basename(path))
    return int(m.group(1) or 0) if m else float("inf")


def _rename_files(pairs: list[tuple[str, str]]) -> None:
    """여러 파일의 이름을 한 묶음으로 바꾼다. 하나라도 실패하면 이미 바꾼 이름을 되돌린다.

    Args:
        pairs: (원본, 대상) 경로 목록. 대상 자리에 다른 파일이 있으면 409.
    """
    steps = pairs
    # 번호를 다시 매길 때처럼 묶음 안의 다른 파일이 대상 이름을 쓰고 있을 수 있으면 임시 이름을 거친다
    if len(pairs) > 1 and any(os.path.exists(dest) for _, dest in pairs):
        steps = [(src, f"{dest}.renaming") for src, dest in pairs]
        steps += [(f"{dest}.renaming", dest) for _, dest in pairs]

    done: list[tuple[str, str]] = []
    try:
        for src, dest in steps:
            # 대소문자만 바뀌는 경우는 같은 파일이라 바꿔도 된다
            if os.path.exists(dest) and not is_same_file(src, dest):
                raise HttpError(409, f"같은 이름의 파일이 이미 있습니다: {dest}")
            os.rename(src, dest)  # os.replace 와 달리 Windows 에서 대상이 있으면 실패한다
            done.append((src, dest))
            log.info("[File] 이름 변경: %s -> %s", os.path.basename(src), os.path.basename(dest))
    except Exception as e:
        for src, dest in reversed(done):
            try:
                os.rename(dest, src)
            except OSError as undo_error:
                log.error("[File] 이름 되돌리기 실패: %s -> %s (%s)", dest, src, undo_error)
        if isinstance(e, HttpError):
            raise
        raise HttpError(500, f"이름 변경 실패: {e}") from e


def rename_flay(flay: Flay, **changes: Any) -> None:
    """작품의 모든 파일 이름을 바꾼다. 이름이 모두 바뀐 뒤에만 작품 객체를 갱신한다.

    Args:
        flay: 대상 작품.
        changes: 함께 바꿀 값(`studio`·`title`·`actressList`·`release`). 없으면 지금 값으로 파일 이름만 정리한다.
    """
    ensure_writable()
    name = full_name(cast(Flay, {**flay, **changes}))
    if _FORBIDDEN.search(name):
        raise HttpError(400, f"파일명에 쓸 수 없는 문자가 있습니다: {name}")

    new_files: dict[str, list[str]] = {}
    pairs: list[tuple[str, str]] = []
    for key, paths in cast(dict[str, list[str]], flay["files"]).items():
        new_files[key] = []
        # 목록은 이름순(1, 10, 2…)이라 기존 번호순으로 놓고 다시 매긴다. 번호를 모르는 파일은 뒤에 둔다
        for number, path in enumerate(sorted(paths, key=_file_number), start=1):
            tail = str(number) if len(paths) > 1 else ""
            filename = f"{name}{tail}{os.path.splitext(path)[1]}"
            new_path = os.path.join(os.path.dirname(path), filename)
            if path != new_path:
                pairs.append((path, new_path))
            new_files[key].append(new_path)

    _rename_files(pairs)
    cast(dict[str, Any], flay).update(changes)
    cast(dict[str, Any], flay["files"]).update(new_files)


def rename_flay_actress(flay: Flay, old_name: str, new_name: str) -> None:
    """작품의 배우 이름 하나를 바꾼다. 새 이름은 맨 뒤에 놓이고, 이미 있으면 하나만 남는다."""
    names = [a for a in flay["actressList"] if a != old_name]
    rename_flay(flay, actressList=list(dict.fromkeys([*names, new_name])))


async def move_file(path: str, folder: str) -> str:
    """파일을 폴더로 옮긴다. 폴더가 없으면 만든다.

    같은 이름의 다른 파일이 있으면 큰 쪽만 남긴다(크기가 같으면 이미 있던 쪽).

    Returns:
        옮긴 뒤의 경로.
    """
    ensure_writable()
    size = os.path.getsize(path)
    dest = os.path.normpath(os.path.join(folder, os.path.basename(path)))
    # 폴더 이름의 대소문자만 다른 경우처럼 이미 그 자리에 있는 파일이면, 아래의 정리가 유일한 사본을 지운다
    if is_same_file(path, dest):
        return dest
    os.makedirs(folder, exist_ok=True)

    place: Callable[[str, str], None] = os.rename  # 그사이 대상이 생겼으면 덮지 않고 실패한다
    if os.path.exists(dest):
        if size <= os.path.getsize(dest):
            os.remove(path)
            log.warning("[File] 대상 파일이 이미 있어 원본 삭제: %s", path)
            return dest
        log.warning("[File] 대상 파일이 작아 바꿈: %s", dest)
        place = os.replace
    try:
        place(path, dest)
    except OSError as e:
        if e.errno != errno.EXDEV:
            raise
        await asyncio.to_thread(_move_by_copy, path, dest, place)
    return dest


def _move_by_copy(path: str, dest: str, place: Callable[[str, str], None]) -> None:
    """다른 드라이브로 옮긴다. 임시 이름으로 복사해 크기를 확인하고 제자리에 놓은 뒤에만 원본을 지운다.

    Args:
        path: 원본 경로.
        dest: 대상 경로.
        place: 임시 파일을 대상 이름으로 바꾸는 함수(`os.rename` 또는 덮어쓰는 `os.replace`).
    """
    temp = f"{dest}.moving"
    try:
        shutil.copy2(path, temp)
        if os.path.getsize(temp) != os.path.getsize(path):
            raise OSError(f"복사한 파일의 크기가 다릅니다: {path} -> {dest}")
        place(temp, dest)
    except BaseException:
        with contextlib.suppress(OSError):
            os.remove(temp)
        raise
    os.remove(path)


async def delete_file(path: str) -> None:
    """파일을 지운다. `recyclebinUse` 면 지우는 대신 같은 드라이브의 휴지통 폴더로 옮긴다."""
    ensure_writable()
    if os.path.isdir(path):
        raise HttpError(500, f"디렉토리는 삭제할 수 없습니다: {path}")
    config = flay_config()
    if config["recyclebinUse"]:
        drive = os.path.splitdrive(os.path.abspath(path))[0]
        await move_file(path, os.path.join(drive + os.sep, config["recyclebin"]))
    else:
        os.remove(path)
    log.warning("[File] 파일 삭제: %s", path)


async def move_flay_files(flay: Flay, folder: str) -> None:
    """작품의 모든 파일을 한 폴더로 옮기고 `files` 의 경로를 새 위치로 바꾼다."""
    for paths in cast(dict[str, list[str]], flay["files"]).values():
        for i, path in enumerate(paths):
            paths[i] = await move_file(path, folder)
