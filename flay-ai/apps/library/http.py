"""요청·응답 공용 — JSON 응답, 본문 읽기, 오류 응답, 읽기 전용 차단."""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from typing import Any

from fastapi import FastAPI, Request
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

from packages.library.errors import HttpError
from packages.library.settings import is_writable

log = logging.getLogger(__name__)

API_PREFIX = "/api/v1"
NO_CONTENT = 204

# 본문으로 조건을 받을 뿐 아무것도 바꾸지 않는 POST — 읽기 전용에서도 허용한다
_READ_ONLY_POSTS = frozenset(
    API_PREFIX + p for p in ("/flays", "/flays/search", "/flays/exists", "/crawling/records/lookup")
)


class Json(Response):
    """dict·list 를 그대로 내보내는 JSON 응답(검증·변환을 거치지 않아 큰 목록도 빠르다)."""

    media_type = "application/json"

    def render(self, content: Any) -> bytes:
        return json.dumps(content, ensure_ascii=False, separators=(",", ":")).encode()


async def read_json(request: Request) -> Any:
    """JSON 본문. 비어 있으면 빈 dict, 형식이 틀리면 400."""
    raw = await request.body()
    if not raw:
        return {}
    try:
        return json.loads(raw)
    except ValueError as e:
        raise HttpError(400, f"JSON 형식 오류: {e}") from e


def no_content() -> Response:
    return Response(status_code=NO_CONTENT)


def error_body(path: str, status: int, message: str) -> dict[str, Any]:
    timestamp = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    return {"status": status, "message": message, "path": path, "timestamp": timestamp}


def install_error_handlers(app: FastAPI) -> None:
    """모든 오류를 `{status, message, path, timestamp}` JSON 으로 응답한다."""

    def respond(request: Request, status: int, message: str) -> Response:
        path = request.url.path + (f"?{request.url.query}" if request.url.query else "")
        log.warning("[ERROR] %s %s - %d %s", request.method, request.url.path, status, message)
        return JSONResponse(error_body(path, status, message), status)

    @app.exception_handler(HttpError)
    async def _http_error(request: Request, e: HttpError) -> Response:
        return respond(request, e.status, e.message)

    @app.exception_handler(HTTPException)
    async def _starlette_error(request: Request, e: HTTPException) -> Response:
        return respond(request, e.status_code, str(e.detail))

    @app.exception_handler(Exception)
    async def _unexpected(request: Request, e: Exception) -> Response:
        return respond(request, 500, str(e) or "Internal Server Error")


class ReadOnlyGuard:
    """읽기 전용일 때 원본을 바꿀 수 있는 요청을 라우트에 닿기 전에 503 으로 막는다."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] == "http"
            and scope["method"] not in ("GET", "HEAD", "OPTIONS")
            and not is_writable()
            and scope["path"] not in _READ_ONLY_POSTS
        ):
            body = error_body(scope["path"], 503, "읽기 전용 모드입니다")
            await JSONResponse(body, 503)(scope, receive, send)
            return
        await self.app(scope, receive, send)
