"""배치 — 파일 재배치, 중복 실행 방지, 옵션, 백업."""

from __future__ import annotations

import asyncio
import os
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from packages.library import batch, events, flay_source, history, info_source
from packages.library.errors import HttpError
from packages.library.models import create_video
from tests.library.test_file_handler import names, new_flay, read, write


@pytest.fixture(autouse=True)
def messages(
    library: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[list[str]]:
    """배치 상태를 비우고 휴지통을 임시 폴더로 돌린다. 화면에 보낸 메시지를 모아 준다."""
    library["flay"].update(recyclebinUse=True, recyclebin=str(tmp_path / "bin"))
    monkeypatch.setattr(batch, "_task", None)
    monkeypatch.setattr(batch, "_delete_lower_score", None)
    sent: list[str] = []
    monkeypatch.setattr(events, "send", lambda obj: sent.append(obj.get("message", "")))
    yield sent


async def run(operation: str) -> None:
    """배치를 시작하고 끝날 때까지 기다린다."""
    batch.start(operation)
    assert batch._task
    await batch._task


def set_rank(opus: str, rank: int) -> None:
    info_source.videos.create({**create_video(opus), "rank": rank})


def tree(folder: Path) -> list[str]:
    """폴더 아래 모든 파일의 상대 경로."""
    return sorted(p.relative_to(folder).as_posix() for p in folder.rglob("*") if p.is_file())


async def test_instance_batch(tmp_path: Path, messages: list[str]) -> None:
    stage, storage, cover = tmp_path / "stage", tmp_path / "storage", tmp_path / "cover"
    for opus, rank in (("LOW-1", -1), ("NEW-1", 0), ("GOOD-1", 3)):
        set_rank(opus, rank)
    write(stage / "[S][LOW-1][T][A][2020.03.04].mp4", "low")
    write(stage / "[S][LOW-1][T][A][2020.03.04].jpg", "low cover")
    write(stage / "in" / "[S][NEW-1][T][A][2021.01.01].mp4", "new")
    write(stage / "[Stu][GOOD-1][T][A][2022.01.01].mp4", "good")
    write(storage / "[S][COVER-1][T][A][2019.01.01].jpg", "cover only")
    write(tmp_path / "archive" / "2022-01" / "[Stu][GOOD-1][T][A][2022.01.01].jpg", "good cover")
    write(tmp_path / "archive" / "2022-01" / "[Stu][GOOD-1][T][A][2022.01.01].srt", "good sub")
    await flay_source.reload_instance()
    await flay_source.reload_archive()
    assert [f["opus"] for f in batch.check("I")["rank"]] == ["LOW-1"]

    candidate = write(tmp_path / "candidate" / "good-1.mp4", "candidate")
    flay_source.instance.get("GOOD-1")["files"]["candidate"] = [candidate]
    await run("I")

    assert tree(stage) == ["2021/[S][NEW-1][T][A][2021.01.01].mp4"]
    assert tree(storage) == [
        f"Stu/[Stu][GOOD-1][T][A][2022.01.01].{ext}" for ext in ("jpg", "mp4", "srt")
    ]
    assert tree(cover) == ["2019/[S][COVER-1][T][A][2019.01.01].jpg"]
    assert tree(tmp_path / "archive") == ["2020-03/[S][LOW-1][T][A][2020.03.04].jpg"]
    assert names(tmp_path / "bin") == ["[S][LOW-1][T][A][2020.03.04].mp4"]
    assert not (stage / "in").exists()  # 빈 폴더는 지운다
    assert read(candidate) == "candidate"  # 받아들이지 않은 후보는 그대로 둔다
    assert set(flay_source.instance.flays) == {"NEW-1", "GOOD-1", "COVER-1"}
    assert [(h["opus"], h["action"]) for h in history.all_histories()] == [("LOW-1", "DELETE")]
    assert messages[-1] == "instanceBatch Completed"

    # 다시 돌려도 아무것도 옮기거나 지우지 않는다
    before = tree(tmp_path)
    await run("I")
    assert tree(tmp_path) == before


async def test_same_folder_with_other_case_is_not_moved(tmp_path: Path) -> None:
    set_rank("ABC-1", 1)
    movie = tmp_path / "storage" / "STU" / "[Stu][ABC-1][T][A][2020.01.01].mp4"
    write(movie, "only copy")
    await flay_source.reload_instance()
    await run("I")
    assert read(movie) == "only copy"
    assert not (tmp_path / "bin").exists()


async def test_low_score_is_deleted_only_when_enabled(
    tmp_path: Path, library: dict[str, Any]
) -> None:
    library["flay"]["storageLimit"] = 0
    set_rank("ABC-1", 1)
    write(tmp_path / "storage" / "S" / "[S][ABC-1][T][A][2020.01.01].mp4")
    await flay_source.reload_instance()
    assert [f["opus"] for f in batch.check("I")["score"]] == ["ABC-1"]
    await run("I")
    assert "ABC-1" in flay_source.instance.flays
    assert batch.toggle_option("S") is True
    await run("I")
    assert "ABC-1" not in flay_source.instance.flays
    assert names(tmp_path / "bin") == ["[S][ABC-1][T][A][2020.01.01].mp4"]


async def test_archive_batch(tmp_path: Path) -> None:
    archive = tmp_path / "archive"
    write(archive / "old" / "[S][ABC-1][T][A][2020.03.04].jpg", "cover")
    write(archive / "2021-01" / "[S][ABC-2][T][A][2021.01.04].jpg")
    await flay_source.reload_archive()
    await run("A")
    assert tree(archive) == [
        "2020-03/[S][ABC-1][T][A][2020.03.04].jpg",
        "2021-01/[S][ABC-2][T][A][2021.01.04].jpg",
    ]
    assert not (archive / "old").exists()
    assert flay_source.archive.get("ABC-1")["files"]["cover"] == [
        str(archive / "2020-03" / "[S][ABC-1][T][A][2020.03.04].jpg")
    ]


async def test_batches_do_not_overlap(messages: list[str], monkeypatch: pytest.MonkeyPatch) -> None:
    release = asyncio.Event()
    loads: list[int] = []

    async def slow_reload(progress: Any) -> None:
        loads.append(1)
        await release.wait()

    monkeypatch.setattr(flay_source, "reload_instance", slow_reload)
    batch.start("reload")
    await asyncio.sleep(0)
    batch.start("I")
    batch.start("reload")
    assert messages[-2:] == [
        "이미 실행 중: reload (요청 I 무시)",
        "이미 실행 중: reload (요청 reload 무시)",
    ]
    release.set()
    assert batch._task
    await batch._task
    assert loads == [1]
    await run("reload")  # 끝난 뒤에는 다시 돌릴 수 있다
    assert loads == [1, 1]


async def test_failure_is_reported_and_releases(
    tmp_path: Path, messages: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    async def broken_reload(progress: Any) -> None:
        raise OSError("디스크 오류")

    with monkeypatch.context() as m:
        m.setattr(flay_source, "reload_instance", broken_reload)
        await run("reload")
    assert messages[-1] == "오류: 디스크 오류"
    await run("reload")
    assert messages[-1] == "reload Completed"


async def test_backup(
    tmp_path: Path, library: dict[str, Any], messages: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    await run("B")
    assert "스크립트를 찾을 수 없습니다" in messages[-1]

    library["flay"]["backup"]["scriptPath"] = write(tmp_path / "backup.ps1")
    commands: list[list[str]] = []
    codes = [0, 3]

    def fake_relay(command: list[str]) -> int:
        commands.append(command)
        return codes.pop(0)

    monkeypatch.setattr(batch, "_relay", fake_relay)
    await run("B")
    assert messages[-1] == "backup Completed"
    assert commands[0][0] == "powershell.exe"
    assert f"& '{tmp_path / 'backup.ps1'}'" in commands[0][-1]
    await run("B")
    assert messages[-1] == "[Backup] 실패 - 종료 코드 3"


def test_relay_sends_output_lines(messages: list[str]) -> None:
    code = "import sys; sys.stdout.buffer.write('가\\n\\n나\\n'.encode()); sys.exit(2)"
    assert batch._relay([sys.executable, "-c", code]) == 2
    assert messages == ["가", "나"]


def test_unknown_and_read_only(library: dict[str, Any], messages: list[str]) -> None:
    batch.start("X")
    assert messages == ["오류: 알 수 없는 배치 오퍼레이션: X"]
    for call in (batch.get_option, batch.toggle_option, batch.check):
        with pytest.raises(HttpError) as e:
            call("R")
        assert e.value.status == 500
    library["writable"] = False
    with pytest.raises(HttpError) as e:
        batch.start("I")
    assert e.value.status == 503


def test_home_folder_without_stage_on_the_drive(tmp_path: Path, library: dict[str, Any]) -> None:
    library["flay"]["stagePaths"] = ["Z:/Stage"]
    flay = new_flay(files={"movie": [str(tmp_path / "x.mp4")]})
    assert batch._home_folder(flay) == os.path.normpath(library["flay"]["queuePath"])
