"""일상용 서버의 뼈대 — 무거운 모듈, 읽기 전용, 오류 응답, 조회."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from apps.flay.main import create_app
from packages.flay import flay_source, info_db, info_source
from packages.flay.text import locale_key

API = "/api/v1"


@pytest.fixture
def client() -> TestClient:
    # with 없이 열어 기동 절차(실제 적재)를 돌리지 않는다
    return TestClient(create_app(), raise_server_exceptions=False)


def _file(folder: str, name: str, size: int = 1) -> Path:
    path = Path(folder) / name
    path.write_bytes(b"x" * size)
    return path


def test_import_has_no_heavy_modules() -> None:
    code = "import apps.flay.main, sys; print([m for m in ('torch','numpy','cv2') if m in sys.modules])"
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
    assert out.stdout.strip() == "[]"


def test_read_only_blocks_changes(client: TestClient, config: dict[str, Any]) -> None:
    config["writable"] = False
    assert client.delete(f"{API}/flays/files").status_code == 503
    assert client.post(f"{API}/flays/ABC-1/play").status_code == 503
    assert client.post(f"{API}/flays/exists", json=["ABC-1"]).json() == {"ABC-1": False}


async def test_read_only_load_touches_nothing(config: dict[str, Any]) -> None:
    config["writable"] = False
    path = _file(config["options"]["storagePath"], "[S] [ABC-1][T][A][2020-01-02].MP4")
    await flay_source.reload_instance()
    flay = flay_source.instance.get("ABC-1")
    assert flay["release"] == "2020.01.02"
    assert flay["files"]["movie"] == [str(path)]
    assert path.exists()
    assert info_source.studios.find("S")  # 메모리에는 등록된다
    assert info_db.read_items(info_db.shared(), "studio") == []


async def test_load_normalizes_and_registers(config: dict[str, Any]) -> None:
    folder = config["options"]["storagePath"]
    _file(folder, "[S] [ABC-1][T][A  B,C][2020-01-02].MP4", 10)
    _file(folder, "[S][ABC-1][T][A B,C][2020.01.02].jpg", 5)
    _file(folder, "이름 형식이 아님.mp4")
    await flay_source.reload_instance()
    flay = flay_source.instance.get("ABC-1")
    assert Path(flay["files"]["movie"][0]).name == "[S][ABC-1][T][A  B,C][2020.01.02].mp4"
    assert flay["actressList"] == ["A B", "C"]
    assert flay["length"] == 15
    assert [s["name"] for s in info_db.read_items(info_db.shared(), "studio")] == ["S"]


async def test_normalize_does_not_overwrite(config: dict[str, Any]) -> None:
    folder = config["options"]["storagePath"]
    odd = _file(folder, "[S][ABC-1][T][A][2020-01-02].mp4", 3)
    good = _file(folder, "[S][ABC-1][T][A][2020.01.02].mp4", 7)
    await flay_source.reload_instance()
    assert (odd.stat().st_size, good.stat().st_size) == (3, 7)
    assert len(flay_source.instance.get("ABC-1")["files"]["movie"]) == 2


async def test_search(client: TestClient, config: dict[str, Any]) -> None:
    folder = config["options"]["storagePath"]
    _file(folder, "[S][ABC-1][나][A][2020.01.02].mp4")
    _file(folder, "[S][ABC-2][가][B][2021.01.02].mp4")
    await flay_source.reload_instance()
    result = client.post(f"{API}/flays/search?groupBy=title", json={"sort": "TITLE"}).json()
    assert result == ["가", "나"]
    flay_source.instance.get("ABC-1")["video"]["likes"] = [1]
    liked = client.post(f"{API}/flays/search?groupBy=opus", json={"withLikes": True}).json()
    assert liked == ["ABC-1"]
    assert [f["opus"] for f in client.get(f"{API}/flays?actress=B").json()] == ["ABC-2"]
    assert client.get(f"{API}/flays?actress=B&count=true").json() == 1
    assert [f["opus"] for f in client.get(f"{API}/flays?search=abc").json()] == ["ABC-2", "ABC-1"]


def test_error_body(client: TestClient) -> None:
    r = client.get(f"{API}/flays/NOPE/score?x=1")
    assert r.status_code == 404
    assert set(r.json()) == {"status", "message", "path", "timestamp"}
    assert r.json()["path"] == f"{API}/flays/NOPE/score?x=1"
    assert client.get(f"{API}/flays/NOPE").json() is None
    assert client.post(f"{API}/flays/exists", content="{").status_code == 400


@pytest.mark.parametrize(
    ("origin", "allowed"),
    [
        ("https://ai.kamoru.jk:3000", True),
        ("https://flay.kamoru.jk", True),
        ("https://localhost:3000", True),
        ("https://evilkamoru.jk", False),
        ("https://kamoru.jk.evil.com", False),
    ],
)
def test_cors(client: TestClient, origin: str, allowed: bool) -> None:
    r = client.get(f"{API}/health", headers={"Origin": origin})
    assert ("access-control-allow-origin" in r.headers) == allowed


def test_locale_order() -> None:
    values = ["b", "あ", "B", "a", "가", "1", "漢", "ア", "-"]
    assert sorted(values, key=locale_key) == ["-", "1", "가", "漢", "a", "b", "B", "あ", "ア"]
    assert locale_key("ド") == locale_key("ト\u3099")


def test_unloaded_list_is_not_reported_as_empty(client: TestClient) -> None:
    flay_source.instance.loaded = False
    assert client.post(f"{API}/flays/exists", json=["ABC-1"]).status_code == 503
    assert client.post(f"{API}/flays", json=["ABC-1"]).status_code == 503


async def test_request_waits_for_first_load(config: dict[str, Any]) -> None:
    _file(config["options"]["storagePath"], "[S][ABC-1][T][A][2020.01.02].mp4")
    flay_source.instance.loaded = flay_source.archive.loaded = False
    flay_source.start()
    await flay_source.wait_loaded()
    assert "ABC-1" in flay_source.instance.flays
