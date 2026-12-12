"""크롤링 API — 수집된 포스트를 조회하고 본 기록을 남긴다.

수집은 flay-web 백엔드의 수집 잡이 하고(화면이 flay-web API 를 직접 호출한다),
이 라우터는 그 결과와 본 기록을 flay-web 과 공유하는 SQLite(packages/crawl/store.py)에서 직접 읽고 쓴다.

엔드포인트(prefix=/api/crawl):
  GET  /posts         수집된 포스트 목록(본 기록·보유 여부 포함)
  PUT  /seen/{opus}   '봤음' 기록 — localhost 전용
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request

from packages.crawl import store

router = APIRouter(prefix="/api/crawl", tags=["crawl"])


def _localhost_only(request: Request) -> None:
    client_host = request.client.host if request.client else ""
    if client_host not in ("127.0.0.1", "localhost", "::1", "ai.kamoru.jk"):
        raise HTTPException(403, "this crawl endpoint is localhost-only")


@router.get("/posts")
def posts(
    unseen: bool = Query(True, description="본 기록이 없는 포스트만"),
    limit: int = Query(60, ge=1, le=200),
    offset: int = Query(0, ge=0),
    oldest: bool = Query(False, description="오래된 것부터(기본은 최신순)"),
    context: int = Query(0, ge=0, le=50, description="가장 오래된 안 본 포스트보다 과거인 포스트 건수"),
) -> dict[str, Any]:
    """수집된 포스트 목록."""
    return store.list_posts(
        unseen=unseen, limit=limit, offset=offset, oldest=oldest, context=context
    )


@router.put("/seen/{opus}")
def seen(opus: str, request: Request) -> dict[str, Any]:
    """품번을 '봤음'으로 기록한다."""
    _localhost_only(request)
    try:
        return store.mark_seen(opus)
    except FileNotFoundError as e:
        raise HTTPException(503, "크롤링 저장소가 아직 없습니다(flay-web 에서 한 번 실행 필요)") from e
