"""배치 — 파일 재배치(Instance·Archive)·백업·다시 읽기. 한 번에 하나만 돈다."""

from __future__ import annotations

import asyncio
import logging
import os
import subprocess
from collections.abc import Callable, Coroutine
from typing import Any

from packages.library import events, flay_source, history
from packages.library.errors import HttpError
from packages.library.file_handler import delete_file, move_file
from packages.library.flay_file import is_same_file
from packages.library.models import Flay, create_history
from packages.library.score import low_score_list
from packages.library.settings import ensure_writable, flay_config

log = logging.getLogger(__name__)

# 돌고 있는(또는 마지막으로 돈) 배치. 이름이 배치 종류다
_task: asyncio.Task[None] | None = None
# 점수가 낮은 작품을 지울지. None 이면 설정의 `deleteLowerScore` 를 따른다
_delete_lower_score: bool | None = None


def _log(message: str) -> None:
    """배치 화면에 한 줄을 보낸다. 작업 스레드에서 불러도 된다."""
    log.info("[Batch] %s", message)
    events.send({"type": "Batch", "message": message})


def _notice(message: str) -> None:
    """끝났음을 모든 화면에 알린다."""
    log.info("[Batch] %s", message)
    events.send({"type": "Notice", "message": message})


def get_option(option: str) -> bool:
    """배치 옵션 값. `S`(점수가 낮은 작품 삭제) 말고는 500."""
    if option != "S":
        raise HttpError(500, f"알 수 없는 배치 옵션: {option}")
    if _delete_lower_score is None:
        return bool(flay_config()["deleteLowerScore"])
    return _delete_lower_score


def toggle_option(option: str) -> bool:
    """배치 옵션을 뒤집고 새 값을 준다. 서버를 다시 띄우면 설정값으로 돌아간다."""
    global _delete_lower_score
    _delete_lower_score = not get_option(option)
    return _delete_lower_score


def check(operation: str) -> dict[str, list[Flay]]:
    """Instance 배치(`I`)가 지울 작품 — 랭크가 음수인 것과 점수가 낮은 것. 다른 배치면 500."""
    if operation != "I":
        raise HttpError(500, f"알 수 없는 배치 오퍼레이션: {operation}")
    return {"rank": _lower_rank(), "score": low_score_list()}


def start(operation: str) -> None:
    """배치를 뒤에서 돌린다. 이미 도는 배치가 있거나 모르는 종류면 화면에 알리기만 한다.

    Args:
        operation: `I`(Instance) · `A`(Archive) · `B`(백업) · `reload`(다시 읽기).
    """
    global _task
    ensure_writable()
    # 파일을 옮기는 동안 폴더를 훑으면 옛 경로가 섞이므로 다시 읽기도 배치와 겹치지 않게 한다
    if _task and not _task.done():
        _log(f"이미 실행 중: {_task.get_name()} (요청 {operation} 무시)")
        return
    jobs: dict[str, Callable[[], Coroutine[Any, Any, None]]] = {
        "I": _instance_batch,
        "A": _archive_batch,
        "B": _backup,
        "reload": _reload,
    }
    if operation not in jobs:
        _log(f"오류: 알 수 없는 배치 오퍼레이션: {operation}")
        return
    _task = asyncio.create_task(_run(jobs[operation]), name=operation)


async def _run(job: Callable[[], Coroutine[Any, Any, None]]) -> None:
    """배치 하나를 돌리고 오류는 화면에 알린다."""
    try:
        await job()
    except Exception as e:
        log.exception("[Batch] 오류")
        _log(f"오류: {e}")


async def _reload() -> None:
    _log("[reload] Start")
    await flay_source.reload_instance(_log)
    _log("[reload] End")
    _notice("reload Completed")


async def _instance_batch() -> None:
    """지울 작품을 보관하고, 나머지 파일을 제자리로 옮긴 뒤 목록을 다시 읽는다."""
    config = flay_config()
    _log("[instanceBatch] Start")
    _log("[deleteLowerRank]")
    for flay in _lower_rank():
        await _archive(flay, "delete Lower Rank Video")
    if get_option("S"):
        _log("[deleteLowerScore]")
        for flay in low_score_list():
            await _archive(flay, "delete Lower Score Video")

    _log("[assembleFlay]")
    for flay in flay_source.instance.all():
        await asyncio.sleep(0)  # 옮길 것이 없어도 다른 요청과 화면 알림을 처리한다
        if not flay["archive"]:
            await _assemble(flay)

    folders = [*config["stagePaths"], config["coverPath"], config["storagePath"]]
    await asyncio.to_thread(_delete_empty_folders, folders)
    await flay_source.reload_instance(_log)
    _log("[instanceBatch] End")
    _notice("instanceBatch Completed")


async def _archive_batch() -> None:
    """보관 파일을 발매 연-월 폴더로 모은 뒤 목록을 다시 읽는다."""
    _log("[archiveBatch] Start")
    _log("[relocateArchiveFile]")
    for flay in flay_source.archive.all():
        await asyncio.sleep(0)
        folder = _archive_folder(flay)
        for key in ("movie", "subtitles", "cover"):
            paths = flay["files"][key]
            for i, path in enumerate(paths):
                if os.path.basename(os.path.dirname(path)) != os.path.basename(folder):
                    _log(f"move {path} to {folder}")
                    paths[i] = await move_file(path, folder)

    await asyncio.to_thread(_delete_empty_folders, [flay_config()["archivePath"]])
    await flay_source.reload_archive(_log)
    _log("[archiveBatch] End")
    _notice("archiveBatch Completed")


def _lower_rank() -> list[Flay]:
    """랭크가 음수인(지우기로 한) 작품."""
    return [f for f in flay_source.instance.all() if f["video"]["rank"] < 0]


def _archive_folder(flay: Flay) -> str:
    """보관 폴더 아래의 `yyyy-MM` 폴더."""
    release = flay["release"]
    return os.path.normpath(
        os.path.join(flay_config()["archivePath"], f"{release[:4]}-{release[5:7]}")
    )


async def _archive(flay: Flay, reason: str) -> None:
    """영상은 지우고 커버·자막은 보관 폴더로 옮긴다. 후보 파일은 건드리지 않는다."""
    folder = _archive_folder(flay)
    for path in flay["files"]["movie"]:
        _log(f"will be delete {path}")
        await delete_file(path)
    for path in [*flay["files"]["subtitles"], *flay["files"]["cover"]]:
        _log(f"will be move   {path} to {folder}")
        await move_file(path, folder)
    flay["archive"] = True
    history.save(create_history(flay["opus"], "DELETE", reason))


async def _assemble(flay: Flay) -> None:
    """작품 파일을 있어야 할 폴더로 옮긴다. 없는 커버·자막은 보관 작품에서 가져온다."""
    files = flay["files"]
    archived = flay_source.archive.flays.get(flay["opus"])
    if archived and not files["cover"] and archived["files"]["cover"]:
        files["cover"].append(archived["files"]["cover"][0])
        _log(f"add Cover {files['cover'][0]}")
    if archived and not files["subtitles"] and archived["files"]["subtitles"]:
        files["subtitles"].extend(archived["files"]["subtitles"])
        _log(f"add subtitles {', '.join(files['subtitles'])}")

    folder = _home_folder(flay)
    # 후보 파일은 받아들이기 전까지 작품의 것이 아니므로 옮기지 않는다
    for key in ("movie", "subtitles", "cover"):
        paths = files[key]
        for i, path in enumerate(paths):
            parent = os.path.dirname(path)
            if parent != folder and not is_same_file(parent, folder):
                _log(f"move {os.path.basename(path)} => {folder}")
                paths[i] = await move_file(path, folder)


def _home_folder(flay: Flay) -> str:
    """작품이 있어야 할 폴더.

    랭크가 있으면 Storage/스튜디오, 랭크가 0 이면 영상과 같은 드라이브의 Stage/연도, 영상이 없으면 Cover/연도.
    정할 수 없으면 Queue.
    """
    config = flay_config()
    year = flay["release"][:4]
    folder: str | None = None
    if flay["files"]["movie"]:
        if flay["video"]["rank"] > 0:
            folder = os.path.join(config["storagePath"], flay["studio"])
        elif flay["video"]["rank"] == 0:
            drive = os.path.splitdrive(flay["files"]["movie"][0])[0].lower()
            stages = [p for p in config["stagePaths"] if os.path.splitdrive(p)[0].lower() == drive]
            folder = os.path.join(stages[0], year) if stages else None
    elif flay["files"]["cover"]:
        folder = os.path.join(config["coverPath"], year)
    if folder is None:
        _log(f"Not determine delegate path, return to Queue path. {flay['opus']}")
        folder = config["queuePath"]
    return os.path.normpath(folder)


def _delete_empty_folders(roots: list[str]) -> None:
    """빈 하위 폴더를 안쪽부터 지운다. 작업 스레드에서 돈다."""
    _log("[deleteEmptyFolder]")
    for root in roots:
        _log(f"  scanning...   {root}")
        for folder, _, _ in os.walk(root, topdown=False):
            if folder != root and not os.listdir(folder):
                _log(f"    empty directory delete {folder}")
                os.rmdir(folder)  # 비어 있지 않으면 실패한다


async def _backup() -> None:
    """백업 스크립트(bin/backup/flay-backup.ps1)를 돌리고 출력을 화면에 보낸다."""
    script = flay_config()["backup"]["scriptPath"]
    if not os.path.exists(script):
        _log(f"[Backup] 스크립트를 찾을 수 없습니다: {script}")
        return
    _log(f"[Backup] 스크립트 실행 {script}")
    # 파이프로 받는 출력이 ANSI 로 인코딩되지 않도록 UTF-8 을 강제한다
    code = f"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; & '{script}'; exit $LASTEXITCODE"
    command = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", code]
    exit_code = await asyncio.to_thread(_relay, command)
    if exit_code == 0:
        _notice("backup Completed")
    else:
        _log(f"[Backup] 실패 - 종료 코드 {exit_code}")


def _relay(command: list[str]) -> int:
    """프로그램이 끝날 때까지 출력을 한 줄씩 화면에 보내고 종료 코드를 준다. 작업 스레드에서 돈다."""
    with subprocess.Popen(
        command,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        encoding="utf-8",
        errors="replace",
    ) as process:
        for line in process.stdout or ():
            if line.strip():
                _log(line.rstrip())
    return process.returncode
