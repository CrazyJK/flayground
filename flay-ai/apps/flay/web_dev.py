"""개발 모드의 화면 서빙 — 화면 요청을 Next.js 개발 서버(`yarn dev`)로 넘겨 같은 주소에서 보이게 한다.

저장하면 바로 바뀌게 하는 WebSocket 연결도 함께 넘긴다. 개발 서버가 꺼져 있으면 빌드한 파일을 내준다.
"""

from __future__ import annotations

import asyncio
import ssl
import time

import httpx
import websockets
from starlette.requests import Request
from starlette.responses import StreamingResponse
from starlette.types import ASGIApp, Receive, Scope, Send
from starlette.websockets import WebSocket, WebSocketState

DEV_SERVER = "https://127.0.0.1:3000"
_ALIVE_SECONDS = 2.0
# 연결마다 따로 정해지는 헤더 — 그대로 넘기지 않는다
_PER_CONNECTION = {b"connection", b"keep-alive", b"transfer-encoding", b"upgrade"}


class DevWeb:
    """개발 서버가 떠 있으면 요청을 넘기고, 아니면 `fallback` 이 답하게 하는 ASGI 앱."""

    def __init__(self, fallback: ASGIApp, server: str = DEV_SERVER) -> None:
        self._fallback = fallback
        self._server = httpx.URL(server)
        self._ssl: ssl.SSLContext | None = None
        if self._server.scheme == "https":
            # 이 PC 안에서만 오가는 자체 서명 인증서라 검증하지 않는다
            self._ssl = ssl.create_default_context()
            self._ssl.check_hostname = False
            self._ssl.verify_mode = ssl.CERT_NONE
        self._client = httpx.AsyncClient(verify=self._ssl or True, timeout=None, trust_env=False)
        self._alive = False
        self._checked = -_ALIVE_SECONDS

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "websocket":
            await self._websocket(WebSocket(scope, receive, send))
        elif await self._is_alive():
            await self._http(scope, receive, send)
        else:
            await self._fallback(scope, receive, send)

    async def _is_alive(self) -> bool:
        """개발 서버가 떠 있는지. Windows 는 닫힌 포트의 거절이 2초쯤 걸려 짧게 끊고, 결과를 잠시 쓴다."""
        if time.monotonic() - self._checked >= _ALIVE_SECONDS:
            try:
                _, writer = await asyncio.wait_for(
                    asyncio.open_connection(self._server.host, self._server.port), 0.3
                )
                writer.close()
                self._alive = True
            except OSError:
                self._alive = False
            self._checked = time.monotonic()
        return self._alive

    def _url(self, scope: Scope) -> httpx.URL:
        """받은 주소의 경로와 조건을 그대로 붙인 개발 서버 주소."""
        path: bytes = scope.get("raw_path") or scope["path"].encode()
        query: bytes = scope["query_string"]
        return self._server.copy_with(raw_path=path + (b"?" + query if query else b""))

    async def _http(self, scope: Scope, receive: Receive, send: Send) -> None:
        request = Request(scope, receive)
        headers = [(k, v) for k, v in request.headers.raw if k not in _PER_CONNECTION]
        # client.request 는 기본 헤더를 더하므로 받은 헤더만 담아 직접 만든다
        forward = httpx.Request(
            request.method, self._url(scope), headers=headers, content=await request.body()
        )
        try:
            answer = await self._client.send(forward, stream=True)
        except httpx.TransportError:  # 확인한 직후에 꺼졌다
            self._alive = False
            await self._fallback(scope, receive, send)
            return
        try:
            response = StreamingResponse(answer.aiter_raw(), answer.status_code)
            response.raw_headers = [
                (k.lower(), v) for k, v in answer.headers.raw if k.lower() not in _PER_CONNECTION
            ]
            await response(scope, receive, send)
        finally:
            await answer.aclose()

    async def _websocket(self, browser: WebSocket) -> None:
        url = self._url(browser.scope)
        url = url.copy_with(scheme="wss" if self._ssl else "ws")
        try:
            # Origin 을 그대로 넘겨 허용한 주소인지는 개발 서버가 판단하게 한다
            server = await websockets.connect(
                str(url),
                ssl=self._ssl,
                origin=browser.headers.get("origin"),  # type: ignore[arg-type]
                proxy=None,
                max_size=None,
                ping_interval=None,
            )
        except (OSError, websockets.WebSocketException):
            await browser.close()
            return
        await browser.accept()

        async def to_browser() -> None:
            async for message in server:
                if isinstance(message, str):
                    await browser.send_text(message)
                else:
                    await browser.send_bytes(message)

        async def to_server() -> None:
            while (message := await browser.receive())["type"] == "websocket.receive":
                text = message.get("text")
                await server.send(text if text is not None else message["bytes"])

        # 어느 한쪽이 끊기면 나머지도 끊는다
        tasks = [asyncio.create_task(to_browser()), asyncio.create_task(to_server())]
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await server.close()
        if browser.client_state is WebSocketState.CONNECTED:
            await browser.close()
