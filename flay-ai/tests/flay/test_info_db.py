"""packages/flay/info_db.py · info_convert.py — 정보 DB 의 읽기·쓰기와 정보 폴더와의 변환."""

from __future__ import annotations

import json
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest

from packages.flay import info_convert, info_db, models

HISTORY = (
    "2020-01-02 03:04:05, ABC-1, PLAY, [S][ABC-1][제목, 둘][A][2020.01.02]\r\n"
    '2020-01-02 03:04:06, ABC-1, UPDATE, {"comment":"a, b  c"}\r\n'
    "2020-01-02 03:04:05, ABC-1, PLAY, [S][ABC-1][제목, 둘][A][2020.01.02]\r\n"
)


def _files() -> dict[str, list[dict[str, Any]]]:
    """옮길 때 어긋나기 쉬운 값을 담은 정보 파일의 내용."""
    tags = [
        {**models.create_tag(7), "name": "새 이름", "group": "g"},
        {**models.create_tag(3), "name": "셋", "group": None},
    ]
    return {
        "studio.json": [
            {**models.create_studio("Kmp"), "homepage": None},
            {**models.create_studio("KMP")},
        ],
        "tagGroup.json": [{**models.create_tag_group("g"), "name": "그룹"}],
        "tag.json": tags,
        "actress.json": [
            {**models.create_actress("B"), "favorite": True, "otherNames": ["나", "b"]},
            {**models.create_actress("A"), "comment": None},
        ],
        "video.json": [
            # 태그 순서는 번호순이 아니고, 7번 사본의 이름은 옛것이다
            {**models.create_video("abc-1"), "tags": [tags[1], {**tags[0], "name": "옛 이름"}]},
            {**models.create_video("ABC-1"), "rank": -1, "likes": [5, 9], "title": None},
        ],
    }


def _write(folder: Path, files: dict[str, list[dict[str, Any]]]) -> None:
    for name, rows in files.items():
        (folder / name).write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
    (folder / "history.csv").write_bytes(b"\xef\xbb\xbf" + HISTORY.encode())


@pytest.fixture
def db(tmp_path: Path) -> Path:
    """아직 없는 DB 의 경로."""
    return tmp_path / "new" / "flay-info.db"


@pytest.fixture
def folder(config: dict[str, Any]) -> Path:
    path = Path(config["options"]["infoPath"])
    _write(path, _files())
    return path


def test_import_and_export_round_trip(folder: Path, db: Path, tmp_path: Path) -> None:
    counts = info_convert.import_files(folder, db)
    assert counts == {
        "studio": 2, "tag_group": 1, "tag": 2, "actress": 2, "video": 2, "history": 3,
    }  # fmt: skip
    assert [p.name for p in db.parent.iterdir()] == ["flay-info.db"]
    assert info_convert.compare(folder, db) == []

    out = tmp_path / "out"
    out.mkdir()
    info_convert.export_files(db, out)
    assert (out / "history.csv").read_bytes() == (folder / "history.csv").read_bytes()
    want = _files()
    want["video.json"][0]["tags"][1]["name"] = "새 이름"  # 태그 사본은 태그 표의 값이 된다
    assert {name: json.loads((out / name).read_text(encoding="utf-8")) for name in want} == want


def test_missing_keys_get_defaults(folder: Path, db: Path) -> None:
    files = _files()
    del files["actress.json"][0]["otherNames"], files["actress.json"][0]["coverSize"]
    _write(folder, files)
    info_convert.import_files(folder, db)
    with closing(info_db.connect(db)) as conn:
        actress = info_db.read_items(conn, "actress")[0]
    assert (actress["otherNames"], actress["coverSize"]) == ([], 0)


def test_import_stops_instead_of_losing_data(folder: Path, db: Path) -> None:
    files = _files()
    files["studio.json"][0]["memo"] = "x"
    _write(folder, files)
    with pytest.raises(ValueError, match="모르는 키"):
        info_convert.import_files(folder, db)

    # 태그 표에 없는 태그는 DB 에 들어가지 못한다 — 원본과 다르다고 멈춘다
    files = _files()
    files["video.json"][0]["tags"].append(models.create_tag(99))
    _write(folder, files)
    with pytest.raises(ValueError, match="video 1번째.*tags"):
        info_convert.import_files(folder, db)
    assert not db.exists()

    _write(folder, _files())
    (folder / "history.csv").write_text("2020-01-02, ABC-1\n", encoding="utf-8")
    with pytest.raises(ValueError, match="1번째 줄"):
        info_convert.import_files(folder, db)
    assert not db.exists()


def test_existing_files_are_not_overwritten(folder: Path, db: Path) -> None:
    info_convert.import_files(folder, db)
    with pytest.raises(FileExistsError):
        info_convert.import_files(folder, db)
    with pytest.raises(FileExistsError):
        info_convert.export_files(db, folder)


def test_save_item_replaces_in_place(folder: Path, db: Path) -> None:
    info_convert.import_files(folder, db)
    with closing(info_db.connect(db)) as conn:
        video = info_db.read_items(conn, "video")[0]
        video["rank"], video["likes"], video["tags"] = 5, [1], video["tags"][:1]
        with conn:
            info_db.save_item(conn, "video", video)
        videos = info_db.read_items(conn, "video")
    assert videos[0] == video
    assert [v["opus"] for v in videos] == ["abc-1", "ABC-1"]  # 자리와 다른 항목은 그대로
    assert videos[1]["likes"] == [5, 9]
    assert info_convert.compare(folder, db) == [
        "video 1번째: ['rank', 'tags', 'likes'] 값이 다릅니다"
    ]
