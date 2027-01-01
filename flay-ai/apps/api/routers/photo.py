"""사진 편집 라우터 — 사진에서 누른 대상(사람·물건)만 뽑아내기(동기) + 지시문으로 편집하기(SSE).

클릭이나 브러시 칠 한 번이 요청 하나다. 화면은 사진과 지금까지 누른 위치·칠 전부를 매번 보내고,
서버는 상태를 두지 않는다(모델만 프로세스에 남긴다). 처리 본체는 packages.photo.cutout.
GPU 를 쓰므로 무거운 잡(안정화·화질 개선·인덱싱)이 도는 동안에는 거절한다.

지시 편집은 사진과 지시문을 받아 편집 모델로 새 사진을 만든다. 수십 초~수 분이 걸려 진행을 SSE 로
알리고, 연결이 끊기면 그만둔다. 처리 본체는 packages.photo.edit(ComfyUI 를 띄워 돌린다).

엔드포인트(prefix=/api/photo):
  POST /cutout   (multipart: file + points + margin + strokes + enhance + sharpen + face + bright + corners + part + crop)
                 -> {image, box, width, height, size, scale, faces, corners, elapsed_ms}
  GET  /edit/models  -> {models: [{name, label, note, ready, multi, params, lora, loras}], save_dir, lora_dir,
                 lora_files: [{name, tag, note, models, strength, prompt}], lora_strength}
  PUT  /edit/loras/{model}  (json: {loras: [{name, strength}]}) -> {loras} — 그 모델에 붙일 LoRA 목록 바꾸기
  POST /edit     (multipart: file + file2? + prompt + keep? + model + seed? + steps? + cfg? + guidance? + megapixels?
                 + loras?(JSON [{name, strength}] — 주면 붙여 둔 목록 대신 이번 요청에만 쓴다)
                 + merge?(사진 합성 화면 상태 JSON 객체) + merge_bg? + merge_target? + merge_cut?(그 원본 사진들)) -> SSE
                 {type: stage, label} | {type: progress, value, max} | {type: preview, image}
                 | {type: done, image, file, width, height, seed, seconds, stages}
                 | {type: error, message}
  GET  /edit/results  -> {results: [{file, created, favorite, model?, label?, change?, keep?, seed?, options?, lora?,
                 loras?, source?, source_name?, source2?, source2_name?, merge?, width?, height?, seconds?}]}
                 — 저장한 결과 전부(최근 것부터). ?limit=N 을 주면 N 개만 주고 more(더 오래된 것이 남았는지)를
                 덧붙인다 — &after=파일이름 은 그 결과 다음부터, &origin=edit|merge 는 그 화면에서 만든 것만
  GET  /edit/used  -> {changes: [지시문, ...]} — 지시 편집 결과들의 바꿀 것(최근 것부터, 겹치지 않게)
  GET  /edit/similar  -> {groups: [[file, ...], ...]} — 거의 같은 그림끼리 묶은 결과(두 장 이상인 묶음만)
  GET  /edit/results/{name}  -> 결과 PNG 파일
  GET  /edit/sources/{name}  -> 결과를 만들 때 쓴 원본 사진 파일
  PUT  /edit/results/{name}/favorite  (json: {on}) -> {favorite} — favorite 폴더로 옮기기·되돌리기
  DELETE /edit/results/{name}  -> {deleted} — 자동 저장한 결과 파일 지우기(만든 정보·안 쓰는 원본도)
  GET  /edit/engine  -> {on} — 편집 엔진이 켜져 있는지(편집이 끝나도 켜 둔다)
  DELETE /edit/engine  -> {on: false} — 편집 엔진 끄기(GPU 메모리 돌려주기)
  GET  /edit/prompts  -> {prompts: [{title, change, keep}]} — 제목을 붙여 저장한 지시문
  PUT  /edit/prompts  (json: {prompts}) -> {prompts} — 저장한 지시문 목록을 통째로 바꾸기
  POST /edit/translate  (json: {change, keep}) -> {change, keep} — 한글 메모를 영문 지시문으로
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import time
from collections.abc import AsyncGenerator
from contextlib import aclosing
from typing import Any, Literal

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from apps.api.deps import require_local
from apps.api.routers._gpu import MODELS, gpu_busy, keep_only
from apps.api.sse import HEARTBEAT_FRAME, SSE_HEADERS, sse_frame
from packages.photo import redraw
from packages.photo.cutout import CutoutError, cutout
from packages.photo.edit import (
    LORA_STRENGTH,
    MAX_LORAS,
    MAX_PROMPT,
    EditError,
    delete_result,
    edit,
    engine_on,
    list_models,
    list_results,
    load_prompts,
    lora_catalog,
    lora_dir,
    result_path,
    save_dir,
    save_loras,
    save_prompts,
    set_favorite,
    similar_groups,
    source_path,
    stop_engine,
    used_changes,
)
from packages.photo.edit import (
    running as edit_running,
)
from packages.photo.edit_translate import to_instruction

router = APIRouter(prefix="/api/photo", tags=["photo"])
log = logging.getLogger(__name__)

MAX_MERGE = 2_000_000  # 사진 합성 화면 상태(merge)의 글자 수 상한

# 가장 최근 요청의 번호 — 화면은 늘 마지막 요청의 결과만 쓰므로, 새 요청이 오면 앞선 요청이 하던
# 화질 개선(수 초)은 그만둔다. 한 사람이 쓰는 도구라 요청을 구분하지 않고 번호 하나로 본다.
_latest = 0


def _localhost_only(request: Request) -> None:
    """로컬 접속이 아니면 403."""
    require_local(request, "photo endpoints are localhost-only")


@router.post("/cutout")
async def cutout_photo(
    request: Request,
    file: UploadFile = File(...),
    points: str = Form(...),  # JSON [[x, y], ...] — 누른 위치들(0~1). 각각 고른 대상을 합친다
    margin: float = Form(0.0),  # 경계 여유(대상 크기 대비 %) — 양수 = 넓힘, 음수 = 깎음
    # 브러시 칠 JSON [{"add": bool, "r": 반지름(긴 변 대비 비율), "pts": [[x, y], ...]}, ...]
    # — 클릭으로 고른 영역 위에 순서대로 더하거나(add) 뺀다
    strokes: str = Form("[]"),
    # 화질 개선 — 0(끔)·1·2·4. Real-ESRGAN 으로 4배 키운 뒤 이 배율로 줄인다(1 = 크기 그대로)
    enhance: int = Form(0),
    # 화질 개선 방식 — esrgan = 위의 방식, redraw = 편집 엔진의 복원 모델이 그 배율로 다시 그린다.
    # enhance 가 0 이면 결과에는 영향이 없다
    sharpen: str = Form("esrgan"),
    # 얼굴 복원 — 뽑아낸 대상의 얼굴을 다시 그릴 모델의 이름(photo.face_restore_models), 빈 값 = 끔
    face: str = Form(""),
    # 밝게 — 어두운 곳을 끌어올린다. 0 = 끔, 1 = 조금, 2 = 많이
    bright: int = Form(0),
    # 흰 모서리 채우기 — 사진 네 모서리의 흰 부분을 맞닿은 사진을 이어 그려 채운다
    corners: bool = Form(False),
    # 선택 범위 — "" = 고른 대상 전체, upper = 상반신, face = 얼굴(머리카락 포함). 얼굴을 기준으로
    # 그 아래를 잘라 낸다(누른 점이 있을 때만, 경계 여유·칠보다 먼저)
    part: str = Form(""),
    # 결과로 남길 범위 JSON [왼쪽, 위, 오른쪽, 아래](원본 픽셀), 빈 값 = 자르지 않음. 화질 개선은 이 안쪽만 한다
    crop: str = Form(""),
) -> dict[str, Any]:
    """사진에서 클릭한 대상들을 뽑아 배경이 투명한 PNG 로 돌려준다.

    part 가 upper·face 면 고른 사람을 얼굴 위치로 정한 가로선 아래에서 잘라 내고, oval 이면 눈·코·입을 두르는
    타원 안(이마·턱·목·머리카락 제외)만 남긴다 — 얼굴을 못 찾으면 400.

    Returns:
        image: PNG data URL(대상 경계로 잘린 RGBA), box: 원본에서의 위치 [x, y, w, h] 픽셀,
        width·height: 원본 크기, size: 대상 크기(고른 영역 넓이의 제곱근, 픽셀 — margin 의 기준),
        scale: image 의 배율(image 의 크기는 box 의 w·h 에 이 값을 곱한 것 — enhance 가 0 이면 1),
        faces: 복원한 얼굴 수(face 가 비었으면 null),
        corners: 채운 흰 모서리 수(corners 를 켜지 않았으면 null),
        whole: part 로 자르기 전의 대상 전체 {image, box}(image·box 와 같은 꼴) — part 가 비었으면 null,
        elapsed_ms: 처리 시간.
    """
    _localhost_only(request)
    global _latest
    _latest += 1  # 아래에서 기다리는 사이 순서가 뒤바뀌지 않게 들어온 차례로 매긴다
    mine = _latest
    # 오려 내기(SAM2·YOLO)·얼굴 복원·얼굴 인식(범위 지정과 복원의 얼굴 찾기)만 남긴다. 다시 그리기 방식이면
    # 편집 엔진도 남긴다 — enhance 가 0 이어도 남겨, 화면이 먼저 뽑기만 할 때 엔진이 꺼지지 않게 한다
    keep = ["cutout", "restore", "faces"] + (["engine"] if sharpen == "redraw" else [])
    while True:
        # 앞선 요청의 다시 그리기는 같은 화면의 일이라, 다른 GPU 잡처럼 거절하지 않고 끝나기를 기다린다
        await asyncio.to_thread(redraw.wait)
        busy = await asyncio.to_thread(gpu_busy, *keep)
        if not (busy and redraw.running()):
            break
    if busy:
        raise HTTPException(409, busy)
    try:
        pts = [(float(x), float(y)) for x, y in json.loads(points)]
    except (ValueError, TypeError) as e:
        raise HTTPException(400, "points 는 [[x, y], ...] 형식의 JSON 이어야 합니다") from e
    try:
        brush = [
            (bool(s["add"]), float(s["r"]), [(float(x), float(y)) for x, y in s["pts"]])
            for s in json.loads(strokes)
        ]
    except (ValueError, TypeError, KeyError) as e:
        raise HTTPException(400, "strokes 는 [{add, r, pts}, ...] 형식의 JSON 이어야 합니다") from e
    try:
        left, top, right, bottom = json.loads(crop) if crop else (0, 0, 0, 0)
        area = (int(left), int(top), int(right), int(bottom)) if crop else None
    except (ValueError, TypeError) as e:
        raise HTTPException(400, "crop 은 [왼쪽, 위, 오른쪽, 아래] 형식의 JSON 이어야 합니다") from e
    data = await file.read()
    await file.close()

    t0 = time.perf_counter()
    try:
        res = await asyncio.to_thread(
            cutout,
            data,
            pts,
            margin,
            brush,
            enhance,
            face,
            lambda: mine != _latest,
            bright,
            corners,
            part,
            sharpen,
            area,
        )
    except CutoutError as e:
        raise HTTPException(400, str(e)) from e
    except Exception as e:  # noqa: BLE001 — 모델 로드·추론 실패
        log.exception("photo cutout failed: %s", e)
        raise HTTPException(
            500, "처리하지 못했습니다. GPU 를 쓰는 다른 작업을 줄이고 다시 해 보세요."
        ) from e

    entire = res["whole"]
    return {
        "image": "data:image/png;base64," + base64.b64encode(res["png"]).decode("ascii"),
        "box": list(res["box"]),
        "whole": entire
        and {
            "image": "data:image/png;base64," + base64.b64encode(entire["png"]).decode("ascii"),
            "box": list(entire["box"]),
        },
        "width": res["width"],
        "height": res["height"],
        "size": res["size"],
        "scale": max(enhance, 1),
        "faces": res["faces"] if face else None,
        "corners": res["corners"] if corners else None,
        "elapsed_ms": int((time.perf_counter() - t0) * 1000),
    }


@router.get("/edit/models")
def edit_models() -> dict[str, Any]:
    """지시 편집에 고를 수 있는 모델 목록(ready = 모델 파일이 모두 있음)과 결과를 자동 저장하는 폴더.

    lora_dir 는 LoRA 파일을 넣는 폴더(ComfyUI models/loras), lora_files 는 거기 있어 붙일 수 있는 파일
    [{name, tag(기능을 한 단어로), note(용도), models(쓸 수 있는 모델 이름, null = 가리지 않음),
    strength(붙일 때의 세기)}],
    lora_strength 는 세기의 [최소, 최대, 간격].
    """
    return {
        "models": list_models(),
        "save_dir": str(save_dir()),
        "lora_dir": str(lora_dir()),
        "lora_files": lora_catalog(),
        "lora_strength": list(LORA_STRENGTH),
    }


class Lora(BaseModel):
    """모델에 붙일 LoRA 하나 — 파일 이름(models/loras 기준)과 세기."""

    name: str = Field(min_length=1, max_length=300)
    strength: float = 1.0


class Loras(BaseModel):
    """모델 하나에 붙일 LoRA 목록 전체(적용 순서대로)."""

    loras: list[Lora] = Field(max_length=MAX_LORAS)


@router.put("/edit/loras/{model}")
def put_edit_loras(request: Request, model: str, body: Loras) -> dict[str, Any]:
    """그 모델에 붙일 LoRA 목록을 통째로 바꾼다(빈 목록 = 모두 떼기). 다음 편집부터 적용된다.

    없는 모델·없는 파일·범위 밖 세기면 400.
    """
    _localhost_only(request)
    try:
        return {"loras": save_loras(model, [item.model_dump() for item in body.loras])}
    except EditError as e:
        raise HTTPException(400, str(e)) from e


@router.get("/edit/results")
def edit_results(
    limit: int | None = Query(None, ge=1, le=200),
    after: str = "",
    origin: Literal["edit", "merge"] | None = None,
) -> dict[str, Any]:
    """저장 폴더의 편집 결과(최근 것부터) — 결과마다 파일 이름·만든 때·favorite 여부와, 있으면 만든 정보.

    limit 을 주지 않으면 전부(갤러리), 주면 그만큼만 준다(지시 편집의 만든 결과 목록 — 스크롤하는 대로 이어 받는다).

    Args:
        limit: 한 번에 받을 수(1~200).
        after: 이 파일 이름의 결과 다음(더 오래된 것)부터. 없는 이름이면 빈 목록.
        origin: edit 면 지시 편집으로 만든 결과만, merge 면 사진 합성으로 만든 결과만.

    Returns:
        {results, more} — more 는 이 뒤에 더 오래된 결과가 남았는지(limit 을 주지 않으면 늘 false).
    """
    if limit is None:
        return {"results": list_results(after=after, origin=origin or ""), "more": False}
    rows = list_results(limit + 1, after, origin or "")
    return {"results": rows[:limit], "more": len(rows) > limit}


@router.get("/edit/used")
def edit_used() -> dict[str, list[str]]:
    """지시 편집으로 만든 결과들의 지시문(바꿀 것) — 최근 것부터 겹치지 않게. 지시문 칸의 고르는 목록에 쓴다."""
    return {"changes": used_changes()}


@router.get("/edit/similar")
def edit_similar() -> dict[str, list[list[str]]]:
    """거의 같은 그림끼리 묶은 편집 결과 파일 이름 목록 — 지각 해시(dHash)로 비교한다. 두 장 이상인 묶음만."""
    return {"groups": similar_groups()}


@router.get("/edit/results/{name}")
def edit_result_file(name: str) -> FileResponse:
    """저장한 편집 결과 PNG 하나. 없는 파일이면 404."""
    try:
        return FileResponse(result_path(name))
    except EditError as e:
        raise HTTPException(404, str(e)) from e


@router.get("/edit/sources/{name}")
def edit_source_file(name: str) -> FileResponse:
    """결과를 만들 때 쓴 원본 사진 하나(결과 정보의 source). 없는 파일이면 404.

    이름이 내용의 해시라 같은 주소의 내용은 바뀌지 않으므로 브라우저가 오래 갖고 있게 한다.
    """
    try:
        return FileResponse(
            source_path(name), headers={"Cache-Control": "private, max-age=31536000, immutable"}
        )
    except EditError as e:
        raise HTTPException(404, str(e)) from e


class FavoriteMark(BaseModel):
    """결과를 favorite 폴더에 둘지 — true 면 옮기고 false 면 저장 폴더로 되돌린다."""

    on: bool


@router.put("/edit/results/{name}/favorite")
def mark_edit_result(request: Request, name: str, body: FavoriteMark) -> dict[str, bool]:
    """저장한 편집 결과를 만든 정보와 함께 favorite 폴더로 옮기거나 되돌린다. 없는 파일이면 404."""
    _localhost_only(request)
    try:
        set_favorite(name, body.on)
    except EditError as e:
        raise HTTPException(404, str(e)) from e
    return {"favorite": body.on}


@router.delete("/edit/results/{name}")
def delete_edit_result(request: Request, name: str) -> dict[str, str]:
    """자동 저장한 편집 결과 파일 하나를 지운다(되돌릴 수 없다). 없는 파일이면 404.

    만든 정보도 함께 지우고, 그 원본을 쓰는 다른 결과가 없으면 원본도 지운다.
    """
    _localhost_only(request)
    try:
        delete_result(name)
    except EditError as e:
        raise HTTPException(404, str(e)) from e
    return {"deleted": name}


@router.get("/edit/engine")
def edit_engine() -> dict[str, bool]:
    """편집 엔진(ComfyUI)이 켜져 있는지 — 켜져 있는 동안 GPU 메모리를 쥐고 있다."""
    return {"on": engine_on()}


@router.delete("/edit/engine")
def stop_edit_engine(request: Request) -> dict[str, bool]:
    """편집 엔진을 꺼서 GPU 메모리를 돌려준다. 편집이 도는 중이면 409."""
    _localhost_only(request)
    try:
        stop_engine()
    except EditError as e:
        raise HTTPException(409, str(e)) from e
    return {"on": False}


class SavedPrompt(BaseModel):
    """제목을 붙여 저장한 지시문 하나 — 바꿀 것과 지킬 것 중 한쪽은 비어 있어도 된다."""

    title: str = Field(min_length=1, max_length=100)
    change: str = Field(default="", max_length=MAX_PROMPT)
    keep: str = Field(default="", max_length=MAX_PROMPT)


class SavedPrompts(BaseModel):
    """저장한 지시문 목록 전체."""

    prompts: list[SavedPrompt] = Field(max_length=200)


@router.get("/edit/prompts")
def edit_prompts() -> dict[str, Any]:
    """제목을 붙여 저장한 지시문 목록."""
    return {"prompts": load_prompts()}


@router.put("/edit/prompts")
def put_edit_prompts(request: Request, body: SavedPrompts) -> dict[str, Any]:
    """저장한 지시문 목록을 통째로 바꾼다 — 화면이 더하고 고치고 뺀 결과 전체를 보낸다."""
    _localhost_only(request)
    save_prompts([p.model_dump() for p in body.prompts])
    return {"prompts": load_prompts()}


class PromptNotes(BaseModel):
    """영문 지시문으로 옮길 한글 메모 — 바꿀 것과 지킬 것. 빈 쪽은 옮기지 않는다."""

    change: str = Field(default="", max_length=MAX_PROMPT)
    keep: str = Field(default="", max_length=MAX_PROMPT)


@router.post("/edit/translate")
def translate_edit_prompt(request: Request, body: PromptNotes) -> dict[str, str]:
    """한글 메모를 편집 모델이 잘 따르는 영문 지시문으로 옮긴다(Ollama 번역 모델).

    편집이 도는 중이면 409(편집이 GPU 를 비우려고 Ollama 모델을 내린다), 모델을 부르지 못하면 502.
    """
    _localhost_only(request)
    if edit_running():
        raise HTTPException(409, "편집이 도는 중에는 번역할 수 없습니다")
    try:
        return {
            kind: to_instruction(text, kind) if text.strip() else ""
            for kind, text in (("change", body.change), ("keep", body.keep))
        }
    except EditError as e:
        raise HTTPException(502, str(e)) from e


async def _edit_events(
    data: bytes,
    prompt: str,
    model: str,
    seed: int | None,
    options: dict[str, float],
    source_name: str,
    keep: str,
    data2: bytes | None,
    source2_name: str,
    loras: list[dict[str, Any]] | None,
    merge: dict[str, Any] | None,
    merge_files: dict[str, tuple[bytes, str]],
) -> AsyncGenerator[bytes, None]:
    """편집을 돌리며 진행 이벤트를 SSE 프레임으로 내보낸다. 연결이 끊기면 편집도 그만둔다.

    loras 는 이번 요청에만 쓸 LoRA 목록(None 이면 그 모델에 붙여 둔 목록) — edit() 에 그대로 넘긴다.
    merge·merge_files 는 사진 합성 화면의 상태와 원본 사진 {bg|target|cut: (내용, 파일 이름)} — 그대로 넘긴다.
    """
    try:
        # aclosing — 이 제너레이터가 닫힐 때 편집 쪽 정리(도중이면 ComfyUI 종료)가 바로 돌게 한다
        async with aclosing(
            edit(
                data,
                prompt,
                model,
                seed,
                options,
                source_name,
                keep,
                data2,
                source2_name,
                loras,
                merge,
                merge_files,
            )
        ) as events:
            freed = False
            async for ev in events:
                if (
                    not freed
                ):  # 첫 이벤트 = 입력 확인이 끝난 뒤(ComfyUI 를 띄우기 직전이거나 첫 단계)
                    freed = True
                    # 편집 모델이 GPU 메모리를 통째로 쓰도록 엔진만 남긴다 — 사진 합성(merge)은 다음 오려 내기에서
                    # 얼굴 인식을 곧 다시 쓰므로(다시 올리는 데 10~30초) 그것만 더 남긴다
                    await asyncio.to_thread(keep_only, "engine", *(("faces",) if merge else ()))
                if ev["type"] == "ping":
                    yield HEARTBEAT_FRAME
                elif ev["type"] == "done":
                    png = ev.pop("png")
                    ev["image"] = "data:image/png;base64," + base64.b64encode(png).decode("ascii")
                    yield sse_frame(ev)
                elif ev["type"] == "preview":
                    jpeg = base64.b64encode(ev["jpeg"]).decode("ascii")
                    yield sse_frame({"type": "preview", "image": "data:image/jpeg;base64," + jpeg})
                else:
                    yield sse_frame(ev)
    except EditError as e:
        yield sse_frame({"type": "error", "message": str(e)})
    except Exception as e:  # noqa: BLE001 — 예상 못 한 실패도 화면에 알린다
        log.exception("photo edit failed: %s", e)
        yield sse_frame({"type": "error", "message": "편집하지 못했습니다(서버 로그 확인)"})


@router.post("/edit")
async def edit_photo(
    request: Request,
    file: UploadFile = File(...),
    # 함께 참고할 둘째 사진(사진 합성의 인물 사진) — 두 장을 받는 모델(GET /edit/models 의 multi)만
    file2: UploadFile | None = File(None),
    prompt: str = Form(""),  # 지시문 중 바꿀 것 — 지킬 것이 있으면 비워도 된다
    keep: str = Form(""),  # 지시문 중 지킬 것 — 바꿀 것 뒤에 붙여 모델에 넘긴다
    model: str = Form(...),  # 모델 이름(photo.edit.models 의 키)
    seed: int | None = Form(None),  # 잡음 시드 — 비우면 무작위. 같은 시드면 같은 결과
    # 이번 요청에서만 바꿀 값 — 비우면 설정값. 모델마다 받는 것이 다르다(GET /edit/models 의 params)
    steps: int | None = Form(None),  # 그리는 단계 수
    cfg: float | None = Form(None),  # 지시문 쪽으로 끌어당기는 세기
    guidance: float | None = Form(None),  # 지시문을 따르는 강도
    megapixels: float | None = Form(None),  # 편집 크기(백만 화소)
    # 이번 요청에만 붙일 LoRA — JSON [{"name": ..., "strength": ...}]. 없으면 그 모델에 붙여 둔 목록
    loras: str | None = Form(None),
    # 사진 합성 화면의 상태(JSON 객체 — 해석하지 않고 만든 정보에 보관)와 그 원본 사진. merge 가 있을 때만 파일을 본다
    merge: str | None = Form(None),
    merge_bg: UploadFile | None = File(None),  # 배경 원본
    merge_target: UploadFile | None = File(None),  # 대상 원본
    merge_cut: UploadFile | None = File(None),  # 오려 낸 대상 전체(투명 PNG)
) -> StreamingResponse:
    """사진을 지시문대로 편집하고 진행 상황과 결과를 SSE 로 돌려준다.

    file2 를 함께 주면 두 장을 합쳐 그린다 — file 이 첫째 그림(배경, 결과의 크기), file2 가 둘째 그림(넣을 인물)이다.
    loras 를 주면(빈 목록 포함) 그 모델에 붙여 둔 LoRA 대신 이번 요청에만 그 목록을 쓴다(저장하지 않는다 —
    사진 합성 화면이 쓴다). JSON 이 아니거나 모양이 틀리면 400.
    결과는 저장 폴더(photo.edit.save_dir)에 자동 저장된다 — 파일 이름은 원본이름_s시드.png
    (앞서 만든 결과를 원본으로 쓰면 시드만 바뀌고, 이름이 겹치면 끝에 -2, -3 …).
    저장 폴더 아래 info 의 같은 이름 .json 에 만든 정보(모델·쓴 값·시드·지시문·LoRA·원본)를 적고, 원본 사진은
    저장 폴더 아래 sources 에 내용이 같은 것은 한 벌만 둔다.
    merge(사진 합성 화면의 상태, JSON 객체 — 2,000,000자까지)를 주면 만든 정보의 merge 에 그대로 적고, 함께 준
    merge_bg·merge_target·merge_cut 사진도 sources 에 두어 그 이름을 적는다(없는 것은 적지 않는다).
    merge 가 JSON 객체가 아니거나 너무 길면 400. merge 가 없으면 세 파일은 무시한다.
    이벤트: stage(단계 이름) · progress(그리는 단계 수) · done(image = PNG data URL, file = 저장한 파일 이름, width·height,
    seed, seconds = 전체 시간, stages = [[단계 이름, 초], ...]) · error(message).
    """
    _localhost_only(request)
    # 여기서는 내리지 않는다 — 입력 확인이 끝난 뒤 _edit_events 가 내린다
    busy = await asyncio.to_thread(gpu_busy, *MODELS)
    if busy:
        raise HTTPException(409, busy)
    picked = None
    if loras is not None:
        try:
            picked = [
                i.model_dump() for i in Loras.model_validate({"loras": json.loads(loras)}).loras
            ]
        except ValueError as e:  # JSON 오류·pydantic ValidationError 모두 ValueError
            raise HTTPException(
                400, 'loras 는 [{"name", "strength"}, ...] 형식의 JSON 이어야 합니다'
            ) from e
    state: dict[str, Any] | None = None
    if merge is not None:
        try:
            state = json.loads(merge) if len(merge) <= MAX_MERGE else None
        except ValueError:
            state = None
        if not isinstance(state, dict):
            raise HTTPException(400, f"merge 는 {MAX_MERGE:,}자 이하의 JSON 객체여야 합니다")
    merge_files: dict[str, tuple[bytes, str]] = {}
    for key, upload in (("bg", merge_bg), ("target", merge_target), ("cut", merge_cut)):
        if state is not None and upload:
            merge_files[key] = (await upload.read(), upload.filename or "photo")
    data = await file.read()
    await file.close()
    data2 = await file2.read() if file2 else None
    given = {"steps": steps, "cfg": cfg, "guidance": guidance, "megapixels": megapixels}
    options = {key: value for key, value in given.items() if value is not None}
    return StreamingResponse(
        _edit_events(
            data,
            prompt,
            model,
            seed,
            options,
            file.filename or "photo",
            keep,
            data2,
            (file2.filename if file2 else "") or "photo",
            picked,
            state,
            merge_files,
        ),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )
