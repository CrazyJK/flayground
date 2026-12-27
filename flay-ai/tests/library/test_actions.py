"""작품을 바꾸는 요청 — 재생·편집·후보·이름 변경·삭제·보관 복원·배치 옵션."""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from apps.library.main import create_app
from packages.library import action, batch, flay_source, history, info_source
from packages.library.flay_service import has_opus
from packages.library.models import Flay
from tests.library.test_file_handler import NAME, names, new_flay, read, write

API = "/api/v1"


@pytest.fixture
def client(library: dict[str, Any], tmp_path: Path) -> TestClient:
    library["flay"].update(recyclebinUse=True, recyclebin=str(tmp_path / "bin"))
    return TestClient(create_app(), raise_server_exceptions=False)


@pytest.fixture(autouse=True)
def launched(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    """외부 프로그램을 띄우는 대신 명령을 모은다."""
    commands: list[Any] = []
    monkeypatch.setattr(subprocess, "Popen", lambda command, **_: commands.append(command))
    return commands


@pytest.fixture
def flay(tmp_path: Path) -> Flay:
    """Storage 에 영상 하나가 있는 작품."""
    movie = write(tmp_path / "storage" / f"{NAME}.mp4", "movie")
    result = new_flay(files={"movie": [movie]})
    result["video"] = info_source.videos.get_or_new("ABC-10")
    flay_source.instance.flays["ABC-10"] = result
    return result


# ── 재생·편집·탐색기 ──


@pytest.mark.parametrize(
    ("query", "option"),
    [
        ("", ["/seek=00:00:00.000"]),
        ("?seekTime=-1", []),
        ("?seekTime=3725.5", ["/seek=01:02:05.500"]),
        ("?seekTime=abc", ["/seek=00:00:00.000"]),
    ],
)
def test_play(
    client: TestClient, flay: Flay, launched: list[Any], library: dict[str, Any], query: str, option: list[str]
) -> None:  # fmt: skip
    assert client.post(f"{API}/flays/ABC-10/play{query}").status_code == 204
    assert launched == [[library["flay"]["playerApp"], flay["files"]["movie"][0], *option]]
    video = info_source.videos.get("ABC-10")
    assert video["play"] == 1
    assert video["lastPlay"] > 0
    assert [(h["action"], h["desc"]) for h in history.all_histories()] == [("PLAY", NAME)]


def test_play_failures(client: TestClient, flay: Flay, launched: list[Any]) -> None:
    assert client.post(f"{API}/flays/NOPE/play").status_code == 404
    flay["files"]["movie"] = []
    r = client.post(f"{API}/flays/ABC-10/play")
    assert (r.status_code, r.json()["message"]) == (500, "영상 파일이 없습니다")
    assert (launched, flay["video"]["play"], history.all_histories()) == ([], 0, [])


def test_other_programs(
    client: TestClient, flay: Flay, launched: list[Any], library: dict[str, Any]
) -> None:
    assert client.post(f"{API}/flays/ABC-10/edit").status_code == 500  # 자막 없음
    flay["files"]["subtitles"] = ["C:\\a b.srt"]
    assert client.post(f"{API}/flays/ABC-10/edit").status_code == 204
    action.paint("C:\\a & b.jpg")
    action.play_file("C:\\a b.mp4")
    assert launched == [
        [library["flay"]["editorApp"], "C:\\a b.srt"],
        [library["flay"]["paintApp"], "C:\\a & b.jpg"],
        [library["flay"]["playerApp"], "C:\\a b.mp4"],
    ]


def test_open_folder(client: TestClient, launched: list[Any]) -> None:
    path = 'K:/Crazy/a b & (c)/x,y".mp4'
    assert client.post(f"{API}/flays/open-folder", json={"path": path}).status_code == 204
    # 경로만 따옴표로 감싼 한 줄이어야 탐색기가 알아듣는다
    assert launched == ['explorer /select,"K:\\Crazy\\a b & (c)\\x,y.mp4"']
    assert client.post(f"{API}/flays/open-folder", json={}).status_code == 500


def test_launch_failure_is_only_logged(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(command: Any, **_: Any) -> None:
        raise FileNotFoundError("프로그램 없음")

    monkeypatch.setattr(subprocess, "Popen", fail)
    action.paint("x.jpg")


# ── 후보 ──


def test_has_opus() -> None:
    for name in (
        "abc-10.mp4",
        "site@ABC-10-C.mp4",
        "abc10.mp4",
        "abc0010.smi",
        "abc-100_abc-10.mp4",
    ):
        assert has_opus(name.lower(), "ABC-10"), name
    for name in ("abc-100.mp4", "abc100.mp4", "abc00100.mp4", "abc-1.mp4"):
        assert not has_opus(name, "ABC-10"), name
    assert not has_opus("abc-10.mp4", "A.C-10")


def test_accept_candidates(client: TestClient, tmp_path: Path) -> None:
    cover = write(tmp_path / "cover" / f"{NAME}.jpg")
    flay = new_flay(files={"cover": [cover]})
    flay["video"] = info_source.videos.get_or_new("ABC-10")
    flay["video"]["rank"] = -1
    flay_source.instance.flays["ABC-10"] = flay
    write(tmp_path / "candidate" / "sub" / "site@abc-10.MP4", "movie")
    write(tmp_path / "subtitles" / "abc10.smi", "subtitles")
    write(tmp_path / "candidate" / "abc-100.mp4")
    write(tmp_path / "candidate" / "abc-10.txt")

    found = client.get(f"{API}/flays/candidates").json()
    assert [(f["opus"], len(f["files"]["candidate"])) for f in found] == [("ABC-10", 2)]
    assert len(client.get(f"{API}/flays/candidates?keyword=kim LEE").json()) == 1
    assert client.get(f"{API}/flays/candidates?keyword=none").json() == []

    assert client.patch(f"{API}/flays/ABC-10/candidates/accept").status_code == 204
    assert names(tmp_path / "stage") == [f"{NAME}.MP4", f"{NAME}.smi"]
    assert [read(p) for p in flay["files"]["movie"] + flay["files"]["subtitles"]] == [
        "movie",
        "subtitles",
    ]
    assert flay["files"]["candidate"] == []
    info_source.videos.load()
    assert info_source.videos.get("ABC-10")["rank"] == 0  # 파일에도 저장된다


@pytest.mark.parametrize("place", ["stage", "candidate/CD2"])
def test_accept_does_not_drop_same_named_files(
    client: TestClient, flay: Flay, tmp_path: Path, place: str
) -> None:
    first = write(tmp_path / "candidate" / "CD1" / "abc-10.avi", "1")
    other = write(tmp_path / place / "abc-10.avi", "22")
    client.get(f"{API}/flays/candidates")
    assert client.patch(f"{API}/flays/ABC-10/candidates/accept").status_code == 409
    assert (read(first), read(other)) == ("1", "22")
    assert len(flay["files"]["movie"]) == 1


# ── 이름 변경·삭제·보관 복원 ──


def test_rename(client: TestClient, flay: Flay, tmp_path: Path) -> None:
    body = {**flay, "title": "New", "actressList": [""]}
    assert client.put(f"{API}/flays/ABC-10", json=body).status_code == 204
    assert names(tmp_path / "storage") == ["[Stu][ABC-10][New][][2020.01.02].mp4"]
    write(tmp_path / "storage" / f"{NAME}.mp4", "other")
    body = {**body, "title": "Title", "actressList": ["Kim", "Lee"]}
    assert client.put(f"{API}/flays/ABC-10", json=body).status_code == 409
    assert client.put(f"{API}/flays/ABC-10", json={**body, "title": "a/b"}).status_code == 400
    assert client.put(f"{API}/flays/NOPE", json={**body, "opus": "NOPE"}).status_code == 404


def test_to_instance(client: TestClient, tmp_path: Path) -> None:
    cover = write(tmp_path / "archive" / "2020-01" / f"{NAME}.jpg", "cover")
    flay_source.archive.flays["ABC-10"] = new_flay(archive=True, files={"cover": [cover]})
    assert client.post(f"{API}/archives/ABC-10/to-instance").status_code == 204
    assert read(tmp_path / "cover" / f"{NAME}.jpg") == "cover"
    assert flay_source.instance.get("ABC-10")["archive"] is False
    assert client.post(f"{API}/archives/ABC-10/to-instance").status_code == 404


# ── 배치 ──


def test_batch_routes(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(batch, "_delete_lower_score", None)
    started: list[str] = []
    monkeypatch.setattr(batch, "start", started.append)
    option = f"{API}/batches/options/S"
    assert [client.get(option).json(), client.put(option).json(), client.get(option).json()] == [
        False,
        True,
        True,
    ]
    assert client.get(f"{API}/batches/options/R").status_code == 500
    status = client.get(f"{API}/batches/operations/I/status")
    assert status.json() == {"rank": [], "score": []}
    assert client.get(f"{API}/batches/operations/A/status").status_code == 500
    assert client.post(f"{API}/batches/operations/A").status_code == 204
    assert client.post(f"{API}/batches/reload").status_code == 204
    assert started == ["A", "reload"]


def test_read_only(
    client: TestClient, flay: Flay, launched: list[Any], library: dict[str, Any]
) -> None:
    library["writable"] = False
    for method, path, body in [
        ("PUT", "/flays/ABC-10", {**flay, "title": "New"}),
        ("PATCH", "/flays/ABC-10/candidates/accept", None),
        ("POST", "/flays/ABC-10/play", None),
        ("POST", "/batches/operations/I", None),
        ("POST", "/batches/reload", None),
    ]:
        assert client.request(method, API + path, json=body).status_code == 503, path
    assert (Path(flay["files"]["movie"][0]).exists(), launched) == (True, [])
