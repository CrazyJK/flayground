"""전송(영상·자막·커버·이미지)과 오늘의 선택 엔드포인트."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from apps.library.main import create_app
from apps.library.routers import media
from packages.library import action, flay_source, image_source, today

API = "/api/v1"
MOVIE = f"{API}/flays/ABC-1/stream/movie/0"


@pytest.fixture
def client() -> TestClient:
    # with 없이 열어 기동 절차(실제 적재)를 돌리지 않는다
    return TestClient(create_app(), raise_server_exceptions=False)


@pytest.fixture(autouse=True)
def calls(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
    """외부 프로그램 실행을 기록만 하는 가짜로 바꾼다."""
    called: list[tuple[str, str]] = []
    monkeypatch.setattr(action, "play_file", lambda path: called.append(("play", path)))
    monkeypatch.setattr(action, "paint", lambda path: called.append(("paint", path)))
    monkeypatch.setattr(image_source, "_images", [])
    monkeypatch.setattr(image_source, "_changed", False)
    today._listed.clear()
    return called


async def _flay(
    library: dict[str, Any], *suffixes: str, content: bytes = b"0123456789"
) -> list[Path]:
    """작품 ABC-1 의 파일들을 만들고 적재한다."""
    folder = Path(library["flay"]["storagePath"])
    paths = [folder / f"[S][ABC-1][T][A][2020.01.02]{suffix}" for suffix in suffixes]
    for path in paths:
        path.write_bytes(content)
    await flay_source.reload_instance()
    return paths


@pytest.mark.parametrize(
    ("header", "status", "body", "content_range"),
    [
        (None, 200, b"0123456789", None),
        ("bytes=2-5", 206, b"2345", "bytes 2-5/10"),
        ("bytes=2-", 206, b"23456789", "bytes 2-9/10"),
        ("bytes=-3", 206, b"789", "bytes 7-9/10"),
        ("bytes=-500", 206, b"0123456789", "bytes 0-9/10"),
        ("bytes=0-999999999", 206, b"0123456789", "bytes 0-9/10"),
        ("bytes=0-1,4-5", 206, b"01", "bytes 0-1/10"),
        ("items=0-1", 200, b"0123456789", None),
        ("bytes=abc", 200, b"0123456789", None),
        ("bytes=-", 200, b"0123456789", None),
        ("bytes=5-2", 200, b"0123456789", None),
        ("bytes=20-2", 200, b"0123456789", None),
        ("bytes=10-", 416, b"", "bytes */10"),
        ("bytes=-0", 416, b"", "bytes */10"),
    ],
)
async def test_range(
    client: TestClient,
    library: dict[str, Any],
    header: str | None,
    status: int,
    body: bytes,
    content_range: str | None,
) -> None:
    await _flay(library, ".mp4")
    r = client.get(MOVIE, headers={"Range": header} if header else {})
    assert (r.status_code, r.content, r.headers.get("content-range")) == (
        status,
        body,
        content_range,
    )
    if status != 416:
        assert r.headers["content-type"] == "video/mp4"
        assert r.headers["content-length"] == str(len(body))
        assert "etag" not in r.headers
        assert "last-modified" not in r.headers


async def test_movie_head_if_range_and_empty_file(
    client: TestClient, library: dict[str, Any]
) -> None:
    await _flay(library, ".mp4")
    r = client.head(MOVIE)
    assert (r.status_code, r.content, r.headers["content-length"]) == (200, b"", "10")
    r = client.head(MOVIE, headers={"Range": "bytes=2-5"})
    assert (r.status_code, r.content, r.headers["content-length"]) == (206, b"", "4")
    assert client.get(MOVIE, headers={"Range": "bytes=2-5", "If-Range": '"x"'}).status_code == 206

    Path(flay_source.instance.get("ABC-1")["files"]["movie"][0]).write_bytes(b"")
    assert client.get(MOVIE, headers={"Range": "bytes=0-"}).status_code == 416


async def test_movie_not_gzipped(client: TestClient, library: dict[str, Any]) -> None:
    await _flay(library, ".rmvb", content=b"x" * 2000)
    r = client.get(MOVIE, headers={"Accept-Encoding": "gzip"})
    assert r.headers["content-length"] == "2000"
    assert r.headers.get("content-encoding") != "gzip"


async def test_movie_not_found(client: TestClient, library: dict[str, Any]) -> None:
    [movie] = await _flay(library, ".mp4")
    for index in ("1", "-1", "abc"):
        r = client.get(f"{API}/flays/ABC-1/stream/movie/{index}")
        assert (r.status_code, r.json()) == (404, {"message": "영상 파일을 찾을 수 없습니다"})
    r = client.get(f"{API}/flays/NOPE/stream/movie/0")
    assert (r.status_code, r.json()) == (404, {"message": "Archive Flay not found: NOPE"})
    movie.unlink()
    r = client.get(MOVIE)
    assert (r.status_code, r.json()) == (404, {"message": f"파일을 찾을 수 없습니다: {movie}"})


async def test_subtitles(client: TestClient, library: dict[str, Any]) -> None:
    content = "자막".encode("cp949")
    [srt] = await _flay(library, ".srt", content=content)
    url = f"{API}/flays/ABC-1/stream/subtitles/0"
    r = client.get(url, headers={"Range": "bytes=0-1"})
    assert (r.status_code, r.content) == (200, content)
    assert r.headers["content-type"] == "text/srt; charset=utf-8"
    etag = r.headers["etag"]
    assert client.get(url, headers={"If-None-Match": etag}).status_code == 304
    assert client.head(url).headers["content-length"] == str(len(content))
    assert client.get(f"{API}/flays/ABC-1/stream/subtitles/1").status_code == 404
    srt.unlink()
    r = client.get(url)
    assert r.status_code == 404
    assert set(r.json()) == {"message"}


async def test_cover(client: TestClient, library: dict[str, Any]) -> None:
    [cover] = await _flay(library, ".jpg")
    url = f"{API}/static/cover/ABC-1"
    r = client.get(url, headers={"Range": "bytes=0-1"})
    assert (r.status_code, r.content, r.headers["content-type"]) == (
        200,
        b"0123456789",
        "image/jpeg",
    )
    assert not {"etag", "last-modified", "cache-control"} & set(r.headers)
    assert client.head(url).status_code == 200

    flay_source.archive.flays = flay_source.instance.flays
    flay_source.instance.flays = {}
    assert client.get(url).status_code == 200
    cover.unlink()
    r = client.get(url)
    assert (r.status_code, r.content) == (404, b"")
    assert client.get(f"{API}/static/cover/NOPE").status_code == 404


async def test_images(
    client: TestClient, library: dict[str, Any], calls: list[tuple[str, str]]
) -> None:
    assert client.get(f"{API}/images?random=true").json() == {"message": "이미지가 없습니다"}
    folder = Path(library["flay"]["imagePaths"][0])
    (folder / "a.png").write_bytes(b"a")
    (folder / "b.jfif").write_bytes(b"bb")
    await image_source.load()

    images = client.get(f"{API}/images").json()
    assert set(images[0]) == {"idx", "name", "path", "length", "modified", "file"}
    assert client.get(f"{API}/images?count=true").json() == 2
    assert client.get(f"{API}/images?random=true").json() in images
    assert client.get(f"{API}/images/1").json() == images[1]
    r = client.get(f"{API}/static/image/0")
    assert (r.content, r.headers["content-type"]) == (b"a", "image/png")
    assert (
        client.head(f"{API}/static/image/1").headers["content-type"] == "application/octet-stream"
    )

    assert client.post(f"{API}/images/1/paint").status_code == 204
    assert calls == [("paint", str(folder / "b.jfif"))]

    for idx in ("abc", "1abc", "-1", "1.5", "0x10", "2"):
        assert client.get(f"{API}/images/{idx}").status_code == 404, idx
        assert client.delete(f"{API}/images/{idx}").status_code == 404, idx
        assert client.post(f"{API}/images/{idx}/paint").status_code == 404, idx
        assert client.get(f"{API}/static/image/{idx}").content == b"", idx
    assert client.get(f"{API}/images/abc").json() == {"message": "Image not found: idx=NaN"}
    assert len(list(folder.iterdir())) == 2

    assert client.delete(f"{API}/images/0").status_code == 204
    assert not (folder / "a.png").exists()
    assert client.get(f"{API}/images/0").json()["name"] == "b"


def test_upload(client: TestClient, library: dict[str, Any]) -> None:
    upload = Path(library["flay"]["imagePaths"][0]) / "_upload"
    upload.mkdir()
    r = client.post(
        f"{API}/images",
        files=[
            ("file", ("한글.jpg", b"abc", "image/jpeg")),
            ("file", ("../../x.png", b"de", "image/png")),
        ],
    )
    assert r.status_code == 200
    saved = r.json()
    assert [(i["idx"], i["name"], i["length"]) for i in saved] == [
        (0, "한글.jpg", 3),
        (1, "x.png", 2),
    ]
    assert [Path(i["file"]).parent for i in saved] == [upload, upload]
    assert Path(saved[0]["file"]).read_bytes() == b"abc"
    assert saved[0]["path"] == str(upload)
    assert image_source._changed

    assert client.post(f"{API}/images").json() == {"message": "파일이 없습니다"}
    assert client.post(f"{API}/images", files={"other": ("a.jpg", b"a")}).status_code == 500
    assert len(list(upload.iterdir())) == 2


def test_today_picks(
    client: TestClient, library: dict[str, Any], calls: list[tuple[str, str]], tmp_path: Path
) -> None:
    folder = Path(library["flay"]["todayisPaths"][0])
    (folder / "sub").mkdir()
    movie = folder / "sub" / "a.MP4"
    movie.write_bytes(b"0123456789")
    (folder / "b.avi").write_bytes(b"x" * 2000)
    (folder / "c.txt").write_bytes(b"x")
    outside = tmp_path / "outside.mp4"
    outside.write_bytes(b"x")

    assert client.get(f"{API}/today-picks/stream/{today.pick_id(str(movie))}").status_code == 404
    picks = {p["fileName"]: p for p in client.get(f"{API}/today-picks").json()}
    assert set(picks) == {"a.MP4", "b.avi"}
    pick = picks["a.MP4"]
    assert pick == {
        "uuid": today.pick_id(str(movie)),
        "fileName": "a.MP4",
        "filePath": str(movie),
        "fileLength": 10,
    }
    assert len(pick["uuid"]) == 32

    r = client.get(f"{API}/today-picks/stream/{pick['uuid']}", headers={"Range": "bytes=2-5"})
    assert (r.status_code, r.content, r.headers["content-type"]) == (206, b"2345", "video/mp4")
    r = client.get(
        f"{API}/today-picks/stream/{picks['b.avi']['uuid']}", headers={"Accept-Encoding": "gzip"}
    )
    assert (r.headers["content-type"], r.headers["content-length"]) == (
        "application/octet-stream",
        "2000",
    )

    for body in ({"filePath": str(outside)}, {}, []):
        assert client.post(f"{API}/today-picks/play", json=body).status_code == 404
        assert client.request("DELETE", f"{API}/today-picks", json=body).status_code == 404
    assert outside.exists()
    assert calls == []

    assert client.post(f"{API}/today-picks/play", json=pick).status_code == 204
    assert calls == [("play", str(movie))]
    assert client.request("DELETE", f"{API}/today-picks", json=pick).status_code == 204
    assert not movie.exists()
    assert client.get(f"{API}/today-picks/stream/{pick['uuid']}").status_code == 404


def test_read_only(
    client: TestClient, library: dict[str, Any], calls: list[tuple[str, str]]
) -> None:
    library["writable"] = False
    assert client.post(f"{API}/images", files={"file": ("a.jpg", b"a")}).status_code == 503
    assert client.delete(f"{API}/images/0").status_code == 503
    assert client.post(f"{API}/images/0/paint").status_code == 503
    assert client.post(f"{API}/today-picks/play", json={}).status_code == 503
    assert client.request("DELETE", f"{API}/today-picks", json={}).status_code == 503
    assert calls == []


async def test_disconnect_stops_reading(tmp_path: Path) -> None:
    path = tmp_path / "big.mp4"
    path.write_bytes(b"x" * 64 * 1024 * 50)
    sent: list[int] = []
    gone = asyncio.Event()

    async def receive() -> dict[str, Any]:
        await gone.wait()
        return {"type": "http.disconnect"}

    async def send(message: Any) -> None:
        if message["type"] == "http.response.body":
            sent.append(len(message["body"]))
            gone.set()

    scope = {"type": "http", "method": "GET", "headers": []}
    await media._Binary(str(path), "video/mp4", ranged=True)(scope, receive, send)
    assert len(sent) < 50
