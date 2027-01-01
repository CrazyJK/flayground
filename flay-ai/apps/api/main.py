"""flayAI FastAPI app.

AI_PLAN.md §8.1, §9.1.
- 127.0.0.1 only (binding 검증)
- CORS 화이트리스트
- 이 파일의 엔드포인트(나머지는 routers/ 의 각 라우터):
    POST /api/search                  (SSE 스트리밍)
    POST /api/search/videos           (필터 + 검색)
    POST /api/translate               (단일 텍스트)
    GET  /api/videos/{opus}
    GET  /api/actresses/{name}
    GET  /api/similar/{opus}          (비슷한 영상)
    GET  /api/admin/stats             (운영 요약)
    GET  /static/posters/{opus}       (포스터 파일 서빙)
    GET  /static/diary-assets/{name}  (일기 첨부 파일 서빙)
    GET  /healthz
"""

from __future__ import annotations

import asyncio
import json
import logging
import sys
import time
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, cast

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from apps.api.deps import LOCAL_HOSTS, require_local
from apps.api.routers._gpu import keep_only
from apps.api.sse import SSE_HEADERS, sse_frame
from packages.indexer.db import connect
from packages.indexer.translate import translate_text
from packages.rag.router import route_search
from packages.rag.tools import (
    get_actress,
    get_video,
    search_videos,
    similar_to,
    stats,
)
from packages.settings import load_config

log = logging.getLogger(__name__)


# --- 모델 --------------------------------------------------------


class SearchRequest(BaseModel):
    query: str = Field(..., description="사용자 자연어 질의")
    history: list[dict] = Field(default_factory=list)
    limit: int = Field(10, ge=1, le=100, description="검색 결과 최대 개수")
    kind: str | None = Field(None, description="instance/archive 필터 (None/빈값 = 전체)")


class SearchVideosRequest(BaseModel):
    query: str = ""
    year: int | None = None
    month: int | None = None
    actress: str | None = None
    tag: str | None = None
    studio: str | None = None
    kind: str = "any"
    playable: bool | None = None
    min_rank: int | None = None
    limit: int = 10


class TranslateRequest(BaseModel):
    text: str
    target: str = "ko"
    sentencewise: bool = False


# --- 앱 ----------------------------------------------------------


async def _warmup_face_model() -> None:
    """InsightFace buffalo_l 모델을 백그라운드로 미리 로드해 첫 요청 지연(10~30초)을 제거한다.

    - 이벤트 루프 차단 방지 위해 to_thread 사용
    - 실패해도 API 기동에는 영향 없음 (첫 호출 시 다시 시도)
    """
    import asyncio

    try:
        from packages.indexer.faces import _load_face_app

        await asyncio.to_thread(_load_face_app)
        log.info("InsightFace warmup done")
    except Exception as e:
        log.warning("InsightFace warmup failed (will retry on first request): %s", e)


def _quiet_exception_handler(loop, context):
    """Windows ProactorEventLoop에서 클라이언트 연결 종료 시 발생하는
    ConnectionResetError 콜백 로그를 억제한다."""
    exc = context.get("exception")
    if isinstance(exc, ConnectionResetError):
        return
    loop.default_exception_handler(context)


@asynccontextmanager
async def _lifespan(app: FastAPI):
    import asyncio

    asyncio.get_running_loop().set_exception_handler(_quiet_exception_handler)

    cfg = load_config()
    host = cfg["server"]["host"]
    # hosts 파일로 127.0.0.1에 매핑된 로컬 도메인도 허용
    if host not in LOCAL_HOSTS:
        log.error("FastAPI must bind to localhost only. config.server.host=%s", host)
        sys.exit(1)
    # 일기 서브시스템 스키마/컬렉션 준비(멱등)
    try:
        from packages.diary.schema import ensure_diary_collection, init_diary_schema
        from packages.indexer.db import connect as _connect
        from packages.talk.schema import init_talk_schema

        _c = _connect()
        init_diary_schema(_c)
        init_talk_schema(_c)
        _c.close()
        from packages.indexer.embed_text import _qdrant

        ensure_diary_collection(_qdrant())
    except Exception as e:
        log.warning("diary 초기화 건너뜀(첫 요청 때 재시도): %s", e)
    # 관리자 SSE — executor 스레드에서 kick 할 때 쓸 이벤트 루프 참조를 잡아둔다
    from apps.api.routers import admin as _admin
    from apps.api.routers import admin_events as _admin_events

    _admin_events.bind_loop()
    # 앞선 서버가 켜 둔 채 끝나 남은 사진 편집 엔진 정리 — GPU 메모리를 쥐고 있다
    try:
        from packages.photo import edit as _photo_edit

        _photo_edit.stop_engine()
    except Exception as e:
        log.warning("photo edit engine cleanup failed: %s", e)
    # 백그라운드 워밍업 — 기동을 막지 않음
    asyncio.create_task(_warmup_face_model())
    # 검색 LLM(qwen)은 상주시키지 않는다 — 첫 사용 시 로드되고 Ollama 기본(5분) 유휴 후 해제.
    # (영상 시청 등 다른 GPU 작업에 VRAM 양보. 인덱싱 진입 시엔 ollama_vram 훅이 언로드.)
    yield
    # 종료 정리 — 켜 둔 사진 편집 엔진, SSE 샘플러 태스크·캐시 클라이언트
    try:
        _photo_edit.stop_engine()
    except Exception as e:
        log.warning("photo edit engine stop failed: %s", e)
    try:
        await _admin_events.shutdown()
        await _admin.close_cached_clients()
    except Exception as e:
        log.warning("shutdown cleanup failed: %s", e)


def _log_query(query: str, calls: list[dict], latency_ms: int) -> None:
    """검색 한 건을 query_log 에 남긴다(질문·도구 호출과 인자·호출별 건수·지연). 실패해도 검색엔 영향 없음.

    tool_calls 컬럼 = JSON [{name, args, n}]. 0건 완화가 일어났으면 search_videos 가 두 번(첫 n=0) 남는다.
    result_n = 화면에 나온 결과 수(모든 호출의 건수 합). 평가 질문 세트(scripts/eval_queries.yaml)를
    실제 사용에서 고를 때 쓴다 — 예: 완화가 잦거나 0건으로 끝나는 질문.
    """
    try:
        result_n = sum(c["n"] for c in calls if isinstance(c.get("n"), int))
        conn = connect()
        try:
            conn.execute(
                "INSERT INTO query_log(ts, endpoint, query, tool_calls, latency_ms, result_n) "
                "VALUES(?,?,?,?,?,?)",
                (
                    int(time.time()),
                    "/api/search",
                    query,
                    json.dumps(calls, ensure_ascii=False, default=str),
                    latency_ms,
                    result_n,
                ),
            )
            conn.commit()
        finally:
            conn.close()
    except Exception as e:
        log.warning("query_log 기록 실패: %s", e)


def create_app() -> FastAPI:
    cfg = load_config()
    app = FastAPI(title="flayAI", version="0.1.0", lifespan=_lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg["server"]["cors_origins"],
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "DELETE"],
        allow_headers=["*"],
    )

    # ---- health ----
    @app.get("/healthz")
    def healthz():
        return {"status": "ok"}

    # ---- search (SSE) ----
    @app.post("/api/search")
    async def search(req: SearchRequest):
        await asyncio.to_thread(keep_only, "embed", "ollama")  # 검색이 쓰는 임베딩·LLM 만 남긴다

        async def sse() -> AsyncGenerator[bytes, None]:
            t0 = time.monotonic()
            calls: list[dict] = []  # query_log 용: [{name, args, n}] — 0건 완화면 두 번째 호출이 남는다
            try:
                async for ev in route_search(
                    req.query, history=req.history, limit=req.limit, kind=req.kind
                ):
                    if ev.get("type") == "tool_call":
                        calls.append({"name": ev.get("name"), "args": ev.get("args"), "n": None})
                    elif ev.get("type") == "tool_result" and calls:
                        res = ev.get("result")
                        calls[-1]["n"] = len(res) if isinstance(res, list) else None
                    yield sse_frame(ev)
            except Exception as e:
                log.exception("search error: %s", e)
                yield sse_frame({"type": "error", "message": str(e)})
            finally:
                # DB 잠금을 기다릴 수 있어 스레드로 넘긴다. 연결이 끊겨 취소된 때에도 남도록 기다리지 않는다
                asyncio.get_running_loop().run_in_executor(
                    None, _log_query, req.query, calls, int((time.monotonic() - t0) * 1000)
                )

        return StreamingResponse(sse(), media_type="text/event-stream", headers=SSE_HEADERS)

    # ---- search/videos ----
    @app.post("/api/search/videos")
    def search_videos_route(req: SearchVideosRequest):
        return {
            "items": search_videos(
                query=req.query,
                year=req.year,
                month=req.month,
                actress=req.actress,
                tag=req.tag,
                studio=req.studio,
                kind=cast(Any, req.kind),  # 다른 값도 거절하지 않는다(맞는 것이 없어 0건)
                playable=req.playable,
                min_rank=req.min_rank,
                limit=req.limit,
            )
        }

    # ---- translate ----
    @app.post("/api/translate")
    def translate_route(req: TranslateRequest):
        keep_only("ollama", "nllb")  # 번역 LLM 과 폴백(NLLB)만 남긴다
        conn = connect()
        try:
            with conn:
                out = translate_text(
                    conn, req.text, target=req.target, sentencewise=req.sentencewise
                )
            return {"text": out}
        finally:
            conn.close()

    # ---- video / actress 상세 ----
    @app.get("/api/videos/{opus}")
    def video_detail(opus: str):
        v = get_video(opus)
        if not v:
            raise HTTPException(404, "video not found")
        return v

    @app.get("/api/actresses/{name}")
    def actress_detail(name: str):
        a = get_actress(name)
        if not a:
            raise HTTPException(404, "actress not found")
        return a

    @app.get("/api/similar/{opus}")
    def similar_route(opus: str, exclude_watched: bool = True, limit: int = 10):
        return {"items": similar_to(opus, exclude_watched=exclude_watched, limit=limit)}

    @app.get("/api/admin/stats")
    def admin_stats(request: Request):
        require_local(request, "admin endpoints are localhost-only")
        return stats()

    # ---- 포스터 파일 서빙 ----
    @app.get("/static/posters/{opus}")
    def poster_file(opus: str):
        conn = connect()
        try:
            row = conn.execute("SELECT path FROM posters WHERE opus = ?", (opus,)).fetchone()
        finally:
            conn.close()
        if not row:
            raise HTTPException(404, "poster not found")
        p = Path(row["path"])
        if not p.exists():
            raise HTTPException(404, "poster file missing on disk")
        return FileResponse(str(p))

    # ---- 이미지/얼굴 검색 (M4) ----
    from apps.api.routers.image import router as image_router

    app.include_router(image_router)

    # ---- 포스터 OCR 검색 (M5) ----
    from apps.api.routers.ocr import router as ocr_router

    app.include_router(ocr_router)

    # ---- 관리자 대시보드 ----
    from apps.api.routers.admin import router as admin_router

    app.include_router(admin_router)

    # ---- 관리자 SSE 스트림 (폴링 대체) ----
    from apps.api.routers.admin_events import router as admin_events_router

    app.include_router(admin_events_router)

    # ---- 일기형 대화 ----
    from apps.api.routers.diary import router as diary_router

    app.include_router(diary_router)

    # ---- 대화(talk) ----
    from apps.api.routers.talk import router as talk_router

    app.include_router(talk_router)

    # ---- 영상 안정화 ----
    from apps.api.routers.stabilize import router as stabilize_router

    app.include_router(stabilize_router)

    # ---- 영상 화질 개선(업스케일·슬로모션·보간) ----
    from apps.api.routers.enhance import router as enhance_router

    app.include_router(enhance_router)

    # ---- 연출 클립(구간 트림 → 안정화 → 화질 개선 체인) ----
    from apps.api.routers.showcase import router as showcase_router

    app.include_router(showcase_router)

    # ---- 자막 생성(STT→번역) ----
    from apps.api.routers.subtitle import router as subtitle_router

    app.include_router(subtitle_router)

    # ---- ICO 변환(이미지 → 멀티 해상도 아이콘) ----
    from apps.api.routers.ico import router as ico_router

    app.include_router(ico_router)

    # ---- 사진 편집(누른 사람 뽑아내기) ----
    from apps.api.routers.photo import router as photo_router

    app.include_router(photo_router)

    # ---- 사진 → 영상(카메라만 움직이는 짧은 영상) ----
    from apps.api.routers.motion import router as motion_router

    app.include_router(motion_router)

    # ---- 인물 사진 뽑기(소스 폴더에서 기준 인물의 얼굴이 잘 나온 사진 고르기) ----
    from apps.api.routers.portrait import router as portrait_router

    app.include_router(portrait_router)

    # ---- 크롤링(수집 포스트 조회 + 본 기록) ----
    from apps.api.routers.crawl import router as crawl_router

    app.include_router(crawl_router)

    # ---- 에이전트(Hermes Agent 에 지시) ----
    from apps.api.routers.agent import router as agent_router

    app.include_router(agent_router)

    # ---- 일기 첨부 이미지 서빙 (레거시 base64 추출분) ----
    @app.get("/static/diary-assets/{name}")
    def diary_asset(name: str):
        from packages.settings import repo_path

        # 경로 탈출 방지: 파일명만 허용
        if "/" in name or "\\" in name or ".." in name:
            raise HTTPException(400, "bad name")
        p = repo_path(cfg["data"].get("diary_assets", "data/diary_assets")) / name
        if not p.exists():
            raise HTTPException(404, "asset not found")
        return FileResponse(str(p))

    return app


app = create_app()


def main() -> None:
    cfg = load_config()
    logging.basicConfig(
        level=cfg["logging"]["level"],
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    ssl_keyfile = cfg["server"].get("ssl_keyfile")
    ssl_certfile = cfg["server"].get("ssl_certfile")
    uvicorn.run(
        "apps.api.main:app",
        host=cfg["server"]["host"],
        port=int(cfg["server"]["api_port"]),
        reload=False,
        log_level=cfg["logging"]["level"].lower(),
        ssl_keyfile=ssl_keyfile,
        ssl_certfile=ssl_certfile,
    )


if __name__ == "__main__":
    main()
