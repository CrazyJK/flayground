"""작품 파일 이름 해석과 파일 종류 판별.

파일 이름은 `[스튜디오][품번][제목][배우,배우][발매일]꼬리표.확장자` 형식이다.
"""

from __future__ import annotations

import logging
import os
import re
from dataclasses import dataclass, replace

from packages.library.settings import is_writable

log = logging.getLogger(__name__)

VIDEO_EXTS = frozenset({"avi", "mpg", "mkv", "wmv", "mp4", "mov", "rmvb", "m2ts"})
IMAGE_EXTS = frozenset({"jpg", "jpeg", "png", "gif", "jfif", "webp"})
SUBTITLES_EXTS = frozenset({"smi", "srt", "ass", "smil"})


@dataclass(frozen=True)
class FlayFileName:
    """파일 이름에서 읽은 값."""

    studio: str
    opus: str
    title: str
    actress: str
    release: str
    path: str


def file_ext(path: str) -> str:
    """점을 뺀 소문자 확장자."""
    return os.path.splitext(path)[1][1:].lower()


def is_video(path: str) -> bool:
    return file_ext(path) in VIDEO_EXTS


def is_image(path: str) -> bool:
    return file_ext(path) in IMAGE_EXTS


def is_subtitles(path: str) -> bool:
    return file_ext(path) in SUBTITLES_EXTS


def is_same_file(a: str, b: str) -> bool:
    """두 경로가 디스크의 같은 파일(폴더)인지.

    NTFS 는 대소문자를 구분하지 않아 문자열로는 알 수 없으므로 장치·파일 번호로 비교한다.
    """
    try:
        return os.path.samefile(a, b)
    except FileNotFoundError:
        return False


def resolve(path: str) -> FlayFileName | None:
    """파일 이름을 해석하고, 형식이 흐트러져 있으면 파일 이름을 바로잡는다.

    같은 이름의 다른 파일이 있거나 읽기 전용이면 이름을 바꾸지 않는다.

    Args:
        path: 파일 절대 경로.

    Returns:
        해석한 값과 (바꿨다면 새) 경로. 형식에 맞지 않으면 None.
    """
    folder, filename = os.path.split(path)
    parts = re.sub(r"\.[^.]+$", "", filename).split("]")
    if len(parts) < 5:
        return None

    studio, opus, title, actress = (p.replace("[", "", 1).strip() for p in parts[:4])
    release = parts[4].replace("[", "", 1).replace("-", ".").replace(",", ".").strip()
    result = FlayFileName(studio, opus, title, actress, release, path)
    if not (studio and opus and title and re.fullmatch(r"\d{4}\.\d{2}\.\d{2}", release)):
        log.warning("[FlayFile] 이름 형식 확인 필요: %s", filename)

    # 다섯 번째 대괄호 뒤의 꼬리표(번호, [1080p] 등)는 ']' 까지 그대로 보존한다
    extra = "]".join(parts[5:]).strip()
    normalized = f"[{studio}][{opus}][{title}][{actress}][{release}]{extra}.{file_ext(filename)}"
    if filename == normalized or not is_writable():
        return result
    dest = os.path.join(folder, normalized)
    # 대소문자만 바뀌는 경우는 같은 파일이라 바꿔도 된다
    if os.path.exists(dest) and not is_same_file(path, dest):
        log.warning(
            "[FlayFile] 대상 파일이 이미 있어 이름을 바꾸지 않음: %s => %s", filename, normalized
        )
        return result
    try:
        os.rename(path, dest)
    except OSError as e:
        log.error("[FlayFile] 이름 바꾸기 실패: %s => %s (%s)", filename, normalized, e)
        return result
    log.info("[FlayFile] 이름 정리: %s => %s", filename, normalized)
    return replace(result, path=dest)
