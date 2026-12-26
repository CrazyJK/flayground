"""Ollama 공용 헬퍼 — 설정의 서버 주소 조립과 스트림 응답 읽기.

요청 내용(모델·think·options·timeout)은 호출하는 쪽에서 정한다.
"""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator

import httpx

from packages.settings import load_config


def ollama_url(path: str) -> str:
    """config.server.ollama 주소에 API 경로를 붙인다.

    Args:
        path: "/api/chat" 처럼 '/' 로 시작하는 경로.

    Returns:
        요청에 쓸 전체 URL.
    """
    return load_config()["server"]["ollama"].rstrip("/") + path


async def stream_chunks(resp: httpx.Response) -> AsyncGenerator[dict, None]:
    """스트리밍 응답(한 줄에 JSON 하나)을 청크 dict 로 내보낸다. 빈 줄과 깨진 줄은 건너뛴다.

    Args:
        resp: client.stream(...) 으로 연 응답.

    Yields:
        줄마다 파싱한 dict.
    """
    async for line in resp.aiter_lines():
        if not line:
            continue
        try:
            yield json.loads(line)
        except json.JSONDecodeError:
            continue
