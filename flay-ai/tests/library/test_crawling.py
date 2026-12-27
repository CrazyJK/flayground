"""크롤링 — 파싱·본 기록·수집 잡·curl. 임시 DB 와 가짜 프로그램·네트워크만 쓴다."""

from __future__ import annotations

import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from apps.library.main import create_app
from packages.library import browser_fetch, crawling, downloader, events

API = "/api/v1"
CHALLENGE = "<title>Just a moment...</title>"


@pytest.fixture(autouse=True)
def db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "crawling.db"
    monkeypatch.setattr(crawling, "crawl_db_path", lambda: path)
    monkeypatch.setattr(crawling, "RETRY_DELAYS", (0, 0, 0))
    monkeypatch.setattr(crawling, "PAGE_INTERVAL", 0)
    crawling._status.update(status="idle")
    return path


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


def _card(opus: str, tag: bool = True) -> str:
    tags = '<div class="tags"><a class="tag" href="/tag/x">태그</a></div>' if tag else ""
    return f"""<div><img class="cover" src="/c/{opus}"><div class="card-content">
      <h3 class="title"><a href="/v/{opus}">{opus}</a></h3>
      <p class="subtitle"><a href="/d/1">Jan. 5, 2024</a></p>
      {tags}
      <p> 제목 {opus} </p>
      <p>Release date: 2024-02-03</p>
      <div class="mb-2 buttons are-small"><a href="/a/1">Umi (うみ)</a></div>
      <div class="is-uppercase has-text-weight-bold buttons">
        <a href="https://dl.example/1"> Magnet <span class="tooltip" data-tooltip="HD"></span>
          <span class="tooltip" data-tooltip="SUB"></span></a></div>
    </div></div>"""


def _page(*opuses: str, tag: bool = True) -> str:
    cards = "".join(_card(o, tag) for o in opuses)
    return f'<div id="content"><div><div><div></div><div><div>{cards}</div></div></div></div></div>'


@pytest.mark.parametrize("tag", [True, False])
def test_parse(tag: bool) -> None:
    [post] = crawling.parse_list_html(_page("ABC-1", tag=tag))
    assert post == {
        "opus": "ABC-1",
        "opusHref": "https://www.nanojav.com/v/ABC-1",
        "cover": "https://www.nanojav.com/c/ABC-1",
        "release": "2024-02-03",
        "posted": "2024-01-05",
        "postedHref": "https://www.nanojav.com/d/1",
        "title": "제목 ABC-1",
        "actressList": [{"text": "Umi (うみ)", "href": "https://www.nanojav.com/a/1"}],
        "downloadList": [{"text": "Magnet", "href": "https://dl.example/1", "type": "HD,SUB"}],
        "tagList": [{"text": "태그", "href": "https://www.nanojav.com/tag/x"}] if tag else [],
    }
    assert crawling.parse_list_html("") == []
    assert crawling.parse_list_html("<p>없음</p>") == []


def test_records(client: TestClient) -> None:
    lookup = f"{API}/crawling/records/lookup"
    assert client.post(lookup, json={"opusList": ["A"]}).json() == {}
    assert client.put(f"{API}/crawling/records/A", json={"date": 100}).json() == {
        "opus": "A",
        "date": 100,
    }
    r = client.post(
        f"{API}/crawling/records/import",
        json={"records": [{"opus": "A", "date": 50}, {"opus": "B", "date": 5}]},
    )
    assert r.json() == {"imported": 1, "total": 2}
    assert client.post(lookup, json={"opusList": ["A", "C"]}).json() == {
        "A": {"opus": "A", "date": 100}
    }
    for method, path, body in (
        ("post", "records/lookup", {"opusList": [1]}),
        ("put", "records/A", {"date": "1"}),
        ("put", "records/A", {"date": True}),
        ("post", "records/import", {"records": [{"opus": "", "date": 1}]}),
        ("post", "collect", {"maxPages": 0}),
        ("post", "collect", {"maxPages": 1.5}),
        ("post", "collect", {"maxPages": 51}),
    ):
        response = client.request(method, f"{API}/crawling/{path}", json=body)
        assert response.status_code == 400, (path, body)
        assert list(response.json()) == ["error"]


def test_read_only(client: TestClient, db: Path, library: dict[str, Any]) -> None:
    library["writable"] = False
    assert client.get(f"{API}/crawling/posts").json() == {"total": 0, "items": []}
    assert client.post(f"{API}/crawling/records/lookup", json={"opusList": ["A"]}).json() == {}
    assert not db.exists()
    db.touch()  # 표가 없는 DB
    assert client.get(f"{API}/crawling/posts").json() == {"total": 0, "items": []}
    assert db.stat().st_size == 0
    assert client.put(f"{API}/crawling/records/A", json={"date": 1}).status_code == 503
    assert client.post(f"{API}/crawling/collect", json={}).status_code == 503
    assert client.get(f"{API}/crawling/curl?url=https://x.test/").status_code == 503


def test_posts_order_and_resume() -> None:
    def post(opus: str) -> dict[str, Any]:
        return crawling.parse_list_html(_page(opus))[0]

    since = crawling.begin_collect(1000)
    assert crawling.save_post_page([post("A"), post("B")], 1, 1000, since) == (2, 0)
    # 끝내지 못한 실행의 포스트는 아는 항목으로 세지 않고, 이어받은 실행의 위치로 옮긴다
    since = crawling.begin_collect(2000)
    assert since == 1000
    assert crawling.save_post_page([post("C"), post("A")], 1, 2000, since) == (1, 0)
    crawling.complete_collect()
    since = crawling.begin_collect(3000)
    assert crawling.save_post_page([post("A")], 1, 3000, since) == (0, 1)

    result = crawling.list_posts(False, 10, 0)
    assert [(p["opus"], p["collectedAt"]) for p in result["items"]] == [
        ("C", 2000),
        ("A", 2000),
        ("B", 1000),
    ]
    crawling.put_seen("A", 7)
    assert crawling.list_posts(True, 10, 0)["total"] == 2
    page = crawling.list_posts(False, 1, 1)
    assert page["total"] == 3 and page["items"][0]["seenAt"] == 7
    assert page["items"][0]["downloadList"][0]["type"] == "HD,SUB"


def test_posts_route_limits(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[Any, ...]] = []
    monkeypatch.setattr(crawling, "list_posts", lambda *a: calls.append(a) or {})
    client.get(f"{API}/crawling/posts")
    client.get(f"{API}/crawling/posts?unseen=true&limit=999&offset=-3")
    assert calls == [(False, 60, 0), (True, 200, 0)]


async def _collect(
    monkeypatch: pytest.MonkeyPatch, pages: list[str], max_pages: int, refresh: bool = False
) -> dict[str, Any]:
    async def fetch(url: str) -> str:
        return pages[int(url.rsplit("=", 1)[1]) - 1]

    monkeypatch.setattr(crawling, "fetch_page_html", fetch)
    started, status = crawling.start_collect(max_pages, refresh)
    assert started and status["status"] == "running"
    assert crawling.start_collect(max_pages)[0] is False
    assert crawling._task
    await crawling._task
    return crawling.collect_status()


async def test_collect(monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_http(
        monkeypatch,
        lambda r: httpx.Response(302, headers={"location": "https://img.test" + r.url.path}),
    )
    monkeypatch.setattr(crawling, "STOP_KNOWN_COUNT", 1)
    pages = [_page("A"), _page("B"), "<p></p>"]

    status = await _collect(monkeypatch, pages, 2)
    assert (status["status"], status["stoppedReason"], status["newCount"]) == (
        "done",
        "maxPages",
        2,
    )
    assert crawling.list_posts(False, 10, 0)["items"][0]["cover"] == "https://img.test/c/A"
    status = await _collect(monkeypatch, pages, 5)
    assert (status["stoppedReason"], status["page"]) == ("empty", 3)
    status = await _collect(monkeypatch, pages, 5)
    assert (status["stoppedReason"], status["page"], status["newCount"]) == ("known", 1, 0)
    status = await _collect(monkeypatch, pages, 5, refresh=True)
    assert (status["stoppedReason"], status["collected"]) == ("empty", 2)

    status = await _collect(monkeypatch, [""], 5)
    assert (status["status"], status["error"]) == ("error", "응답 없음")
    assert status["finishedAt"]


def test_collect_route(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[int, bool]] = []
    monkeypatch.setattr(
        crawling,
        "start_collect",
        lambda *a: calls.append(a) or (len(calls) == 1, {"status": "running"}),
    )
    assert client.post(f"{API}/crawling/collect").status_code == 202
    assert (
        client.post(f"{API}/crawling/collect", json={"maxPages": 3, "refresh": True}).status_code
        == 409
    )
    assert calls == [(10, False), (3, True)]
    assert client.get(f"{API}/crawling/collect/status").json()["status"] == "idle"


def test_curl(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    commands: list[list[str]] = []
    sent: list[dict[str, Any]] = []
    output = [b"<p>ok</p>"]

    def run(args: list[str], **kwargs: Any) -> SimpleNamespace:
        commands.append(args)
        assert "shell" not in kwargs
        return SimpleNamespace(stdout=output[0])

    monkeypatch.setattr(subprocess, "run", run)
    monkeypatch.setattr(events, "send", sent.append)
    url = 'http://example.com/x" & calc & "'
    assert client.get(f"{API}/crawling/curl", params={"url": url}).status_code == 204
    assert commands == [["curl", "-s", "--compressed", "--", url]]
    assert sent[-1] == {"type": "CURL", "message": "<p>ok</p>", "url": url}

    for bad in ("", "file:///C:/Windows/win.ini", "-o out", "ftp://example.com"):
        assert client.get(f"{API}/crawling/curl", params={"url": bad}).status_code == 400
    assert len(commands) == 1

    # 챌린지 페이지면 크롬으로 다시 받고, playwright 가 없으면 사유를 알린다
    output[0] = CHALLENGE.encode()
    monkeypatch.setitem(sys.modules, "playwright.async_api", None)
    monkeypatch.setattr(browser_fetch, "_context", None)
    client.get(f"{API}/crawling/curl", params={"url": "https://x.test/"})
    assert sent[-1]["message"] == ""
    assert sent[-1]["error"].startswith("Cloudflare 차단 — playwright")


async def test_browser_fetch(monkeypatch: pytest.MonkeyPatch) -> None:
    contents = [CHALLENGE, "<p>본문</p>"]
    closed: list[bool] = []

    class Page:
        async def goto(self, url: str, **kwargs: Any) -> None:
            pass

        async def content(self) -> str:
            return contents.pop(0)

        async def close(self) -> None:
            closed.append(True)

    class Context:
        def on(self, *args: Any) -> None:
            pass

        async def new_page(self) -> Page:
            return Page()

    class Chromium:
        async def launch_persistent_context(self, profile: str, **kwargs: Any) -> Context:
            assert kwargs["channel"] == "chrome" and not kwargs["headless"]
            return Context()

    class Starter:
        async def start(self) -> SimpleNamespace:
            return SimpleNamespace(chromium=Chromium())

    fake = ModuleType("playwright.async_api")
    fake.async_playwright = Starter  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "playwright.async_api", fake)
    monkeypatch.setattr(browser_fetch, "_context", None)
    monkeypatch.setattr(browser_fetch, "_playwright", None)
    monkeypatch.setattr(browser_fetch, "POLL", 0)
    assert await browser_fetch.fetch_html("https://x.test/") == "<p>본문</p>"
    assert closed == [True]


def test_jsoup(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_http(monkeypatch, lambda r: httpx.Response(404, content="<p>가</p>".encode()))
    r = client.get(f"{API}/crawling/jsoup?url=https://x.test/")
    assert (r.status_code, r.text) == (200, "<p>가</p>")
    assert r.headers["content-type"].startswith("text/html")
    assert client.get(f"{API}/crawling/jsoup").status_code == 400
