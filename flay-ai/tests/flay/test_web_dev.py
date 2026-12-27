"""개발 모드의 화면 서빙 — 개발 서버로 넘기기, 꺼져 있을 때 빌드한 파일 내주기."""

from __future__ import annotations

import socket
import threading
import time
from collections.abc import Iterator

import pytest
import uvicorn
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, PlainTextResponse
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.testclient import TestClient
from starlette.websockets import WebSocket, WebSocketDisconnect

from apps.flay.web_dev import DevWeb


async def _echo(request: Request) -> JSONResponse:
    """받은 요청을 그대로 적어 돌려준다."""
    return JSONResponse(
        {
            "method": request.method,
            "path": request.scope["raw_path"].decode(),
            "query": request.url.query,
            "host": request.headers["host"],
            "body": (await request.body()).decode(),
        },
        status_code=201,
        headers={"x-dev": "1"},
    )


async def _hmr(ws: WebSocket) -> None:
    """Origin 을 알리고, 글자와 바이너리를 한 번씩 되돌린 뒤 끊는다."""
    if ws.headers.get("origin") == "https://evil.example":
        await ws.close()
        return
    await ws.accept()
    await ws.send_text(f"{ws.headers.get('origin')} {ws.url.query}")
    await ws.send_text(await ws.receive_text())
    await ws.send_bytes(await ws.receive_bytes())
    await ws.close()


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(scope="module")
def dev_server() -> Iterator[str]:
    app = Starlette(
        routes=[
            WebSocketRoute("/_next/hmr", _hmr),
            Route("/{path:path}", _echo, methods=["GET", "POST"]),
        ]
    )
    port = _free_port()
    server = uvicorn.Server(uvicorn.Config(app, port=port, log_level="error"))
    thread = threading.Thread(target=server.run)
    thread.start()
    while not server.started:
        time.sleep(0.01)
    yield f"http://127.0.0.1:{port}"
    server.should_exit = True
    thread.join()


@pytest.fixture
def client(dev_server: str) -> Iterator[TestClient]:
    app = Starlette(routes=[Mount("/", DevWeb(PlainTextResponse("빌드한 화면"), dev_server))])
    with TestClient(app, base_url="https://flay.kamoru.jk") as client:
        yield client


def test_request_is_passed_as_is(client: TestClient) -> None:
    response = client.post("/ai/%ED%95%9C?a=1&b=%20", content="본문")
    assert (response.status_code, response.headers["x-dev"]) == (201, "1")
    assert response.json() == {
        "method": "POST",
        "path": "/ai/%ED%95%9C",
        "query": "a=1&b=%20",
        "host": "flay.kamoru.jk",
        "body": "본문",
    }


def test_websocket_both_ways(client: TestClient) -> None:
    headers = {"origin": "https://flay.kamoru.jk"}
    with client.websocket_connect("/_next/hmr?id=7", headers=headers) as ws:
        assert ws.receive_text() == "https://flay.kamoru.jk id=7"
        ws.send_text("글자")
        assert ws.receive_text() == "글자"
        ws.send_bytes(b"\x00\x01")
        assert ws.receive_bytes() == b"\x00\x01"
        with pytest.raises(WebSocketDisconnect):
            ws.receive_text()


def test_websocket_refused_by_dev_server(client: TestClient) -> None:
    headers = {"origin": "https://evil.example"}
    with (
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect("/_next/hmr", headers=headers),
    ):
        pass


def test_built_files_when_dev_server_is_off() -> None:
    app = DevWeb(PlainTextResponse("빌드한 화면"), f"http://127.0.0.1:{_free_port()}")
    assert TestClient(app).get("/").text == "빌드한 화면"
