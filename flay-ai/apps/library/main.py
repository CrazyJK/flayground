"""일상용 서버 — 작품 조회·재생·정리와 화면 서빙.

GPU 를 쓰는 기능은 `apps/api` 에 있다. 여기서는 torch 를 (간접으로도) import 하지 않는다 —
기동이 빠르고 메모리를 적게 쓰며, 저장하면 바로 다시 뜨는 개발 방식(`--reload`)을 쓰기 위해서다.
"""

from __future__ import annotations

import asyncio
import logging
import sys
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import Response
from watchfiles import run_process

from apps.library.http import API_PREFIX, Json, ReadOnlyGuard, install_error_handlers
from apps.library.routers import actions, crawling, flays, info, media
from apps.library.routers import events as events_router
from packages.library import events, flay_source, history, image_source, info_source, web_push
from packages.library.settings import is_writable, library_config
from packages.settings import load_config, repo_path

log = logging.getLogger(__name__)

# 정해진 이름의 경로가 `{opus}` 같은 경로보다 먼저 오도록 `flays.opus_router` 는 마지막에 둔다
_ROUTERS = [
    events_router.router,
    flays.router,
    actions.router,
    info.router,
    media.router,
    crawling.router,
    flays.opus_router,
]

_ALLOWED_ORIGIN = r"https?://(([\w-]+\.)*kamoru\.jk|localhost|127\.0\.0\.1)(:\d+)?"


async def _load_flays() -> None:
    """작품 목록을 적재한다. 오래 걸려 기동을 막지 않도록 뒤에서 돈다."""
    for name, load in (
        ("Instance", flay_source.reload_instance),
        ("Archive", flay_source.reload_archive),
    ):
        try:
            await load()
        except Exception:
            log.exception("[FlaySource] %s 적재 실패", name)


@asynccontextmanager
async def _lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    events.bind_loop()
    info_source.load_all()
    history.load()
    web_push.init()
    tasks = [asyncio.create_task(_load_flays()), asyncio.create_task(image_source.start())]
    log.info("[Library] %s", "쓰기 가능" if is_writable() else "읽기 전용")
    yield
    for task in tasks:
        task.cancel()


def create_app() -> FastAPI:
    app = FastAPI(title="flay library", version="0.1.0", lifespan=_lifespan, redirect_slashes=False)
    app.add_middleware(ReadOnlyGuard)
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=_ALLOWED_ORIGIN,
        allow_methods=["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE"],
        allow_headers=["*"],
    )
    app.add_middleware(GZipMiddleware, compresslevel=5)
    install_error_handlers(app)

    @app.get(f"{API_PREFIX}/health")
    async def health() -> Response:
        return Json(
            {"status": "UP", "timestamp": datetime.now(UTC).isoformat(), "writable": is_writable()}
        )

    for router in _ROUTERS:
        app.include_router(router, prefix=API_PREFIX)
    return app


app = create_app()


def serve() -> None:
    """설정의 host·port 로 HTTPS 서버를 띄운다."""
    server = load_config()["server"]
    uvicorn.run(
        app,
        host=library_config()["host"],
        port=library_config()["port"],
        ssl_keyfile=str(repo_path(server["ssl_keyfile"])),
        ssl_certfile=str(repo_path(server["ssl_certfile"])),
        access_log=False,
        timeout_graceful_shutdown=1,  # 열려 있는 SSE 연결을 기다리지 않는다
    )


def main() -> None:
    """`python -m apps.library.main [--reload]` — `--reload` 면 소스를 저장할 때마다 다시 띄운다."""
    if "--reload" not in sys.argv:
        serve()
        return
    # uvicorn 의 reload 는 콘솔 신호로 이전 프로세스를 끝내므로 콘솔 없이 띄우면 멈춘다
    folders = [repo_path("apps/library"), repo_path("packages/library")]
    files = [repo_path("config.yaml")]
    run_process(*folders, *files, target=serve, sigint_timeout=2)


if __name__ == "__main__":
    # 재기동용 자식 프로세스가 `__main__` 이 아닌 모듈 이름으로 `serve` 를 찾게 한다
    from apps.library.main import main as _main

    _main()
