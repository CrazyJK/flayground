"""작품을 바꾸는 요청 — 재생·편집·이름 변경·후보·배치."""

from __future__ import annotations

import re

from fastapi import APIRouter, Request, Response

from apps.library.http import Json, no_content, read_json
from packages.library import action, batch, flay_service, flay_source

router = APIRouter()


@router.get("/flays/candidates")
async def candidates(request: Request) -> Response:
    """후보 파일이 있는 작품. `keyword` 로 스튜디오·품번·제목·배우를 거른다."""
    keyword = request.query_params.get("keyword", "").lower()
    return Json(
        [
            f
            for f in await flay_service.find_candidates()
            if keyword
            in f"{f['studio']} {f['opus']} {f['title']} {' '.join(f['actressList'])}".lower()
        ]
    )


@router.post("/flays/open-folder")
async def open_folder(request: Request) -> Response:
    """탐색기에서 `path` 를 선택해 보여 준다."""
    action.open_folder((await read_json(request))["path"])
    return no_content()


@router.patch("/flays/{opus}/candidates/accept")
async def accept_candidates(opus: str) -> Response:
    """후보 파일을 작품에 넣는다."""
    await flay_service.accept_candidates(opus)
    return no_content()


@router.post("/flays/{opus}/play")
async def play(opus: str, request: Request) -> Response:
    """영상 재생. `seekTime`(초)이 없거나 숫자가 아니면 0, 음수면 위치를 지정하지 않는다."""
    m = re.match(r"\s*[+-]?\d+(\.\d+)?", request.query_params.get("seekTime", ""))
    flay_service.play(opus, float(m[0]) if m else 0)
    return no_content()


@router.post("/flays/{opus}/edit")
async def edit(opus: str) -> Response:
    """자막을 편집기로 연다."""
    action.edit(flay_source.instance.get(opus))
    return no_content()


@router.put("/flays/{opus}")
async def rename(opus: str, request: Request) -> Response:
    """스튜디오·제목·배우·발매일 변경(파일 이름도 바뀐다)."""
    flay_service.rename(opus, await read_json(request))
    return no_content()


@router.post("/archives/{opus}/to-instance")
async def to_instance(opus: str) -> Response:
    """보관 작품을 Instance 로 되돌린다."""
    await flay_service.to_instance(opus)
    return no_content()


@router.get("/batches/options/{option}")
async def get_option(option: str) -> Response:
    return Json(batch.get_option(option))


@router.put("/batches/options/{option}")
async def toggle_option(option: str) -> Response:
    """옵션을 뒤집고 새 값을 준다."""
    return Json(batch.toggle_option(option))


@router.post("/batches/operations/{operation}")
async def start_batch(operation: str) -> Response:
    """배치를 시작한다. 진행 상황은 SSE 로 간다."""
    batch.start(operation)
    return no_content()


@router.get("/batches/operations/{operation}/status")
async def check_batch(operation: str) -> Response:
    """배치가 지울 작품."""
    return Json(batch.check(operation))


@router.post("/batches/reload")
async def reload() -> Response:
    """작품 목록을 다시 읽는다."""
    batch.start("reload")
    return no_content()
