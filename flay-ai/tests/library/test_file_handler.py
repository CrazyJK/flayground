"""작품 파일 이동·이름 변경·삭제 — 어떤 실패에도 파일을 잃지 않는지."""

from __future__ import annotations

import copy
import errno
import os
import shutil
from pathlib import Path
from typing import Any

import pytest

from packages.library import file_handler, flay_source
from packages.library.errors import HttpError
from packages.library.file_handler import (
    delete_file,
    move_file,
    move_flay_files,
    rename_flay,
    rename_flay_actress,
)
from packages.library.flay_service import rename
from packages.library.models import Flay, create_video

NAME = "[Stu][ABC-10][Title][Kim,Lee][2020.01.02]"


def new_flay(**values: Any) -> Flay:
    """`NAME` 에 해당하는 작품. `files` 는 준 종류만 채운다."""
    files = {"movie": [], "subtitles": [], "cover": [], "candidate": [], **values.pop("files", {})}
    flay: Any = {
        "studio": "Stu", "opus": "ABC-10", "title": "Title", "actressList": ["Kim", "Lee"],
        "release": "2020.01.02", "score": 0, "actressPoint": 0, "studioPoint": 0, "archive": False,
        "video": create_video("ABC-10"), "files": files, "length": 0, "lastModified": -1, **values,
    }  # fmt: skip
    return flay


def write(path: Path, content: str = "x") -> str:
    """파일을 만들고 경로 문자열을 준다."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return str(path)


def read(path: str | Path) -> str:
    return Path(path).read_text(encoding="utf-8")


def names(folder: Path) -> list[str]:
    return sorted(p.name for p in folder.iterdir())


@pytest.fixture
def box(tmp_path: Path) -> Path:
    """이 테스트의 파일만 있는 빈 폴더."""
    folder = tmp_path / "box"
    folder.mkdir()
    return folder


@pytest.fixture
def other_drive(monkeypatch: pytest.MonkeyPatch) -> None:
    """임시 파일을 제자리에 놓는 것 말고는 모든 이동을 다른 드라이브로의 이동처럼 거부한다."""
    for name in ("rename", "replace"):
        real = getattr(os, name)

        def move(src: str, dest: str, real: Any = real) -> None:
            if not str(src).endswith(".moving"):
                raise OSError(errno.EXDEV, "다른 드라이브")
            real(src, dest)

        monkeypatch.setattr(os, name, move)


# ── 이동 ──


async def test_move_to_same_folder_with_other_case_keeps_file(box: Path) -> None:
    file = write(box / "Abc" / "movie.mp4", "only copy")
    if not (box / "ABC").exists():
        pytest.skip("대소문자를 구분하는 파일 시스템")
    await move_file(file, str(box / "ABC"))
    await move_file(file, str(box / "Abc"))
    assert read(file) == "only copy"


@pytest.mark.parametrize("cross_drive", [False, True])
async def test_move_keeps_the_larger(
    box: Path, cross_drive: bool, request: pytest.FixtureRequest
) -> None:
    if cross_drive:
        request.getfixturevalue("other_drive")
    big = write(box / "b" / "x.mp4", "12345")
    small = write(box / "a" / "x.mp4", "1")
    assert await move_file(small, str(box / "b")) == big
    assert (os.path.exists(small), read(big)) == (False, "12345")

    bigger = write(box / "c" / "x.mp4", "1234567890")
    await move_file(bigger, str(box / "b"))
    assert (os.path.exists(bigger), read(big)) == (False, "1234567890")
    assert names(box / "b") == ["x.mp4"]


async def test_move_missing_file_changes_nothing(box: Path) -> None:
    with pytest.raises(FileNotFoundError):
        await move_file(str(box / "none.mp4"), str(box / "to"))
    assert names(box) == []


async def test_move_to_other_drive(box: Path, other_drive: None) -> None:
    file = write(box / "a" / "x.mp4", "movie")
    os.utime(file, (1_000_000, 1_000_000))
    dest = await move_file(file, str(box / "b"))
    assert (names(box / "a"), names(box / "b"), read(dest)) == ([], ["x.mp4"], "movie")
    assert os.path.getmtime(dest) == 1_000_000


@pytest.mark.parametrize("failure", ["error", "short"])
@pytest.mark.parametrize("existing", ["", "old"])
async def test_failed_copy_keeps_both(
    box: Path, other_drive: None, monkeypatch: pytest.MonkeyPatch, failure: str, existing: str
) -> None:
    file = write(box / "a" / "x.mp4", "movie")
    if existing:
        write(box / "b" / "x.mp4", existing)

    def broken_copy(src: str, dest: str) -> None:
        write(Path(dest), "mov")
        if failure == "error":
            raise OSError(errno.ENOSPC, "공간 부족")

    monkeypatch.setattr(shutil, "copy2", broken_copy)
    with pytest.raises(OSError):
        await move_file(file, str(box / "b"))
    assert read(file) == "movie"
    assert [read(p) for p in (box / "b").iterdir()] == ([existing] if existing else [])


async def test_file_created_during_copy_is_not_overwritten(
    box: Path, other_drive: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    file = write(box / "a" / "x.mp4", "movie")
    real_copy = shutil.copy2

    def copy_with_rival(src: str, dest: str) -> None:
        real_copy(src, dest)
        write(box / "b" / "x.mp4", "rival")

    monkeypatch.setattr(shutil, "copy2", copy_with_rival)
    with pytest.raises(FileExistsError):
        await move_file(file, str(box / "b"))
    assert (read(file), read(box / "b" / "x.mp4")) == ("movie", "rival")
    assert names(box / "b") == ["x.mp4"]


async def test_archive_to_instance(box: Path) -> None:
    flay = new_flay(
        archive=True, files={"cover": [write(box / "Archive" / f"{NAME}.jpg", "cover")]}
    )
    flay_source.archive.flays["ABC-10"] = flay
    await move_flay_files(flay, str(box / "Cover"))
    flay_source.move_archive_to_instance("ABC-10")

    with pytest.raises(HttpError) as e:
        flay_source.archive.get("ABC-10")
    assert e.value.status == 404
    moved = flay_source.instance.get("ABC-10")
    assert (moved["archive"], moved["length"]) == (False, 5)
    assert moved["files"]["cover"] == [str(box / "Cover" / f"{NAME}.jpg")]
    assert read(moved["files"]["cover"][0]) == "cover"


def test_archive_to_existing_instance_keeps_movie(box: Path) -> None:
    instance = new_flay(files={"movie": [write(box / "a.mp4")]})
    archive = new_flay(archive=True, files={"cover": [write(box / "a.jpg")]})
    flay_source.instance.flays["ABC-10"] = instance
    flay_source.archive.flays["ABC-10"] = archive
    flay_source.move_archive_to_instance("ABC-10")
    assert flay_source.instance.get("ABC-10") is instance
    assert len(instance["files"]["movie"]) == 1
    assert instance["files"]["cover"] == archive["files"]["cover"]


# ── 삭제 ──


async def test_delete(box: Path, library: dict[str, Any]) -> None:
    file = write(box / "x.mp4", "movie")
    # 절대 경로를 주면 드라이브 루트 대신 그 폴더를 휴지통으로 쓴다
    library["flay"].update(recyclebinUse=True, recyclebin=str(box / "bin"))
    await delete_file(file)
    assert (names(box), read(box / "bin" / "x.mp4")) == (["bin"], "movie")

    library["flay"]["recyclebinUse"] = False
    await delete_file(str(box / "bin" / "x.mp4"))
    assert names(box / "bin") == []
    with pytest.raises(HttpError):
        await delete_file(str(box / "bin"))


async def test_recycle_bin_is_on_the_same_drive(
    box: Path, library: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    folders: list[str] = []

    async def fake_move(path: str, folder: str) -> str:
        folders.append(folder)
        return path

    monkeypatch.setattr(file_handler, "move_file", fake_move)
    library["flay"].update(recyclebinUse=True, recyclebin="BIN")
    file = write(box / "x.mp4")
    await delete_file(file)
    assert folders == [os.path.join(Path(file).anchor, "BIN")]


async def test_read_only(box: Path, library: dict[str, Any]) -> None:
    library["writable"] = False
    file = write(box / f"{NAME}.mp4")
    with pytest.raises(HttpError):
        await move_file(file, str(box / "b"))
    with pytest.raises(HttpError):
        await delete_file(file)
    with pytest.raises(HttpError):
        rename_flay(new_flay(files={"movie": [file]}), title="New")
    assert names(box) == [f"{NAME}.mp4"]


# ── 이름 변경 ──


def test_rename_keeps_numbers_of_eleven_files(box: Path) -> None:
    movies = sorted(write(box / f"{NAME}{i}.mp4", f"part{i}") for i in range(1, 12))
    assert Path(movies[1]).name == f"{NAME}10.mp4"
    flay = new_flay(files={"movie": movies})
    rename_flay(flay, title="New")
    assert len(names(box)) == 11
    for i, file in enumerate(flay["files"]["movie"], start=1):
        assert Path(file).name == f"[Stu][ABC-10][New][Kim,Lee][2020.01.02]{i}.mp4"
        assert read(file) == f"part{i}"


def test_rename_does_not_mix_shifted_numbers(box: Path) -> None:
    # 1번이 지워지고 후보 파일이 더해진 상태 → 2번이 1번, 3번이 2번, 후보가 3번이 된다
    movies = [
        write(box / f"{NAME}2.mp4", "two"),
        write(box / f"{NAME}3.mp4", "three"),
        write(box / "abc-10.mp4", "candidate"),
    ]
    flay = new_flay(files={"movie": movies})
    rename_flay(flay)
    assert [read(p) for p in flay["files"]["movie"]] == ["two", "three", "candidate"]
    assert names(box) == [f"{NAME}{i}.mp4" for i in (1, 2, 3)]


def test_rename_only_changes_case(box: Path) -> None:
    flay = new_flay(files={"movie": [write(box / f"{NAME}.mp4", "movie")]})
    rename_flay(flay, title="TITLE")
    assert names(box) == ["[Stu][ABC-10][TITLE][Kim,Lee][2020.01.02].mp4"]
    assert read(flay["files"]["movie"][0]) == "movie"


def test_rename_conflict_is_409_and_undone(box: Path) -> None:
    movie = write(box / f"{NAME}.mp4", "movie")
    cover = write(box / f"{NAME}.jpg", "cover")
    other = write(box / "[Stu][ABC-10][New][Kim,Lee][2020.01.02].jpg", "other")
    flay = new_flay(files={"movie": [movie], "cover": [cover]})
    before = copy.deepcopy(flay)
    with pytest.raises(HttpError) as e:
        rename_flay(flay, title="New")
    assert e.value.status == 409
    assert flay == before
    assert [read(p) for p in (movie, cover, other)] == ["movie", "cover", "other"]
    assert len(names(box)) == 3


def test_rename_conflict_after_temp_names_is_undone(box: Path) -> None:
    movies = [write(box / f"{NAME}2.mp4", "two"), write(box / f"{NAME}3.mp4", "three")]
    write(box / f"{NAME}1.mp4", "작품 목록에 없는 파일")
    flay = new_flay(files={"movie": movies})
    with pytest.raises(HttpError) as e:
        rename_flay(flay)
    assert e.value.status == 409
    assert [read(p) for p in movies] == ["two", "three"]
    assert names(box) == [f"{NAME}{i}.mp4" for i in (1, 2, 3)]


def test_rename_missing_file_undoes_all(box: Path) -> None:
    movies = [write(box / f"{NAME}{i}.mp4") for i in (1, 2)]
    flay = new_flay(files={"movie": movies, "cover": [str(box / f"{NAME}.jpg")]})
    before = copy.deepcopy(flay)
    with pytest.raises(HttpError, match="이름 변경 실패"):
        rename_flay(flay, title="New")
    assert flay == before
    assert names(box) == [f"{NAME}{i}.mp4" for i in (1, 2)]


def test_rename_actress(box: Path) -> None:
    flay = new_flay(files={"movie": [write(box / f"{NAME}.mp4")]})
    rename_flay_actress(flay, "Kim", "Park")
    assert flay["actressList"] == ["Lee", "Park"]
    rename_flay_actress(flay, "Park", "Lee")  # 이미 있는 이름은 하나만 남는다
    assert flay["actressList"] == ["Lee"]
    assert names(box) == ["[Stu][ABC-10][Title][Lee][2020.01.02].mp4"]


def test_rename_validation(box: Path) -> None:
    flay = new_flay(files={"movie": [write(box / f"{NAME}.mp4")]})
    flay_source.instance.flays["ABC-10"] = flay
    before = copy.deepcopy(flay)
    valid = {
        "studio": "S", "opus": "ABC-10", "title": "T", "actressList": ["A"], "release": "2021.01.01",
    }  # fmt: skip
    invalids: list[Any] = [
        [], {"opus": "ABC-10"}, {**valid, "opus": "ABC-11"}, {**valid, "studio": None},
        {**valid, "title": "  "}, {**valid, "release": 20210101}, {**valid, "actressList": "A"},
        {**valid, "actressList": [1]}, {**valid, "actressList": ["A/B"]},
        {**valid, "title": "\\..\\..\\x"}, *({**valid, "title": f"a{c}b"} for c in '\\/:*?"<>|'),
    ]  # fmt: skip
    for body in invalids:
        with pytest.raises(HttpError) as e:
            rename("ABC-10", body)
        assert e.value.status == 400, body
    assert flay == before
    assert names(box) == [f"{NAME}.mp4"]

    rename("ABC-10", valid)
    assert flay["title"] == "T"
    assert names(box) == ["[S][ABC-10][T][A][2021.01.01].mp4"]
