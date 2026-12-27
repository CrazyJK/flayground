"""영상·자막·커버·이미지 전송과 오늘의 선택."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import os
import re
from typing import Any

import anyio
from fastapi import APIRouter, Request, Response
from starlette.datastructures import Headers, UploadFile
from starlette.responses import FileResponse
from starlette.types import Receive, Scope, Send

from apps.library.http import Json, no_content, read_json
from packages.library import action, flay_file, flay_source, image_source, today
from packages.library.errors import HttpError
from packages.library.settings import ensure_writable
from packages.library.text import parse_int

router = APIRouter()

_READ = ["GET", "HEAD"]
_RANGE = re.compile(r"bytes=\s*(\d*)\s*-\s*(\d*)")
_VIDEO_TYPES = {
    "mp4": "video/mp4",
    "mkv": "video/x-matroska",
    "avi": "video/x-msvideo",
    "wmv": "video/x-ms-wmv",
    "mpg": "video/mpeg",
    "mov": "video/quicktime",
    "rmvb": "application/vnd.rn-realmedia-vbr",
    "m2ts": "video/mp2t",
}
_IMAGE_TYPES = {
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "png": "image/png",
    "gif": "image/gif",
    "webp": "image/webp",
}


class _Binary(FileResponse):
    """파일 전송. ETag·Last-Modified 를 붙이지 않고, 상대가 끊으면 읽기를 멈춘다.

    번호로 부르는 이미지는 삭제 뒤 같은 주소가 다른 파일이 되므로 브라우저가 캐시하지 않아야 한다.
    """

    def __init__(self, path: str, media_type: str, ranged: bool) -> None:
        # 압축 대상이 아닌 형식만 보낸다 — application/* 은 압축 미들웨어가 건너뛰게 표시한다
        headers = (
            {"content-encoding": "identity"} if media_type.startswith("application/") else None
        )
        super().__init__(path, media_type=media_type, headers=headers)
        self.ranged = ranged

    def set_stat_headers(self, stat_result: os.stat_result) -> None:
        self.headers.setdefault("content-length", str(stat_result.st_size))

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # 형식이 틀린 Range 는 빼고(전체 전송), 여러 범위면 첫 번째만 넘긴다
        headers = [(k, v) for k, v in scope["headers"] if k not in (b"range", b"if-range")]
        match = _RANGE.match(Headers(scope=scope).get("range", "")) if self.ranged else None
        if match:
            first, last = match.groups()
            if (first or last) and not (first and last and int(last) < int(first)):
                headers.append((b"range", f"bytes={first}-{last}".encode()))

        async with anyio.create_task_group() as tasks:

            async def stop_on_disconnect() -> None:
                while (await receive())["type"] != "http.disconnect":
                    pass
                tasks.cancel_scope.cancel()

            tasks.start_soon(stop_on_disconnect)
            await super().__call__({**scope, "headers": headers}, receive, send)
            tasks.cancel_scope.cancel()


def _message(message: str, status: int = 404) -> Response:
    return Json({"message": message}, status)


def _flay_file_path(opus: str, kind: str, file_index: str) -> str | None:
    """작품의 `kind`(movie·subtitles) 파일 중 `file_index` 번째. 없으면 None, 작품이 없으면 404."""
    paths: list[str] = flay_source.get_flay(opus)["files"][kind]  # type: ignore[literal-required]
    idx = parse_int(file_index)
    return paths[idx] if idx is not None and 0 <= idx < len(paths) else None


@router.api_route("/flays/{opus}/stream/movie/{file_index}", methods=_READ)
async def stream_movie(opus: str, file_index: str) -> Response:
    """영상 스트리밍(Range 지원)."""
    try:
        path = _flay_file_path(opus, "movie", file_index)
    except HttpError as e:
        return _message(e.message)
    if path is None:
        return _message("영상 파일을 찾을 수 없습니다")
    if not os.path.isfile(path):
        return _message(f"파일을 찾을 수 없습니다: {path}")
    return _Binary(
        path, _VIDEO_TYPES.get(flay_file.file_ext(path), "application/octet-stream"), ranged=True
    )


@router.api_route("/flays/{opus}/stream/subtitles/{file_index}", methods=_READ)
async def stream_subtitles(opus: str, file_index: str, request: Request) -> Response:
    """자막 파일 내용(인코딩 변환 없이 그대로). 내용이 같으면 304."""
    try:
        path = _flay_file_path(opus, "subtitles", file_index)
        if path is None:
            return _message("자막 파일을 찾을 수 없습니다")
        async with await anyio.open_file(path, "rb") as file:
            content = await file.read()
    except (HttpError, OSError) as e:
        return _message(str(e))
    digest = base64.b64encode(hashlib.sha1(content, usedforsecurity=False).digest()).decode()[:27]
    etag = f'W/"{len(content):x}-{digest}"'
    cached = etag in request.headers.get("if-none-match", "")
    if cached and "no-cache" not in request.headers.get("cache-control", ""):
        return Response(status_code=304, headers={"ETag": etag})
    return Response(content, media_type=f"text/{flay_file.file_ext(path)}", headers={"ETag": etag})


def _image_response(path: str | None) -> Response:
    """이미지 파일 응답. 파일이 없으면 본문 없는 404."""
    if not path or not os.path.isfile(path):
        return Response(status_code=404)
    return _Binary(
        path, _IMAGE_TYPES.get(flay_file.file_ext(path), "application/octet-stream"), ranged=False
    )


@router.api_route("/static/cover/{opus}", methods=_READ)
async def cover(opus: str) -> Response:
    """작품 커버 이미지."""
    flay = flay_source.instance.flays.get(opus) or flay_source.archive.flays.get(opus)
    covers = flay["files"]["cover"] if flay else []
    return _image_response(covers[0] if covers else None)


def _image_idx(text: str) -> int | None:
    """숫자로만 된 문자열만 번호로 읽는다."""
    return int(text) if text.isascii() and text.isdigit() else None


@router.api_route("/static/image/{idx}", methods=_READ)
async def static_image(idx: str) -> Response:
    """번호로 고른 이미지의 내용."""
    try:
        path = image_source.get(_image_idx(idx))["file"]
    except HttpError:
        path = None
    return _image_response(path)


@router.get("/images")
async def list_images(request: Request) -> Response:
    """이미지 목록. `count=true` 면 개수, `random=true` 면 아무 하나."""
    if request.query_params.get("count") == "true":
        return Json(len(image_source.all_images()))
    if request.query_params.get("random") == "true":
        try:
            return Json(image_source.pick_random())
        except HttpError as e:
            return _message(e.message)
    return Json(image_source.all_images())


@router.post("/images")
async def upload_images(request: Request) -> Response:
    """이미지 올리기(multipart `file` 필드, 여러 개 가능)."""
    ensure_writable()
    async with request.form() as form:
        files = [(k, v) for k, v in form.multi_items() if isinstance(v, UploadFile) and v.filename]
        if any(key != "file" for key, _ in files):
            raise HttpError(500, "Unexpected field")
        if not files:
            return _message("파일이 없습니다", 400)
        saved: list[image_source.Image] = []
        for i, (_, upload) in enumerate(files):
            image = await asyncio.to_thread(
                image_source.save_upload, upload.filename or "", upload.file
            )
            saved.append({**image, "idx": i})
    image_source.mark_changed()
    return Json(saved)


@router.get("/images/{idx}")
async def get_image(idx: str) -> Response:
    """번호로 고른 이미지 정보."""
    try:
        return Json(image_source.get(_image_idx(idx)))
    except HttpError as e:
        return _message(e.message)


@router.delete("/images/{idx}")
async def delete_image(idx: str) -> Response:
    """이미지 삭제(파일 포함)."""
    ensure_writable()
    try:
        image_source.delete(_image_idx(idx))
    except HttpError as e:
        return _message(e.message, e.status)
    return no_content()


@router.post("/images/{idx}/paint")
async def paint_image(idx: str) -> Response:
    """이미지를 그림판으로 연다."""
    ensure_writable()
    try:
        image = image_source.get(_image_idx(idx))
    except HttpError as e:
        return _message(e.message)
    action.paint(image["file"])
    return no_content()


@router.get("/today-picks")
async def list_today_picks() -> Response:
    """오늘의 선택 영상 목록."""
    return Json(await today.refresh())


async def _requested_pick(request: Request) -> str | None:
    """본문의 `filePath` 가 목록에 있는 영상이면 그 경로, 아니면 None."""
    body: Any = await read_json(request)
    file_path = body.get("filePath") if isinstance(body, dict) else None
    return file_path if await today.is_listed(file_path) else None


@router.post("/today-picks/play")
async def play_today_pick(request: Request) -> Response:
    """재생기로 연다."""
    ensure_writable()
    path = await _requested_pick(request)
    if path is None:
        return _message("파일을 찾을 수 없습니다")
    action.play_file(path)
    return no_content()


@router.delete("/today-picks")
async def delete_today_pick(request: Request) -> Response:
    """영상 파일 삭제."""
    ensure_writable()
    path = await _requested_pick(request)
    if path is None:
        return _message("파일을 찾을 수 없습니다")
    try:
        today.delete(path)
    except OSError as e:
        return _message(str(e), 500)
    return no_content()


@router.api_route("/today-picks/stream/{uuid}", methods=_READ)
async def stream_today_pick(uuid: str) -> Response:
    """목록에서 받은 영상 스트리밍(Range 지원)."""
    pick = today.find(uuid)
    if pick is None or not os.path.isfile(pick["filePath"]):
        return _message("파일을 찾을 수 없습니다")
    ext = flay_file.file_ext(pick["filePath"])
    media_type = _VIDEO_TYPES[ext] if ext in ("mp4", "mkv") else "application/octet-stream"
    return _Binary(pick["filePath"], media_type, ranged=True)
