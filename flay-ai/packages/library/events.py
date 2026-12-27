"""화면에 보내는 실시간 알림(SSE). 연결마다 큐를 하나씩 둔다."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncGenerator, Callable
from typing import Any

log = logging.getLogger(__name__)

_clients: set[asyncio.Queue[bytes]] = set()
_loop: asyncio.AbstractEventLoop | None = None
# `Notice` 메시지를 브라우저 푸시로도 보내는 함수. 푸시 모듈이 등록한다
_notice_handler: Callable[[str], None] | None = None


def bind_loop() -> None:
    """작업 스레드에서도 보낼 수 있게 서버의 이벤트 루프를 기억한다. 기동할 때 부른다."""
    global _loop
    _loop = asyncio.get_running_loop()


def set_notice_handler(handler: Callable[[str], None] | None) -> None:
    global _notice_handler
    _notice_handler = handler


def _frame(event: str, data: Any) -> bytes:
    payload = data if isinstance(data, str) else json.dumps(data, ensure_ascii=False)
    return f"event: {event}\ndata: {payload}\n\n".encode()


async def stream() -> AsyncGenerator[bytes, None]:
    """연결 하나의 이벤트를 내보낸다. 연결이 끊기면 정리한다."""
    queue: asyncio.Queue[bytes] = asyncio.Queue()
    _clients.add(queue)
    try:
        yield _frame("CONNECT", "connected")
        while True:
            yield await queue.get()
    finally:
        _clients.discard(queue)


def _event_name(obj: Any) -> str | None:
    """객체의 키로 이벤트 종류를 정한다."""
    if "opus" in obj and "actressList" in obj:
        return "FLAY"
    if "opus" in obj and "play" in obj:
        return "VIDEO"
    if "name" in obj and "homepage" in obj:
        return "STUDIO"
    if "name" in obj and "localName" in obj:
        return "ACTRESS"
    if "id" in obj and "group" in obj:
        return "TAG"
    if "type" in obj and "message" in obj:
        return "MESSAGE"
    return None


def send(obj: Any) -> None:
    """모든 연결에 보낸다. 작업 스레드에서 불러도 된다.

    Args:
        obj: 작품·영상·스튜디오·배우·태그 또는 `{"type": "Batch"|"Notice"|"CURL", "message": ...}`.
    """
    event = _event_name(obj)
    if event is None:
        return
    if event == "MESSAGE" and obj["type"] == "Notice" and _notice_handler:
        _notice_handler(obj["message"])
    if _loop is None:
        return
    # 보낸 뒤 객체가 바뀌어도 지금 내용이 가도록 여기서 문자열로 만든다
    frame = _frame(event, obj)
    _loop.call_soon_threadsafe(_publish, frame)


def _publish(frame: bytes) -> None:
    for queue in _clients:
        queue.put_nowait(frame)
