"""실시간 알림(SSE)."""

from __future__ import annotations

from fastapi import APIRouter
from starlette.responses import StreamingResponse

from packages.library import events

router = APIRouter()


@router.get("/sse")
async def sse() -> StreamingResponse:
    headers = {"Cache-Control": "no-cache"}
    return StreamingResponse(events.stream(), media_type="text/event-stream", headers=headers)
