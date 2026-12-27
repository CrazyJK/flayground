"""외부 프로그램 실행 — 재생기·자막 편집기·그림판·탐색기."""

from __future__ import annotations

import logging
import os
import subprocess

from packages.library import events
from packages.library.errors import HttpError
from packages.library.models import Flay
from packages.library.settings import ensure_writable, flay_config

log = logging.getLogger(__name__)


def _launch(command: list[str] | str) -> None:
    """프로그램을 서버와 분리해 띄우고 기다리지 않는다. 띄우지 못하면 로그만 남긴다.

    Args:
        command: 프로그램과 인자 배열. 문자열이면 따옴표 처리 없이 그대로 명령줄이 된다.
    """
    ensure_writable()
    log.info("[Action] 실행: %s", command)
    try:
        subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP,
        )
    except OSError as e:
        log.error("[Action] 실행 오류: %s", e)


def play(flay: Flay, seek_time: float) -> None:
    """첫 번째 영상을 재생한다.

    Args:
        flay: 대상 작품.
        seek_time: 시작 위치(초). 음수면 위치를 지정하지 않는다.
    """
    if not flay["files"]["movie"]:
        raise HttpError(500, "영상 파일이 없습니다")
    command = [flay_config()["playerApp"], flay["files"]["movie"][0]]
    if seek_time >= 0:
        seconds = int(seek_time)
        ms = int((seek_time - seconds) * 1000)
        command.append(
            f"/seek={seconds // 3600:02d}:{seconds // 60 % 60:02d}:{seconds % 60:02d}.{ms:03d}"
        )
    _launch(command)
    events.send(flay)


def play_file(path: str) -> None:
    """작품이 아닌 영상 파일을 재생한다."""
    _launch([flay_config()["playerApp"], path])


def edit(flay: Flay) -> None:
    """첫 번째 자막을 편집기로 연다."""
    if not flay["files"]["subtitles"]:
        raise HttpError(500, "자막 파일이 없습니다")
    _launch([flay_config()["editorApp"], flay["files"]["subtitles"][0]])
    events.send(flay)


def paint(image_path: str) -> None:
    """이미지를 그림판으로 연다."""
    _launch([flay_config()["paintApp"], image_path])


def open_folder(path: str) -> None:
    """탐색기를 열어 파일(폴더)을 선택해 보여 준다."""
    # 탐색기는 `/select,"경로"` 형태만 알아듣는데 인자 배열로 넘기면 `"/select,경로"` 로 감싸이므로 명령줄을 직접 만든다.
    # 셸을 거치지 않아 & 등은 해석되지 않고, 경로에 올 수 없는 따옴표만 뺀다
    target = os.path.abspath(path).replace('"', "")
    _launch(f'explorer /select,"{target}"')
