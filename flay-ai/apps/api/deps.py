"""라우터 공용 — 로컬 접속 검사."""

from __future__ import annotations

from fastapi import HTTPException, Request

# 로컬로 보는 주소 — ai.kamoru.jk 는 hosts 파일로 127.0.0.1 에 매핑된 도메인
LOCAL_HOSTS = ("127.0.0.1", "localhost", "::1", "ai.kamoru.jk")


def require_local(request: Request, detail: str) -> None:
    """이 PC 에서 온 요청이 아니면 403.

    Args:
        request: 검사할 요청.
        detail: 403 응답에 담을 문구.
    """
    client_host = request.client.host if request.client else ""
    if client_host not in LOCAL_HOSTS:
        raise HTTPException(403, detail)
