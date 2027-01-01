"""사진 → 영상 라우터 — 사진 한 장으로 짧은 영상 만들기(SSE).

지시 편집(photo.py)과 같은 엔진(ComfyUI)을 쓰므로 GPU 배제·취소 방식도 같다: 무거운 잡이 도는 동안에는
거절하고, 연결이 끊기면 그만둔다. 처리 본체는 packages.photo.motion.

엔드포인트(prefix=/api/photo/motion):
  GET  /options  -> {models: [{name, label, ready}], moves: [{name, label}], seconds: {min, max, value},
                 max_prompt, save_dir}
  POST ""        (multipart: file + move + seconds + model? + seed? + prompt? + prompt_en? + last?) -> SSE
                 {type: stage, label} | {type: progress, value, max} | {type: preview, image}
                 | {type: done, ...결과 항목} | {type: error, message}
  POST /translate  (json: {prompt}) -> {prompt_en} — 한글 지시문을 영문으로
  GET  /results  -> {results: [{file, created, bytes, move?, label?, model?, seconds?, seed?, width?, height?,
                 source_name?, elapsed?, prompt?, prompt_en?, last_name?}]} — 저장한 영상 전부(최근 것부터)
  GET  /results/{name}  -> mp4 파일
  DELETE /results/{name}  -> {deleted} — 영상과 만든 정보 지우기
"""

from __future__ import annotations

import asyncio
import base64
import logging
from collections.abc import AsyncGenerator
from contextlib import aclosing
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from apps.api.deps import require_local
from apps.api.routers._gpu import MODELS, gpu_busy, keep_only
from apps.api.sse import HEARTBEAT_FRAME, SSE_HEADERS, sse_frame
from packages.photo import motion as M
from packages.photo.edit import EditError
from packages.photo.motion_check import to_english

router = APIRouter(prefix="/api/photo/motion", tags=["photo"])
log = logging.getLogger(__name__)


def _localhost_only(request: Request) -> None:
    """로컬 접속이 아니면 403."""
    require_local(request, "photo endpoints are localhost-only")


@router.get("/options")
def motion_options() -> dict[str, Any]:
    """화면이 고를 수 있는 모델(ready = 모델 파일이 모두 있음)과 움직임·길이, 지시문 최대 글자 수, 저장 폴더."""
    cfg = M.motion_config()
    return {
        "models": M.list_models(),
        "moves": [{"name": m["name"], "label": m["label"]} for m in cfg["moves"]],
        "seconds": cfg["seconds"],
        "max_prompt": M.MAX_PROMPT,
        "save_dir": str(M.save_dir()),
    }


class PromptNote(BaseModel):
    """번역할 지시문."""

    prompt: str = Field(min_length=1, max_length=M.MAX_PROMPT)


@router.post("/translate")
def translate_motion_prompt(request: Request, body: PromptNote) -> dict[str, str]:
    """한글 지시문을 영문으로 옮긴다(Ollama). GPU 를 쓰는 다른 잡이 돌고 있으면 409, 번역에 실패하거나 잘리면 502."""
    _localhost_only(request)
    busy = gpu_busy(*MODELS)
    if busy:
        raise HTTPException(409, busy)
    try:
        return {"prompt_en": to_english(body.prompt.strip())}
    except EditError as e:
        raise HTTPException(502, str(e)) from e


async def _motion_events(making: AsyncGenerator[dict[str, Any], None]) -> AsyncGenerator[bytes, None]:
    """만들기(M.make)의 진행 이벤트를 SSE 프레임으로 내보낸다. 연결이 끊기면 만들기도 그만둔다."""
    try:
        # aclosing — 이 제너레이터가 닫힐 때 만드는 쪽 정리(도중이면 ComfyUI 종료)가 바로 돌게 한다
        async with aclosing(making) as events:
            freed = False
            async for ev in events:
                if not freed:  # 첫 이벤트 = 입력 확인이 끝난 뒤
                    freed = True
                    # 영상 모델이 GPU 메모리를 통째로 쓰도록 엔진만 남긴다
                    await asyncio.to_thread(keep_only, "engine")
                if ev["type"] == "ping":
                    yield HEARTBEAT_FRAME
                elif ev["type"] == "preview":
                    jpeg = base64.b64encode(ev["jpeg"]).decode("ascii")
                    yield sse_frame({"type": "preview", "image": "data:image/jpeg;base64," + jpeg})
                else:
                    yield sse_frame(ev)
    except EditError as e:
        yield sse_frame({"type": "error", "message": str(e)})
    except Exception as e:  # noqa: BLE001 — 예상 못 한 실패도 화면에 알린다
        log.exception("photo motion failed: %s", e)
        yield sse_frame({"type": "error", "message": "영상을 만들지 못했습니다(서버 로그 확인)"})


@router.post("")
async def make_motion(
    request: Request,
    file: UploadFile = File(...),
    move: str = Form(...),  # 움직임 이름(photo.motion.moves 의 name)
    seconds: int = Form(...),  # 영상 길이(초)
    model: str | None = Form(None),  # 모델 이름(photo.motion.models 의 name) — 비우면 첫 모델
    seed: int | None = Form(None),  # 잡음 시드 — 비우면 무작위. 같은 시드면 같은 결과
    prompt: str = Form(""),  # 직접 지시(move=free)의 지시문
    prompt_en: str = Form(""),  # 지시문을 옮긴 영문 — prompt 에 한글이 있으면 꼭 있어야 한다
    last: UploadFile | None = File(None),  # 직접 지시에서 끝 장면이 될 사진
) -> StreamingResponse:
    """사진으로 영상을 만들고 진행 상황과 결과를 SSE 로 돌려준다.

    결과는 저장 폴더(photo.motion.save_dir)에 원본이름_움직임_s시드.mp4 로 자동 저장된다(원본 사진은 보관하지 않는다).
    없는 움직임·모델이거나 길이가 범위를 벗어나거나 지시문·끝 사진이 움직임과 맞지 않으면 400, GPU 를 쓰는 다른 잡이
    돌고 있으면 409. 한글 지시문을 번역 없이 보내도 400.
    """
    _localhost_only(request)
    try:
        M.check_request(move, seconds, model, prompt, last is not None, prompt_en)
    except EditError as e:
        raise HTTPException(400, str(e)) from e
    # 여기서는 내리지 않는다 — 입력 확인이 끝난 뒤 _motion_events 가 내린다
    busy = await asyncio.to_thread(gpu_busy, *MODELS)
    if busy:
        raise HTTPException(409, busy)
    data = await file.read()
    await file.close()
    last_data = None
    if last is not None:
        last_data = await last.read()
        await last.close()
    making = M.make(
        data,
        move,
        seconds,
        seed,
        file.filename or "photo",
        model=model,
        prompt=prompt,
        prompt_en=prompt_en,
        last=last_data,
        last_name=(last.filename or "") if last else "",
    )
    return StreamingResponse(
        _motion_events(making),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )


@router.get("/results")
def motion_results() -> dict[str, Any]:
    """저장한 영상 전부(최근 것부터) — 정보 파일이 없는 것은 file·created·bytes 만."""
    return {"results": M.list_results()}


@router.get("/results/{name}")
def motion_result_file(name: str) -> FileResponse:
    """저장한 영상 하나. 없는 파일이면 404."""
    try:
        return FileResponse(M.result_path(name), media_type="video/mp4")
    except EditError as e:
        raise HTTPException(404, str(e)) from e


@router.delete("/results/{name}")
def delete_motion_result(request: Request, name: str) -> dict[str, str]:
    """저장한 영상 하나를 만든 정보와 함께 지운다(되돌릴 수 없다). 없는 파일이면 404, 내보내는 중이면 409."""
    _localhost_only(request)
    try:
        M.delete_result(name)
    except EditError as e:
        raise HTTPException(404, str(e)) from e
    except PermissionError as e:  # Windows 는 브라우저에 내보내느라 열어 둔 파일을 지우지 못한다
        raise HTTPException(409, "영상을 재생하는 중이라 지우지 못했습니다 — 멈춘 뒤 다시 해 보세요") from e
    return {"deleted": name}
