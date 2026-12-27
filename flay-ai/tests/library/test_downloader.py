"""내려받기 — URL 프록시와 페이지 이미지 저장. 네트워크는 가짜 전송 계층으로 바꾼다."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import lxml.html
import pytest
from fastapi.testclient import TestClient

from apps.library.main import create_app
from packages.library import downloader

API = "/api/v1"


@pytest.fixture
def client() -> TestClient:
    return TestClient(create_app(), raise_server_exceptions=False)


def _fake_http(
    monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], httpx.Response]
) -> None:
    monkeypatch.setattr(
        downloader,
        "http_client",
        lambda **kw: httpx.AsyncClient(transport=httpx.MockTransport(handler), **kw),
    )


async def test_disposition_is_latin1(monkeypatch: pytest.MonkeyPatch) -> None:
    value = 'attachment; filename="é.torrent"'.encode("latin-1")
    _fake_http(
        monkeypatch, lambda r: httpx.Response(200, headers=[(b"content-disposition", value)])
    )
    result = await downloader.proxy_download("https://x.test/a")
    assert result == (200, b"", "application/octet-stream", "é.torrent")


def test_download(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/blocked":
            return httpx.Response(403)
        if request.url.path == "/named":
            headers = [(b"content-disposition", b'attachment; filename="n.torrent"')]
            return httpx.Response(200, headers=headers, content=b"T")
        return httpx.Response(200, headers={"content-type": "image/png"}, content=b"P")

    _fake_http(monkeypatch, handler)
    url = f"{API}/download"
    r = client.post(url, files={"url": (None, "https://x.test/a/pic.png?v=1")})
    assert (r.status_code, r.content, r.headers["content-type"]) == (200, b"P", "image/png")
    assert r.headers["content-disposition"] == 'attachment; filename="pic.png"'
    r = client.post(url, data={"url": "https://x.test/named"})
    assert r.headers["content-disposition"] == 'attachment; filename="n.torrent"'
    assert r.headers["content-type"] == "application/octet-stream"
    r = client.post(url, params={"url": "https://x.test/"})
    assert r.headers["content-disposition"] == 'attachment; filename="downloaded_file"'
    r = client.post(url, files={"url": (None, "https://x.test/blocked")})
    assert (r.status_code, r.json()) == (403, {"error": "다운로드 실패: HTTP 403"})
    assert client.post(url).status_code == 400


def _images(request: httpx.Request) -> httpx.Response:
    path = request.url.path
    if path == "/old":
        return httpx.Response(302, headers={"location": "/page"})
    if path == "/loop":
        return httpx.Response(302, headers={"location": "/loop"})
    if path == "/bad":
        return httpx.Response(302, headers={"location": "http://x.test:abc/"})
    if path == "/page":
        html = (
            '<title>A: b/c?</title><h1 class="t">제목  둘</h1>'
            '<img src="/big.png"><img src="small.png"><img src="/text"><img src="/gone"><img src="/noext">'
        )
        return httpx.Response(200, content=html.encode())
    if path == "/text":
        return httpx.Response(200, headers={"content-type": "text/html"}, content=b"x" * 2000)
    if path == "/gone":
        return httpx.Response(404)
    size = 10 if path == "/small.png" else 2000
    return httpx.Response(200, headers={"content-type": "image/webp"}, content=b"x" * size)


def _request(client: TestClient, **params: Any) -> Any:
    return client.post(f"{API}/images/page-download", params=params)


def test_page_download(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, library: dict[str, Any]
) -> None:
    _fake_http(monkeypatch, _images)
    root = library["flay"]["imagePaths"][0]
    params = {
        "pageUrl": "https://x.test/old",
        "downloadDir": root,
        "folderName": "f",
        "minimumKbSize": "1",
    }
    result = _request(client, **params).json()
    folder = Path(root) / "f"
    assert result["result"] is True
    assert result["message"] == "2/5 이미지 다운로드 완료"
    assert result["localPath"] == str(folder)
    assert result["imageFiles"] == [str(folder / "A_bc-0001.png"), str(folder / "A_bc-0005.webp")]
    assert result["imageUrls"][1] == "https://x.test/small.png"

    # 같은 이름의 다른 파일은 덮어쓰지 않는다
    (folder / "A_bc-0001.png").write_bytes(b"old")
    again = _request(client, **params).json()
    assert again["imageFiles"][0] == str(folder / "A_bc-0001_2.png")
    assert (folder / "A_bc-0001.png").read_bytes() == b"old"

    named = _request(client, **params, titleCssQuery="h1.t").json()
    assert Path(named["imageFiles"][0]).name == "제목_둘-0001.png"


@pytest.mark.parametrize(
    ("path", "message"),
    [("loop", "리다이렉트가 너무 많습니다"), ("bad", "")],
)
def test_page_download_failure(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    library: dict[str, Any],
    path: str,
    message: str,
) -> None:
    _fake_http(monkeypatch, _images)
    root = library["flay"]["imagePaths"][0]
    r = _request(client, pageUrl=f"https://x.test/{path}", downloadDir=root, folderName="f")
    assert r.status_code == 200
    assert r.json()["result"] is False
    assert r.json()["message"] and message in r.json()["message"]


def test_page_download_rejects(client: TestClient, tmp_path: Path, library: dict[str, Any]) -> None:
    root = library["flay"]["imagePaths"][0]
    url = "https://x.test/page"
    assert _request(client, pageUrl=url, downloadDir=root).status_code == 400
    for download_dir, folder in (
        (str(tmp_path / "other"), "f"),
        (root, "../escape"),
        (str(tmp_path), "images"),
    ):
        r = _request(client, pageUrl=url, downloadDir=download_dir, folderName=folder)
        assert r.status_code == 400, (download_dir, folder)
    assert not (tmp_path / "other").exists() and not (tmp_path / "escape").exists()
    library["writable"] = False
    assert _request(client, pageUrl=url, downloadDir=root, folderName="f").status_code == 503


@pytest.mark.parametrize(
    ("selector", "expected"),
    [
        ("p", ["1", "2", "3"]),
        ("#a > p.x", ["1"]),
        ("div p:nth-child(2)", ["2"]),
        ("p:last-child", ["3"]),
        ('p[data-k="v"]', ["2"]),
        ("p[data-k^=v]", ["2"]),
        ("p.x + p", ["2"]),
        ("p.x ~ p", ["2", "3"]),
        ("p.x, p:last-child", ["1", "3"]),
    ],
)
def test_css_to_xpath(selector: str, expected: list[str]) -> None:
    doc = lxml.html.fromstring('<div id="a"><p class="x y">1</p><p data-k="v">2</p><p>3</p></div>')
    assert [e.text for e in doc.xpath(downloader.css_to_xpath(selector))] == expected


def test_css_unsupported() -> None:
    for selector in ("p:not(.x)", "p::text", ">"):
        with pytest.raises(ValueError):
            downloader.css_to_xpath(selector)
