"""정보 파일 — 영상·배우·스튜디오·태그·태그 그룹·기록·메모·첨부."""

from __future__ import annotations

import asyncio
import re
import shutil
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Request, Response
from starlette.datastructures import UploadFile
from starlette.responses import FileResponse

from apps.library.http import Json, no_content, read_json
from packages.library import attach, events, flay_source, history, info_service, info_source, models
from packages.library.errors import HttpError
from packages.library.settings import ensure_writable, info_path
from packages.library.text import parse_int

router = APIRouter()

_SIX_HOURS = 6 * 60 * 60 * 1000


async def _body(request: Request, required: str = "") -> dict[str, Any]:
    """객체 본문. 객체가 아니거나 `required` 값이 비어 있으면 400."""
    body = await read_json(request)
    if not isinstance(body, dict):
        raise HttpError(400, "본문은 JSON 객체여야 합니다")
    if required and not body.get(required):
        raise HttpError(400, f"{required} 값이 필요합니다")
    return body


def _checked(body: dict[str, Any]) -> bool:
    return body.get("checked") is True or body.get("checked") == "true"


# 영상


@router.get("/info/videos")
async def list_videos(request: Request) -> Response:
    videos = info_source.videos.all()
    query = request.query_params.get("search")
    return Json(info_service.matching(videos, query) if query else videos)


@router.get("/info/videos/{opus}")
async def get_video(opus: str) -> Response:
    """없으면 404 와 `null`."""
    video = info_source.videos.find(opus)
    return Json(video, 200 if video else 404)


@router.post("/info/videos")
async def create_video(request: Request) -> Response:
    body = await _body(request, "opus")
    video: Any = {**models.create_video(body["opus"]), **body}
    created = info_source.videos.create(video)
    events.send(created)
    return Json(created)


@router.put("/info/videos")
async def put_video(request: Request) -> Response:
    """제목·설명을 저장한다. 없는 품번이면 만든다."""
    body = await _body(request, "opus")
    video = info_source.videos.get_or_new(body["opus"])
    texts = {k: body[k] for k in ("title", "desc") if k in body}
    return Json(info_service.update_video({**video, **texts}))


@router.patch("/info/videos")
async def patch_video(request: Request) -> Response:
    info_service.update_video(await _body(request))
    return no_content()


@router.delete("/info/videos")
async def delete_video(request: Request) -> Response:
    body = await _body(request)
    info_source.videos.delete(body.get("opus"))  # type: ignore[arg-type]
    events.send(body)
    return no_content()


@router.put("/info/videos/{opus}/rank")
async def set_rank(opus: str, request: Request) -> Response:
    """랭크는 -1(별로) ~ 5 의 정수."""
    rank = (await _body(request)).get("rank")
    if isinstance(rank, bool) or not isinstance(rank, int | float) or rank not in range(-1, 6):
        raise HttpError(400, "rank 는 -1 ~ 5 의 정수여야 합니다")
    info_service.update_video({**info_source.videos.get(opus), "rank": int(rank)})
    return no_content()


@router.put("/info/videos/{opus}/like")
async def add_like(opus: str) -> Response:
    """좋아요를 더한다. 6시간 안에 더한 것이 있으면 아무것도 하지 않는다."""
    video = info_source.videos.get(opus)
    now = models.now_ms()
    likes = video.get("likes") or []
    if not any(t + _SIX_HOURS > now for t in likes):
        info_service.update_video({**video, "likes": [*likes, now]})
    return no_content()


@router.put("/info/videos/{opus}/tags/{tag_id}")
async def toggle_tag(opus: str, tag_id: str, request: Request) -> Response:
    tag = info_source.tags.get(parse_int(tag_id))  # type: ignore[arg-type]
    checked = _checked(await _body(request))
    video = info_source.videos.get(opus)
    tags = video["tags"]
    if not checked:
        tags = [t for t in tags if t["id"] != tag["id"]]
    elif all(t["id"] != tag["id"] for t in tags):
        tags = [*tags, tag]
    info_service.update_video({**video, "tags": tags})
    return no_content()


@router.put("/info/videos/{opus}/comment")
async def set_comment(opus: str, request: Request) -> Response:
    comment = (await _body(request)).get("comment")
    if not isinstance(comment, str):
        raise HttpError(400, "comment 는 문자열이어야 합니다")
    info_service.update_video({**info_source.videos.get(opus), "comment": comment.strip()})
    return no_content()


# 배우


@router.get("/info/actresses")
async def list_actresses(request: Request) -> Response:
    """배우 목록. `format=map` 이면 이름 → 배우, `localname` 은 일치, `search` 는 부분 일치."""
    q = request.query_params
    actresses = info_source.actresses.all()
    if q.get("format") == "map":
        return Json({a["name"]: a for a in actresses})
    if localname := q.get("localname"):
        return Json([a for a in actresses if a.get("localName") == localname])
    if query := q.get("search"):
        return Json(info_service.matching(actresses, query))
    return Json(actresses)


@router.get("/info/actresses/name-check")
async def check_names(request: Request) -> Response:
    """보유 작품에 나오는 배우 가운데 이름이 비슷한 쌍. 등록되지 않은 배우가 있으면 404."""
    number = re.match(r"\s*[+-]?(\d+\.?\d*|\.\d+)", request.query_params.get("threshold", ""))
    threshold = float(number.group()) if number else 0
    used = dict.fromkeys(a for f in flay_source.instance.all() for a in f["actressList"])
    names = [info_source.actresses.get(a)["name"] for a in used]
    return Json(await asyncio.to_thread(info_service.similar_names, names, threshold))


@router.get("/info/actresses/{name}")
async def get_actress(name: str) -> Response:
    return Json(info_source.actresses.get(name))


@router.post("/info/actresses")
async def create_actress(request: Request) -> Response:
    body = await _body(request, "name")
    actress: Any = {**models.create_actress(body["name"]), **body}
    created = info_source.actresses.create(actress)
    events.send(created)
    return Json(created)


@router.patch("/info/actresses")
async def patch_actress(request: Request) -> Response:
    events.send(info_service.patch(info_source.actresses, await _body(request), "name"))
    return no_content()


@router.put("/info/actresses")
async def persist_actress(request: Request) -> Response:
    """있으면 보낸 값만 고치고 없으면 만든다."""
    body = await _body(request, "name")
    if info_source.actresses.find(body["name"]):
        actress = info_service.patch(info_source.actresses, body, "name")
    else:
        new: Any = {**models.create_actress(body["name"]), **body}
        actress = info_source.actresses.create(new)
    events.send(actress)
    return no_content()


@router.put("/info/actresses/{name}")
async def rename_actress(name: str, request: Request) -> Response:
    info_service.rename_actress(await _body(request, "name"), name)
    return no_content()


@router.patch("/info/actresses/{name}/favorite")
async def set_favorite(name: str, request: Request) -> Response:
    checked = _checked(await _body(request))
    info_source.actresses.get(name)
    changes = {"name": name, "favorite": checked}
    events.send(info_service.patch(info_source.actresses, changes, "name"))
    return no_content()


@router.delete("/info/actresses")
async def delete_actress(request: Request) -> Response:
    body = await _body(request)
    info_source.actresses.delete(body.get("name"))  # type: ignore[arg-type]
    events.send(body)
    return no_content()


# 스튜디오


@router.get("/info/studios")
async def list_studios(request: Request) -> Response:
    """스튜디오 목록. `opus` 면 품번 접두어가 같은 가장 최근 작품의 스튜디오 하나."""
    q = request.query_params
    if query := q.get("search"):
        return Json(info_service.matching(info_source.studios.all(), query))
    if opus := q.get("opus"):
        prefix = opus.rpartition("-")[0]
        same = [
            f for f in flay_source.instance.all() if prefix and f["opus"].startswith(prefix + "-")
        ]
        if same:
            latest = max(same, key=lambda f: f["lastModified"])
            return Json(info_source.studios.get_or_new(latest["studio"]))
        return Json({"name": "", "homepage": "", "lastModified": -1})
    return Json(info_source.studios.all())


@router.get("/info/studios/{name}")
async def get_studio(name: str) -> Response:
    return Json(info_source.studios.get(name))


@router.post("/info/studios")
async def create_studio(request: Request) -> Response:
    body = await _body(request, "name")
    studio: Any = {**models.create_studio(body["name"]), **body}
    created = info_source.studios.create(studio)
    events.send(created)
    return Json(created)


@router.patch("/info/studios")
async def patch_studio(request: Request) -> Response:
    events.send(info_service.patch(info_source.studios, await _body(request), "name"))
    return no_content()


@router.delete("/info/studios")
async def delete_studio(request: Request) -> Response:
    body = await _body(request)
    info_source.studios.delete(body.get("name"))  # type: ignore[arg-type]
    events.send(body)
    return no_content()


# 태그


@router.get("/info/tags")
async def list_tags(request: Request) -> Response:
    """태그 목록. `include=count` 면 태그별 사용 작품 수를 함께 준다."""
    q = request.query_params
    tags = info_source.tags.all()
    if q.get("include") == "count":
        counts = Counter(
            tag_id
            for f in flay_source.instance.all()
            for tag_id in {t["id"] for t in f["video"]["tags"]}
        )
        keys = ("id", "name", "group", "description")
        return Json([{**{k: t[k] for k in keys if k in t}, "count": counts[t["id"]]} for t in tags])  # type: ignore[literal-required]
    if query := q.get("search"):
        return Json(info_service.matching(tags, query))
    return Json(tags)


@router.get("/info/tags/{tag_id}")
async def get_tag(tag_id: str) -> Response:
    return Json(info_source.tags.get(parse_int(tag_id)))  # type: ignore[arg-type]


@router.post("/info/tags")
async def create_tag(request: Request) -> Response:
    """새 태그. `opus` 쿼리가 있으면 그 영상에 바로 단다."""
    body = await _body(request)
    opus = request.query_params.get("opus")
    # 없는 품번이면 태그를 만들기 전에 404
    video = info_source.videos.get(opus) if opus else None
    created = info_service.create_tag(body)
    events.send(created)
    if video:
        info_service.update_video({**video, "tags": [*video["tags"], created]})
    return Json(created)


@router.patch("/info/tags")
async def patch_tag(request: Request) -> Response:
    events.send(info_service.patch(info_source.tags, await _body(request), "id"))
    return no_content()


@router.put("/info/tags")
async def put_tag(request: Request) -> Response:
    """id 가 0 보다 크면 고치고 아니면 새로 만든다."""
    body = await _body(request)
    if (body.get("id") or 0) > 0:
        events.send(info_service.patch(info_source.tags, body, "id"))
    else:
        events.send(info_service.create_tag(body))
    return no_content()


@router.delete("/info/tags")
async def delete_tag(request: Request) -> Response:
    """모든 영상에서 태그를 뗀 뒤 지운다."""
    # 없는 태그면 아무것도 바꾸기 전에 404
    stored = info_source.tags.get((await _body(request)).get("id"))  # type: ignore[arg-type]
    info_service.remove_tag(stored["id"])
    info_source.tags.delete(stored["id"])
    # `group` 이 없으면 TAG 알림으로 가지 않는다
    events.send({**models.create_tag(stored["id"]), **stored})
    return no_content()


# 태그 그룹


@router.get("/info/tag-groups")
async def list_tag_groups() -> Response:
    return Json(info_source.tag_groups.all())


@router.get("/info/tag-groups/{group_id}")
async def get_tag_group(group_id: str) -> Response:
    return Json(info_source.tag_groups.get(group_id))


@router.post("/info/tag-groups")
async def create_tag_group(request: Request) -> Response:
    body = await _body(request, "id")
    group: Any = {**models.create_tag_group(body["id"]), **body}
    return Json(info_source.tag_groups.create(group))


@router.patch("/info/tag-groups")
async def patch_tag_group(request: Request) -> Response:
    info_service.patch(info_source.tag_groups, await _body(request), "id")
    return no_content()


@router.delete("/info/tag-groups")
async def delete_tag_group(request: Request) -> Response:
    info_source.tag_groups.delete((await _body(request)).get("id"))  # type: ignore[arg-type]
    return no_content()


# 기록


@router.get("/info/histories")
async def list_histories(request: Request) -> Response:
    """재생·수정 기록. `search` 나 `action`(+`days`) 을 주면 최신순."""
    q = request.query_params
    if query := q.get("search"):
        result = history.search(query)
    elif action := q.get("action"):
        result = [h for h in history.all_histories() if h["action"] == action]
        if days := q.get("days"):
            # 기록 날짜가 로컬 시각이므로 기준일도 로컬 날짜로 만든다
            n = parse_int(days)
            since = None if n is None else (date.today() - timedelta(days=n)).isoformat()
            result = [h for h in result if since and h["date"] >= since]
    else:
        return Json(history.all_histories())
    return Json(sorted(result, key=lambda h: h["date"], reverse=True))


# 메모


def _memo(path: Path, html: str) -> Response:
    modified = datetime(1970, 1, 1, tzinfo=UTC) + timedelta(
        milliseconds=(path.stat().st_mtime_ns + 500_000) // 1_000_000
    )
    iso = modified.isoformat(timespec="milliseconds").replace("+00:00", "Z")
    return Json({"html": html, "lastModified": iso})


@router.get("/memos")
async def get_memo() -> Response:
    path = info_path("memo.html")
    if not path.exists():
        return Json({"html": "", "lastModified": ""})
    return _memo(path, path.read_bytes().decode("utf-8", errors="replace"))


@router.post("/memos")
async def save_memo(request: Request) -> Response:
    """메모를 저장한다. 이전 내용은 `memo.html.<epoch ms>` 로 남긴다."""
    html = (await _body(request)).get("html") or ""
    ensure_writable()
    path = info_path("memo.html")
    if path.exists():
        shutil.copyfile(path, f"{path}.{models.now_ms()}")
    path.write_bytes(html.encode("utf-8"))
    return _memo(path, html)


# 첨부 — 없는 대상의 응답 본문은 `{message}` 뿐이다


def _not_found(message: str) -> Response:
    return Json({"message": message}, 404)


@router.get("/attachments/{attach_id}")
async def get_attach(attach_id: str) -> Response:
    meta = attach.load(attach_id)
    return Json(meta) if meta else _not_found(f"Attach not found: {attach_id}")


@router.get("/attachments/{attach_id}/files/{file_id}")
async def get_attach_file(attach_id: str, file_id: str) -> Response:
    meta = attach.load(attach_id)
    if not meta:
        return _not_found(f"Attach not found: {attach_id}")
    file = next((f for f in meta["files"] if f["id"] == file_id), None)
    return Json(file) if file else _not_found(f"AttachFile not found: {file_id}")


@router.get("/attachments/{attach_id}/files/{file_id}/download")
async def download_attach_file(attach_id: str, file_id: str) -> Response:
    meta = attach.load(attach_id)
    if not meta:
        return _not_found(f"Attach not found: {attach_id}")
    file = next((f for f in meta["files"] if f["id"] == file_id), None)
    if not file or not Path(file["filePath"]).is_file():
        return _not_found("AttachFile not found")
    return FileResponse(file["filePath"], filename=file["name"])


@router.post("/attachments")
async def create_attach(request: Request) -> Response:
    body = await _body(request)
    fields = {k: body[k] for k in ("name", "type") if k in body}
    meta = {"id": attach.new_id(), **fields, "files": []}
    attach.save(meta)
    return Json(meta)


@router.put("/attachments")
async def add_attach_files(request: Request) -> Response:
    """multipart 의 `id` 첨부에 `file` 파일들을 더한다."""
    ensure_writable()
    async with request.form() as form:
        attach_id = form.get("id")
        if not isinstance(attach_id, str) or not attach.load(attach_id):
            return _not_found(f"Attach not found: {attach_id}")
        uploads = [f for f in form.getlist("file") if isinstance(f, UploadFile)]
        if not uploads:
            return Json({"message": "파일이 없습니다"}, 400)
        # 하나라도 쓸 수 없는 이름이면 아무것도 복사하지 않는다
        names = [attach.safe_name(f.filename or "") for f in uploads]
        added = [
            await asyncio.to_thread(attach.store, attach_id, name, upload.file)
            for name, upload in zip(names, uploads, strict=True)
        ]
    # 복사를 기다리는 동안 다른 요청이 바꿨을 수 있어 다시 읽는다
    meta = attach.load(attach_id)
    if not meta:
        return _not_found(f"Attach not found: {attach_id}")
    meta["files"].extend(added)
    attach.save(meta)
    return Json(meta)


@router.delete("/attachments")
async def remove_attach_file(request: Request) -> Response:
    ensure_writable()
    body = await _body(request)
    meta = attach.load(body.get("id"))
    if not meta:
        return _not_found(f"Attach not found: {body.get('id')}")
    file_id = body.get("attachFileId")
    file = next((f for f in meta["files"] if f["id"] == file_id), None)
    if not file:
        return _not_found(f"AttachFile not found: {file_id}")
    meta["files"].remove(file)
    Path(file["filePath"]).unlink(missing_ok=True)
    attach.save(meta)
    return Json(meta)
