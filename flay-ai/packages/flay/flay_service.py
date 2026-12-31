"""작품을 바꾸는 기능 — 재생·편집·후보·이름 변경·파일 삭제·보관 복원."""

from __future__ import annotations

import asyncio
import os
import re
from typing import Any

from packages.flay import action, events, flay_source, history, info_db, info_source
from packages.flay.errors import HttpError
from packages.flay.file_handler import (
    full_name,
    move_file,
    move_flay_files,
    rename_flay,
)
from packages.flay.flay_file import is_subtitles, is_video
from packages.flay.models import Flay, create_history, now_ms
from packages.flay.settings import ensure_writable, flay_config


def play(opus: str, seek_time: float) -> None:
    """재생하고 재생 횟수·시각·기록을 남긴다."""
    ensure_writable()
    flay = flay_source.instance.get(opus)
    action.play(flay, seek_time)
    video = flay["video"]
    video["play"] += 1
    video["lastPlay"] = now_ms()
    with info_db.transaction():
        info_source.videos.update(video)
        history.save(create_history(opus, "PLAY", full_name(flay)))


def rename(opus: str, values: Any) -> None:
    """스튜디오·제목·배우·발매일을 바꾸고 파일 이름에 반영한다.

    Args:
        opus: 품번.
        values: 새 값이 담긴 요청 본문. 품번이 다르거나 값이 빠지면 400.
    """
    if not isinstance(values, dict) or values.get("opus") != opus:
        raise HttpError(400, "opus 변경은 허용되지 않습니다")
    for field in ("studio", "title", "release"):
        if not isinstance(values.get(field), str) or not values[field].strip():
            raise HttpError(400, f"{field} 값이 필요합니다")
    # 배우가 없는 작품은 화면에서 빈 문자열 하나('')로 보내므로 빈 이름은 허용한다
    names = values.get("actressList")
    if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
        raise HttpError(400, "actressList 는 문자열 배열이어야 합니다")

    flay = flay_source.get_flay(opus)
    rename_flay(
        flay,
        studio=values["studio"],
        title=values["title"],
        actressList=names,
        release=values["release"],
    )
    events.send(flay)


def has_opus(text: str, opus: str) -> bool:
    """글에 품번이 있는지. `ABC-10`·`ABC10`·`ABC0010` 을 찾고, 숫자가 이어지면 다른 품번이라 뺀다.

    Args:
        text: 소문자로 바꾼 파일 이름.
        opus: 품번(대소문자 무관).
    """
    opus = opus.lower()
    return any(
        # 작품 수만큼 정규식을 만들면 느리므로 글자가 들어 있을 때만 뒤 숫자를 확인한다
        form in text and re.search(re.escape(form) + "(?![0-9])", text) is not None
        for form in (opus, opus.replace("-", "", 1), opus.replace("-", "00", 1))
    )


async def find_candidates() -> list[Flay]:
    """내려받은 영상·자막을 품번으로 작품에 짝지어 `files.candidate` 를 채우고, 후보가 있는 작품을 준다."""
    names: dict[str, str] = {}
    for folder in (flay_config()["candidatePath"], flay_config()["subtitlesPath"]):
        for path in await asyncio.to_thread(flay_source.list_files, folder):
            if is_video(path) or is_subtitles(path):
                names[path] = os.path.basename(path).lower()

    # 작품마다 모든 파일을 보면 느리므로, 이름을 이어 붙인 글에 품번이 있을 때만 파일별로 확인한다
    joined = "\n".join(names.values())
    flays = flay_source.instance.all()
    for flay in flays:
        opus = flay["opus"]
        found = (
            [p for p, name in names.items() if has_opus(name, opus)]
            if has_opus(joined, opus)
            else []
        )
        flay["files"]["candidate"] = found
    return [f for f in flays if f["files"]["candidate"]]


async def accept_candidates(opus: str) -> None:
    """후보 파일을 작품에 넣는다. 영상은 첫 번째 Stage 로, 자막은 영상이 있는 폴더로 옮기고 이름을 맞춘다."""
    ensure_writable()
    flay = flay_source.instance.get(opus)
    files = flay["files"]
    stage = flay_config()["stagePaths"][0]
    subtitles_folder = os.path.dirname(files["movie"][0]) if files["movie"] else stage
    moves = [(p, stage if is_video(p) else subtitles_folder) for p in files["candidate"]]

    # 이름만 같은 다른 영상(CD1/a.avi, CD2/a.avi)일 수 있어, 하나라도 겹치면 아무것도 옮기지 않는다
    dests: set[str] = set()
    for path, folder in moves:
        dest = os.path.normcase(os.path.join(folder, os.path.basename(path)))
        if dest in dests or os.path.exists(dest):
            raise HttpError(409, f"같은 이름의 파일이 이미 있습니다: {dest}")
        dests.add(dest)

    for path, folder in moves:
        target = files["movie"] if is_video(path) else files["subtitles"]
        target.append(await move_file(path, folder))
        files["candidate"] = [p for p in files["candidate"] if p != path]

    if flay["video"]["rank"] < 0:
        # 저장하지 않으면 다시 띄웠을 때 음수로 돌아가 배치가 방금 넣은 영상을 지운다
        flay["video"]["rank"] = 0
        info_source.videos.update(flay["video"])
    rename_flay(flay)


async def to_instance(opus: str) -> None:
    """보관 작품의 파일을 커버 폴더로 옮기고 Instance 로 되돌린다."""
    ensure_writable()
    await move_flay_files(flay_source.archive.get(opus), flay_config()["coverPath"])
    flay_source.move_archive_to_instance(opus)
