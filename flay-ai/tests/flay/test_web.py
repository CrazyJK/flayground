"""화면 서빙 — 주소를 파일로 잇기, 캐시, 다른 주소에서 넘기기."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.flay.web import install_web


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    files = {
        "index.html": "home",
        "404.html": "없는 화면",
        "popup.html": "popup",
        "popup/cover.html": "cover",
        "_next/static/a.js": "js",
    }
    for name, text in files.items():
        path = tmp_path / "out" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    (tmp_path / "secret.html").write_text("secret", encoding="utf-8")
    app = FastAPI()
    install_web(app, tmp_path / "out")
    return TestClient(app, follow_redirects=False)


@pytest.mark.parametrize(
    ("path", "text"),
    [("/", "home"), ("/popup", "popup"), ("/popup/cover?x=1", "cover")],
)
def test_page_address_finds_html(client: TestClient, path: str, text: str) -> None:
    response = client.get(path)
    assert (response.status_code, response.text) == (200, text)
    assert response.headers["cache-control"] == "no-cache"


def test_hashed_files_are_cached(client: TestClient) -> None:
    assert "immutable" in client.get("/_next/static/a.js").headers["cache-control"]


def test_unknown_or_outside_path(client: TestClient) -> None:
    response = client.get("/nothing")
    assert (response.status_code, response.text) == (404, "없는 화면")
    assert client.get("/%2e%2e/secret").status_code == 404
    assert client.get("/..%5csecret").status_code == 404


@pytest.mark.parametrize(
    ("source", "target"),
    [
        ("/dist/popup.flay.html?opus=A-1", "/popup/flay?opus=A-1"),
        ("/dist/index.html", "/"),
        ("/dist/page.dashboard.html", "/dashboard"),
        ("/dist/page.flay-page.html", "/flay-page"),
        ("/dist/page.flay-basket.html", "/basket"),
        ("/stabilize", "/ai/studio/video"),
        ("/studio/edit?x=1", "/ai/studio/edit?x=1"),
        ("/diary", "/ai/diary"),
        ("/ico", "/ai/studio/ico"),
    ],
)
def test_moved_address(client: TestClient, source: str, target: str) -> None:
    response = client.get(source)
    assert (response.status_code, response.headers["location"]) == (308, target)


def test_nothing_without_build(tmp_path: Path) -> None:
    app = FastAPI()
    install_web(app, tmp_path / "out")
    assert TestClient(app).get("/").status_code == 404
