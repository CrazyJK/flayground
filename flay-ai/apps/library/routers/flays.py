"""작품 조회 — Instance(`/flays`)·Archive(`/archives`)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request, Response

from apps.library.http import Json, read_json
from packages.library import flay_source, info_source, score, search
from packages.library.errors import HttpError
from packages.library.models import Flay
from packages.library.settings import flay_config

router = APIRouter()

_FLAY_PARAMS = {"fields", "expand", "sort", "order", "search", "tag", "match", "count"}


def _with_actress(flay: Flay) -> dict[str, Any]:
    """작품과 출연 배우 정보. 등록되지 않은 배우면 404."""
    score.calc_score(flay)
    return {"flay": flay, "actress": [info_source.actresses.get(a) for a in flay["actressList"]]}


@router.get("/flays")
async def list_flays(request: Request) -> Response:
    """작품 목록. 쿼리에 따라 점수·정렬·검색 결과를 준다(앞의 조건이 우선)."""
    q = request.query_params
    flays = flay_source.instance.all()
    if q.get("fields") == "score":
        return Json({f["opus"]: score.calc_score(f) for f in flays})
    if q.get("expand") == "actress":
        return Json([_with_actress(f) for f in flays])
    if q.get("sort") == "score" and q.get("order") == "asc":
        return Json(score.low_score_list())
    if q.get("sort") == "score" and q.get("order") == "desc":
        return Json(score.order_by_score_desc(flays))
    if q.get("tag") and q.get("match") == "similar":
        return Json(search.find_by_tag_like(flays, search.parse_int(q["tag"]) or 0))
    if q.get("search"):
        return Json(search.find_by_query(flays, q["search"]))
    if field := search.parse_field_query(q, _FLAY_PARAMS):
        result = search.find_by_field(flays, *field)
        return Json(len(result) if q.get("count") == "true" else result)
    return Json(flays)


@router.post("/flays")
async def list_by_opus(request: Request) -> Response:
    """품번 목록에 해당하는 작품(없는 품번은 건너뛴다). 목록이 비면 전체."""
    opus_list = await read_json(request)
    if not opus_list:
        return Json(flay_source.instance.all())
    found = (flay_source.instance.flays.get(opus) for opus in opus_list)
    return Json([f for f in found if f])


@router.post("/flays/search")
async def search_flays(request: Request) -> Response:
    """조건 검색. `groupBy` 로 작품 대신 품번·제목·스튜디오·배우·발매일 목록을 받을 수 있다."""
    result = search.find_by_condition(flay_source.instance.all(), await read_json(request))
    return Json(search.group_values(result, request.query_params.get("groupBy") or "flay"))


@router.post("/flays/exists")
async def exists(request: Request) -> Response:
    """품번별 보유 여부."""
    return Json({opus: opus in flay_source.instance.flays for opus in await read_json(request)})


@router.get("/flays/{opus}/score")
async def get_score(opus: str) -> Response:
    return Json(score.calc_score(flay_source.get_flay(opus)))


@router.get("/archives")
async def list_archives(request: Request) -> Response:
    """보관 작품 목록. `fields=opus` 면 품번만."""
    q = request.query_params
    flays = flay_source.archive.all()
    if q.get("fields") == "opus":
        return Json([f["opus"] for f in flays])
    if q.get("search"):
        return Json(search.find_by_query(flays, q["search"]))
    if field := search.parse_field_query(q, {"fields", "search"}):
        return Json(search.find_by_field(flays, *field))
    return Json(flays)


@router.get("/config")
async def get_config() -> Response:
    """폴더·외부 프로그램 설정."""
    return Json(flay_config())


# `/flays/candidates` 처럼 이름이 정해진 경로보다 나중에 등록해야 하는 라우트
opus_router = APIRouter()


@opus_router.get("/flays/{opus}")
async def get_flay(opus: str, request: Request) -> Response:
    """작품 하나(Instance → Archive 순). 없으면 404 와 `null`."""
    try:
        flay = flay_source.get_flay(opus)
        expand = request.query_params.get("expand") == "actress"
        return Json(_with_actress(flay) if expand else flay)
    except HttpError:
        return Json(None, 404)


@opus_router.get("/archives/{opus}")
async def get_archive(opus: str) -> Response:
    """작품 하나(Instance → Archive 순). 없으면 404 와 `null`."""
    try:
        return Json(flay_source.get_flay(opus))
    except HttpError:
        return Json(None, 404)
