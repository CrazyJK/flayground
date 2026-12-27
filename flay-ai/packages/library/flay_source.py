"""작품 적재 — 폴더를 훑어 Instance(보유)·Archive(보관) 목록을 메모리에 만든다."""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Callable
from datetime import datetime

from packages.library import flay_file, history, info_source
from packages.library.errors import HttpError
from packages.library.flay_file import FlayFileName
from packages.library.models import Flay
from packages.library.settings import flay_config

log = logging.getLogger(__name__)

# 진행 상황을 알리는 함수(배치 화면은 SSE 로 보낸다)
Progress = Callable[[str], None]


class FlayStore:
    """적재 대상 하나."""

    def __init__(self, label: str, archive: bool) -> None:
        self.label = label
        self.archive = archive
        self.flays: dict[str, Flay] = {}
        self.loaded = False  # 한 번이라도 끝까지 읽었는지
        self._loading: asyncio.Task[None] | None = None

    def get(self, opus: str) -> Flay:
        """없으면 404."""
        flay = self.flays.get(opus)
        if flay is None:
            raise HttpError(404, f"{self.label} Flay not found: {opus}")
        return flay

    def all(self) -> list[Flay]:
        return list(self.flays.values())

    async def load(self, paths: list[str], progress: Progress = log.info) -> None:
        """폴더를 훑어 새 목록으로 교체한다. 끝날 때까지는 이전 목록이 조회된다.

        이미 적재 중이면 새로 시작하지 않고 진행 중인 적재를 함께 기다린다.
        """
        if self._loading is None or self._loading.done():
            self._loading = asyncio.create_task(self._reload(paths, progress))
        # 기다리던 요청 하나가 끊겨도 적재는 계속한다
        await asyncio.shield(self._loading)

    async def _reload(self, paths: list[str], progress: Progress) -> None:
        files: dict[str, os.stat_result] = {}
        for folder in paths:
            found = await asyncio.to_thread(list_files, folder)
            progress(f"[FlaySource] [Load {self.label}] {len(found):5d} 파일 - {folder}")
            files.update(found)

        flays: dict[str, Flay] = {}
        for i, (path, stat) in enumerate(files.items()):
            if i % 1000 == 999:
                await asyncio.sleep(0)  # 적재 중에도 다른 요청을 처리한다
            if flay_file.file_ext(path) == "ds_store":
                continue
            name = flay_file.resolve(path)
            if name is None:
                log.warning("[FlaySource] [Load %s] 잘못된 파일명 - %s", self.label, path)
                continue
            flay = flays.get(name.opus)
            if flay is None:
                flay = flays[name.opus] = _create_flay(name, self.archive)
            if _add_file(flay, name.path):
                flay["length"] += stat.st_size
                flay["lastModified"] = max(flay["lastModified"], stat.st_mtime_ns / 1e6)
        self.flays = flays
        self.loaded = True
        progress(f"[FlaySource] [Load {self.label}] {len(flays):5d} Flay")


instance = FlayStore("Instance", archive=False)
archive = FlayStore("Archive", archive=True)


def list_files(folder: str) -> dict[str, os.stat_result]:
    """하위 폴더까지 모든 파일의 경로와 크기·수정 시각. 폴더가 없으면 빈 결과."""
    result: dict[str, os.stat_result] = {}
    if not os.path.isdir(folder):
        log.warning("[FlaySource] 유효하지 않은 경로: %s", folder)
        return result
    with os.scandir(os.path.normpath(folder)) as entries:
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                result.update(list_files(entry.path))
            elif entry.is_file(follow_symlinks=False):
                result[entry.path] = entry.stat(follow_symlinks=False)
    return result


def _add_file(flay: Flay, path: str) -> bool:
    """종류에 맞는 목록에 넣는다. 모르는 종류면 False."""
    if flay_file.is_video(path):
        flay["files"]["movie"].append(path)
    elif flay_file.is_subtitles(path):
        flay["files"]["subtitles"].append(path)
    elif flay_file.is_image(path):
        flay["files"]["cover"].append(path)
    else:
        log.warning("[FlaySource] 알 수 없는 파일: %s -> %s", flay["opus"], path)
        return False
    return True


def _create_flay(name: FlayFileName, is_archive: bool) -> Flay:
    """파일 이름으로 작품을 만든다. 정보 파일에 없는 스튜디오·배우·영상은 등록한다."""
    studio = info_source.studios.get_or_new(name.studio)
    actress_names = [" ".join(a.split()) for a in name.actress.split(",")]
    actress_list = [info_source.actresses.get_or_new(a)["name"] for a in actress_names if a]
    video = info_source.videos.get_or_new(name.opus)

    if not is_archive and (last_play := history.find_last_play(name.opus)):
        try:
            video["lastPlay"] = int(datetime.fromisoformat(last_play["date"]).timestamp() * 1000)
        except ValueError:
            log.warning("[FlaySource] 날짜 형식 오류: %s %s", name.opus, last_play["date"])

    for tag in video.get("tags") or []:
        source = info_source.tags.find(tag["id"])
        if source:
            tag["name"] = source["name"]
            tag["description"] = source["description"]
        else:
            log.warning("[FlaySource] 태그 없음: id=%s opus=%s", tag["id"], name.opus)

    return {
        "studio": studio["name"],
        "opus": name.opus,
        "title": name.title,
        "actressList": actress_list,
        "release": name.release,
        "score": 0,
        "actressPoint": 0,
        "studioPoint": 0,
        "archive": is_archive,
        "video": video,
        "files": {"movie": [], "subtitles": [], "cover": [], "candidate": []},
        "length": 0,
        "lastModified": -1,
    }


def compute_meta(flay: Flay) -> None:
    """파일 크기 합과 가장 최근 수정 시각을 디스크에서 다시 읽는다."""
    flay["length"] = 0
    flay["lastModified"] = -1
    files = flay["files"]
    for path in [*files["movie"], *files["subtitles"], *files["cover"]]:
        try:
            stat = os.stat(path)
        except OSError:
            continue  # 접근할 수 없는 파일은 계산에서 뺀다
        flay["length"] += stat.st_size
        flay["lastModified"] = max(flay["lastModified"], stat.st_mtime_ns / 1e6)


def get_flay(opus: str) -> Flay:
    """Instance 에서 찾고 없으면 Archive 에서 찾는다. 둘 다 없으면 404."""
    return instance.flays.get(opus) or archive.get(opus)


def move_archive_to_instance(opus: str) -> None:
    """Archive 작품을 Instance 목록으로 옮긴다.

    파일은 이미 옮겨져 있고 `files` 가 새 경로를 가리켜야 한다. 같은 품번의 Instance 가 있으면 파일만 합친다.
    """
    flay = archive.get(opus)
    target = instance.flays.get(opus)
    if target:
        for key in ("movie", "subtitles", "cover"):
            target["files"][key] = list(dict.fromkeys(target["files"][key] + flay["files"][key]))
    else:
        flay["archive"] = False
        target = instance.flays[opus] = flay
    compute_meta(target)
    del archive.flays[opus]


async def reload_instance(progress: Progress = log.info) -> None:
    cfg = flay_config()
    await instance.load([cfg["storagePath"], *cfg["stagePaths"], cfg["coverPath"]], progress)


async def reload_archive(progress: Progress = log.info) -> None:
    await archive.load([flay_config()["archivePath"]], progress)


_first_load: asyncio.Task[None] | None = None


def start() -> asyncio.Task[None]:
    """기동할 때 두 목록을 읽는다. 오래 걸려 기동을 막지 않도록 뒤에서 돈다."""
    global _first_load
    _first_load = asyncio.create_task(_load_all())
    return _first_load


async def _load_all() -> None:
    for name, load in (("Instance", reload_instance), ("Archive", reload_archive)):
        try:
            await load()
        except Exception:
            log.exception("[FlaySource] %s 적재 실패", name)


async def wait_loaded() -> None:
    """두 목록을 처음 읽을 때까지 기다린다. 읽지 못했으면 503.

    빈 목록을 그대로 주면 화면이 작품이 없어진 것으로 알고 바구니와 재생 기록을 지운다.
    """
    if _first_load and not _first_load.done():
        await asyncio.shield(_first_load)
    if not (instance.loaded and archive.loaded):
        raise HttpError(503, "작품 목록을 읽지 못했습니다")
