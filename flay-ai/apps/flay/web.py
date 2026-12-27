"""화면 서빙 — `apps/web` 을 빌드한 정적 파일(`out/`)과 다른 주소에서 넘어오는 요청."""

from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, Request
from starlette.responses import RedirectResponse, Response
from starlette.staticfiles import StaticFiles
from starlette.types import Scope

from packages.settings import repo_path

WEB_DIR = repo_path("apps/web/out")

# 다른 주소로 저장돼 있을 수 있는 화면 — 북마크·외부 링크를 지금 화면으로 넘긴다
_MOVED = {
    **{f"/{p}": "/ai/studio/video" for p in ("stabilize", "enhance", "showcase")},
    "/ico": "/ai/studio/ico",
    "/dist/index.html": "/",
    "/dist/page.dashboard.html": "/",
    "/dist/page.crawling.html": "/crawl",
    "/dist/page.flay-ai.html": "/ai",
    "/dist/page.flay-basket.html": "/basket",
    "/dist/page.flay-play-record.html": "/play-record",
}
# `/ai` 를 앞에 붙여 넘기는 화면
_AI_PAGES = (
    "admin", "agent", "diary", "face", "image", "labels", "studio", "subtitle", "talk",
)  # fmt: skip


class WebFiles(StaticFiles):
    """확장자 없는 화면 주소를 같은 이름의 `.html` 로 찾는 정적 파일."""

    def lookup_path(self, path: str) -> tuple[str, os.stat_result | None]:
        # 화면 이름과 같은 폴더(아래 화면들이 든)가 함께 있으므로 `.html` 을 먼저 찾는다
        if path != "." and not Path(path).suffix:
            page, stat = super().lookup_path(f"{path}.html")
            if stat:
                return page, stat
        return super().lookup_path(path)

    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        # 이름에 내용 해시가 든 파일만 오래 두고, 나머지는 매번 바뀌었는지 묻게 한다
        hashed = path.replace("\\", "/").startswith("_next/static/")
        response.headers["Cache-Control"] = (
            "public, max-age=31536000, immutable" if hashed else "no-cache"
        )
        return response


def install_web(app: FastAPI, folder: Path = WEB_DIR) -> None:
    """화면을 붙인다. API 경로보다 뒤에 붙여야 한다. 빌드한 파일이 없으면 붙이지 않는다."""
    if not folder.is_dir():
        return

    def moved(request: Request, target: str) -> RedirectResponse:
        query = f"?{request.url.query}" if request.url.query else ""
        return RedirectResponse(target + query, 308)

    for source, target in _MOVED.items():
        # 기본값으로 묶어 두지 않으면 모든 경로가 마지막 값을 본다
        async def _to_page(request: Request, target: str = target) -> Response:
            return moved(request, target)

        app.add_route(source, _to_page)

    async def _to_ai(request: Request) -> Response:
        return moved(request, f"/ai{request.url.path}")

    for name in _AI_PAGES:
        app.add_route(f"/{name}", _to_ai)
        app.add_route(f"/{name}/{{rest:path}}", _to_ai)

    @app.get("/dist/{kind}.{name}.html", include_in_schema=False)
    async def _flay_page(request: Request, kind: str, name: str) -> Response:
        return moved(request, f"/{'popup/' if kind == 'popup' else ''}{name}")

    app.mount("/", WebFiles(directory=folder, html=True))
