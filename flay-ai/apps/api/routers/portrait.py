"""인물 사진 뽑기 라우터 — 소스 폴더의 사진·영상에서 기준 인물의 얼굴이 잘 나온 사진을 골라 보관한다.

처리 본체는 packages.photo.portrait. 소스는 서버의 소스 폴더(photo.portrait.source_dir)에 직접 넣거나
POST /sources 로 올리고(사진만), 화면은 소스 이름으로만 가리킨다. 훑기와 조합 만들기는 오래 걸려 진행을
SSE 로 알리고, 연결이 끊기면 그만둔다. GPU 를 쓰므로 무거운 잡이 도는 동안에는 거절한다.

엔드포인트(prefix=/api/portrait):
  GET  /sources  -> {sources: [{name, kind, image, video, duration, candidates}], source_dir, result_dir,
                 enhanced_dir, face_models: [이름], margin: [최소, 최대], max_variants}
  POST /sources  (multipart: file) -> {name} — 사진 하나를 소스 폴더에 저장(이름이 겹치면 번호를 붙인다)
  DELETE /sources?name  -> {deleted} — 소스 파일(라이브 포토는 사진 + 영상)과 그 후보·조합을 지운다
  GET  /frame?name&t?  -> 장면 JPEG(t 를 비우면 사진, 주면 영상의 그 시각(초))
  POST /extract  (json: {name, t?, x, y}) -> SSE {type: progress, value, found}
                 | {type: done, picked, t, point, note, items: [{id, t, frame, width, height, sim, score,
                   sharp, blurry}]}  (blurry = 같은 영상에서 뽑은 것 중 초점이 나갔거나 흔들린 그림)
                 | {type: error, message} — 그 장면에서 누른 사람을 인물 전체가 들어오게 자르고, 같은
                 소스의 영상·사진에서도 그 사람을 찾아 자른다(이전에 뽑아 둔 것은 지운다)
  GET  /picks?name  -> {picked, t, point, note, items} — 뽑아 둔 것(없으면 picked 는 null)
  GET  /picks/image?name&id  -> 뽑아 둔 그림 PNG
  POST /picks/keep  (json: {name, ids: [..]}) -> {saved: [파일 이름]} — 고른 그림을 결과 폴더에 보관
  POST /picks/keep-all  (json: {chosen: {소스이름: [id, ..]}}) -> {saved: [파일 이름]} — 모든 소스의 뽑아 둔
                 그림을 보관(chosen 에 없는 소스는 흐리지 않은 것 전부, 빈 목록이면 건너뜀)
  POST /faces  (json: {name, t?}) -> {faces: [{box: [x, y, w, h] 0~1, score, sim}]} — 그 장면의 얼굴
  GET  /references  -> {references: [{id, source, t}]}
  POST /references  (json: {name, t?, index}) -> {references} — 그 장면의 index 번째 얼굴을 기준에 더하기
  GET  /references/{id}/image  -> 기준 얼굴 미리보기 JPEG
  DELETE /references/{id}  -> {references}
  POST /scan  (json: {name}) -> SSE {type: progress, value, found} | {type: done, scanned, candidates}
                 | {type: error, message}
  GET  /candidates?name  -> {scanned, candidates: [{id, t, frame, box, sim, size, sharp, frontal, score,
                 width, height}]}
  GET  /candidates/image?name&id&kind  -> kind=face 면 얼굴 미리보기 JPEG, 아니면 프레임 전체 PNG
  POST /variants  (json: {name, id, scope, margin, bright: [..], enhance: [..], face: [..]}) -> SSE
                 {type: variant, key, bright, enhance, face, width, height}
                 | {type: variant_error, key, bright, enhance, face, message} | {type: done}
                 | {type: error, message}
  GET  /variants/image?name&id&key  -> 조합 PNG
  POST /keep  (json: {name, id, keys: [..]}) -> {saved: [파일 이름]} — 고른 조합을 결과 폴더에 보관
  GET  /results  -> {results: [{file, size, created, enhances: 쓸 수 있는 선명하게 값들,
                                saved: 개선 폴더에 저장한 조합 수}]} — 이름순
  POST /results/enhance  (json: {file, bright: [..], enhance: [..], face: [..]}) -> SSE — 보관한 사진 한 장
                 전체로 조합을 만든다. 이벤트는 POST /variants 와 같다
  GET  /results/enhance/image?file&key  -> 그 조합 PNG
  POST /results/enhance/keep  (json: {file, keys: [..]}) -> {saved: [파일 이름]} — 고른 조합을 enhanced_dir 에 저장
  GET  /results/{file}  -> 보관한 PNG
  DELETE /results/{file}  -> {deleted} — 그 사진으로 만든 조합도 지운다(enhanced_dir 에 저장한 것은 남는다)

얼굴 개선(처리 본체는 packages.photo.refine — 얼굴 둘레와 참조 얼굴들을 OpenRouter 로 보내 다시 그린다):
  GET  /refine  -> {images: [{kind: result | source, name}], runs: [결과], configured: 키가 있는지,
                 models: [{id, label, short, zdr, max_refs, resolutions: [..]}] — 첫 번째가 처음 값,
                 result_dir: 보관하는 폴더, resolution, margin, prompt} — 뒤의 셋은 처음 값
  POST /refine/run  (json: {target: {kind, name}, refs: [{kind, name}], margin, resolution, prompt, model})
                 -> 결과 {id, created, target, refs, margin, resolution, prompt, model, provider, cost, side,
                 width, height, sim_before, sim_after} — 모델이 그릴 때까지 기다린다
  GET  /refine/image?id&file  -> 결과의 PNG(file: in = 보낸 얼굴 | face = 돌아온 얼굴 | whole = 원본에 붙인 것)
  POST /refine/keep  (json: {id, files: [face | whole]}) -> {saved: [파일 이름]}
  DELETE /refine/runs/{id}  -> {deleted}
"""

from __future__ import annotations

import asyncio
import logging
import threading
from collections.abc import AsyncGenerator, Callable
from typing import Any

from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from apps.api.deps import require_local
from apps.api.routers._gpu import gpu_busy
from apps.api.sse import HEARTBEAT_FRAME, SSE_HEADERS, sse_frame
from packages.photo import portrait as P
from packages.photo import refine as R
from packages.photo.cutout import CutoutError
from packages.photo.face import FaceRestoreError, face_models
from packages.photo.portrait import PortraitError

router = APIRouter(prefix="/api/portrait", tags=["portrait"])
log = logging.getLogger(__name__)

# 일하는 함수 — (이벤트를 내보내는 함수, 그만둘지 알려 주는 함수)를 받는다
Work = Callable[[Callable[[dict[str, Any]], None], Callable[[], bool]], None]


def _localhost_only(request: Request) -> None:
    """로컬 접속이 아니면 403."""
    require_local(request, "portrait endpoints are localhost-only")


def _gpu_free(*keep: str) -> None:
    """무거운 잡이 돌면 409, 아니면 이 요청이 쓰는 모델(keep)만 GPU 에 남긴다.

    모델을 내리느라 오래 걸릴 수 있어 async 라우트에서는 `asyncio.to_thread` 로 부른다.
    """
    busy = gpu_busy(*keep)
    if busy:
        raise HTTPException(409, busy)


async def _stream(work: Work) -> AsyncGenerator[bytes, None]:
    """오래 걸리는 일을 스레드에서 돌리며 그 이벤트를 SSE 프레임으로 내보낸다.

    일이 끝나면 done 은 work 가 직접 내보내고, 실패하면 error 이벤트를 낸다. 연결이 끊기면
    그만두라고 알린다(work 가 stopped 를 보고 멈춘다).
    """
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
    stop = threading.Event()

    def emit(ev: dict[str, Any] | None) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, ev)

    def run() -> None:
        try:
            work(emit, stop.is_set)
        except (PortraitError, CutoutError, FaceRestoreError) as e:
            emit({"type": "error", "message": str(e)})
        except Exception as e:  # noqa: BLE001 — 모델 로드·추론 실패도 화면에 알린다
            log.exception("portrait job failed: %s", e)
            emit({"type": "error", "message": "처리하지 못했습니다(서버 로그 확인)"})
        finally:
            emit(None)

    task = asyncio.create_task(asyncio.to_thread(run))
    try:
        while True:
            try:
                ev = await asyncio.wait_for(queue.get(), timeout=15)
            except TimeoutError:
                yield HEARTBEAT_FRAME
                continue
            if ev is None:
                break
            yield sse_frame(ev)
        await task
    finally:
        stop.set()


class Scene(BaseModel):
    """소스의 한 장면 — t 를 비우면 사진, 주면 영상의 그 시각(초)."""

    name: str = Field(min_length=1, max_length=300)
    t: float | None = None


class FacePick(Scene):
    """장면에서 고른 얼굴 — index 는 큰 얼굴부터 센 순서(POST /faces 의 순서)."""

    index: int = Field(ge=0)


class PersonPick(Scene):
    """장면에서 누른 자리 — 0~1 정규화 좌표, 왼쪽 위가 원점."""

    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class KeepPicksRequest(BaseModel):
    """보관할 뽑아 둔 그림들."""

    name: str = Field(min_length=1, max_length=300)
    ids: list[str] = Field(min_length=1, max_length=100)


class KeepAllPicksRequest(BaseModel):
    """소스마다 보관할 뽑아 둔 그림들 — 여기 없는 소스는 흐리지 않은 것을 모두 보관한다."""

    chosen: dict[str, list[str]] = Field(default_factory=dict)


class ScanRequest(BaseModel):
    """훑을 소스."""

    name: str = Field(min_length=1, max_length=300)


class VariantRequest(BaseModel):
    """후보 하나로 만들 조합 — bright·enhance·face 에 든 값의 모든 조합을 만든다."""

    name: str = Field(min_length=1, max_length=300)
    id: str
    scope: str = "crop"  # crop(얼굴 중심) | whole(프레임 전체)
    margin: float = 2.2  # 자를 때 한 변 = 얼굴 크기 × 이 배수
    bright: list[int] = Field(min_length=1, max_length=3)
    enhance: list[int] = Field(min_length=1, max_length=4)
    face: list[str] = Field(min_length=1, max_length=8)  # "" = 복원 안 함


class KeepRequest(BaseModel):
    """보관할 조합들."""

    name: str = Field(min_length=1, max_length=300)
    id: str
    keys: list[str] = Field(min_length=1, max_length=P.MAX_VARIANTS)


class EnhanceRequest(BaseModel):
    """보관한 사진 하나로 만들 조합 — bright·enhance·face 에 든 값의 모든 조합을 만든다."""

    file: str = Field(min_length=1, max_length=300)
    bright: list[int] = Field(min_length=1, max_length=3)
    enhance: list[int] = Field(min_length=1, max_length=4)
    face: list[str] = Field(min_length=1, max_length=8)  # "" = 복원 안 함


class KeepEnhancedRequest(BaseModel):
    """저장할 화질 개선 조합들."""

    file: str = Field(min_length=1, max_length=300)
    keys: list[str] = Field(min_length=1, max_length=P.MAX_VARIANTS)


class Photo(BaseModel):
    """사진 하나 — kind 가 result 면 보관한 사진의 파일 이름, source 면 소스 이름."""

    kind: str
    name: str = Field(min_length=1, max_length=300)


class RefineRequest(BaseModel):
    """얼굴 개선 한 번 — 고칠 사진과 참조 사진들의 얼굴 둘레를 외부 모델에 보낸다."""

    target: Photo
    refs: list[Photo] = Field(max_length=16)
    margin: float
    resolution: str
    prompt: str = Field(min_length=1, max_length=R.MAX_PROMPT)
    model: str


class RefineKeepRequest(BaseModel):
    """보관할 얼굴 개선 결과의 그림들."""

    id: str
    files: list[str] = Field(min_length=1, max_length=len(R.KEEPABLE))


@router.get("/sources")
def sources() -> dict[str, Any]:
    """소스 폴더의 소스 목록과 화면이 쓸 값(폴더 위치, 얼굴 복원 모델, 여백 범위)."""
    return {
        "sources": P.list_sources(),
        "source_dir": str(P.source_dir()),
        "result_dir": str(P.result_dir()),
        "enhanced_dir": str(P.enhanced_dir()),
        "face_models": list(face_models()),
        "margin": list(P.MARGIN_RANGE),
        "max_variants": P.MAX_VARIANTS,
    }


@router.post("/sources")
def add_source(request: Request, file: UploadFile = File(...)) -> dict[str, str]:
    """사진 하나를 소스 폴더에 저장한다."""
    _localhost_only(request)
    try:
        return {"name": P.add_source(file.filename or "", file.file.read())}
    except PortraitError as e:
        raise HTTPException(400, str(e)) from e


@router.delete("/sources")
def delete_source(request: Request, name: str) -> dict[str, str]:
    """소스 하나를 소스 폴더에서 지운다(되돌릴 수 없다) — 그 소스의 후보·조합도 함께."""
    _localhost_only(request)
    try:
        P.delete_source(name)
    except PortraitError as e:
        raise HTTPException(400, str(e)) from e
    return {"deleted": name}


@router.get("/frame")
def frame(name: str, t: float | None = None) -> Response:
    """소스의 한 장면 JPEG. 읽지 못하면 404."""
    try:
        return Response(P.frame_jpeg(name, t), media_type="image/jpeg")
    except PortraitError as e:
        raise HTTPException(404, str(e)) from e


@router.post("/extract")
async def extract(request: Request, body: PersonPick) -> StreamingResponse:
    """장면에서 누른 사람을 잘라 내고 같은 소스의 다른 장면에서도 찾아, 진행과 결과를 SSE 로 돌려준다."""
    _localhost_only(request)
    await asyncio.to_thread(_gpu_free, "cutout", "faces")

    def work(emit: Callable[[dict[str, Any]], None], stopped: Callable[[], bool]) -> None:
        last = -1

        def progress(value: float, found: int) -> None:
            nonlocal last
            if int(value * 100) != last:  # 1% 마다만 알린다
                last = int(value * 100)
                emit({"type": "progress", "value": round(value, 2), "found": found})

        result = P.extract_person(body.name, body.t, body.x, body.y, progress, stopped)
        emit({"type": "done", **result})

    return StreamingResponse(_stream(work), media_type="text/event-stream", headers=SSE_HEADERS)


@router.get("/picks")
def picks(name: str) -> dict[str, Any]:
    """소스에서 뽑아 둔 것 — 아직 없으면 picked 는 null."""
    try:
        return P.load_picks(name)
    except PortraitError as e:
        raise HTTPException(404, str(e)) from e


@router.get("/picks/image")
def pick_image(name: str, id: str) -> FileResponse:
    """뽑아 둔 그림 PNG. 없으면 404."""
    try:
        return FileResponse(P.pick_file(name, id))
    except PortraitError as e:
        raise HTTPException(404, str(e)) from e


@router.post("/picks/keep")
def keep_picks(request: Request, body: KeepPicksRequest) -> dict[str, Any]:
    """뽑아 둔 그림 중 고른 것을 결과 폴더에 보관한다."""
    _localhost_only(request)
    try:
        return {"saved": P.keep_picks(body.name, body.ids)}
    except PortraitError as e:
        raise HTTPException(400, str(e)) from e


@router.post("/picks/keep-all")
def keep_all_picks(request: Request, body: KeepAllPicksRequest) -> dict[str, Any]:
    """모든 소스의 뽑아 둔 그림을 한 번에 결과 폴더에 보관한다."""
    _localhost_only(request)
    try:
        return {"saved": P.keep_all_picks(body.chosen)}
    except PortraitError as e:
        raise HTTPException(400, str(e)) from e


@router.post("/faces")
def faces(request: Request, body: Scene) -> dict[str, Any]:
    """그 장면에 있는 얼굴들(큰 것부터) — 기준이 있으면 기준과의 유사도도 함께."""
    _localhost_only(request)
    _gpu_free("faces")
    try:
        return {"faces": P.faces_at(body.name, body.t)}
    except PortraitError as e:
        raise HTTPException(400, str(e)) from e


@router.get("/references")
def references() -> dict[str, Any]:
    """기준 얼굴 목록."""
    return {"references": P.list_references()}


@router.post("/references")
def add_reference(request: Request, body: FacePick) -> dict[str, Any]:
    """그 장면의 index 번째 얼굴을 기준 얼굴에 더한다."""
    _localhost_only(request)
    _gpu_free("faces")
    try:
        return {"references": P.add_reference(body.name, body.t, body.index)}
    except PortraitError as e:
        raise HTTPException(400, str(e)) from e


@router.get("/references/{ref_id}/image")
def reference_image(ref_id: str) -> FileResponse:
    """기준 얼굴 미리보기 JPEG. 없으면 404."""
    try:
        path = P.reference_file(ref_id)
    except PortraitError as e:
        raise HTTPException(404, str(e)) from e
    if not path.is_file():
        raise HTTPException(404, "기준 얼굴을 찾을 수 없습니다")
    return FileResponse(path)


@router.delete("/references/{ref_id}")
def delete_reference(request: Request, ref_id: str) -> dict[str, Any]:
    """기준 얼굴 하나를 뺀다."""
    _localhost_only(request)
    try:
        return {"references": P.delete_reference(ref_id)}
    except PortraitError as e:
        raise HTTPException(400, str(e)) from e


@router.post("/scan")
async def scan(request: Request, body: ScanRequest) -> StreamingResponse:
    """소스를 훑어 후보를 고르고 진행과 결과를 SSE 로 돌려준다(이전 후보·조합은 지운다)."""
    _localhost_only(request)
    await asyncio.to_thread(_gpu_free, "faces")

    def work(emit: Callable[[dict[str, Any]], None], stopped: Callable[[], bool]) -> None:
        last = -1

        def progress(value: float, found: int) -> None:
            nonlocal last
            if int(value * 100) != last:  # 1% 마다만 알린다
                last = int(value * 100)
                emit({"type": "progress", "value": round(value, 2), "found": found})

        emit({"type": "done", **P.scan(body.name, progress, stopped)})

    return StreamingResponse(_stream(work), media_type="text/event-stream", headers=SSE_HEADERS)


@router.get("/candidates")
def candidates(name: str) -> dict[str, Any]:
    """소스를 훑은 결과 — 아직 안 훑었으면 scanned 는 null."""
    try:
        return P.load_candidates(name)
    except PortraitError as e:
        raise HTTPException(404, str(e)) from e


@router.get("/candidates/image")
def candidate_image(name: str, id: str, kind: str = "frame") -> FileResponse:
    """후보의 그림 — kind=face 면 얼굴 미리보기, 아니면 프레임 전체. 없으면 404."""
    try:
        return FileResponse(P.candidate_file(name, id, kind))
    except PortraitError as e:
        raise HTTPException(404, str(e)) from e


@router.post("/variants")
async def variants(request: Request, body: VariantRequest) -> StreamingResponse:
    """후보 하나를 고른 값의 모든 조합으로 만들고, 하나가 끝날 때마다 SSE 로 알린다."""
    _localhost_only(request)
    await asyncio.to_thread(_gpu_free, "faces", "restore")

    def work(emit: Callable[[dict[str, Any]], None], stopped: Callable[[], bool]) -> None:
        P.make_variants(
            body.name,
            body.id,
            body.scope,
            body.margin,
            body.bright,
            body.enhance,
            body.face,
            emit,
            stopped,
        )
        emit({"type": "done"})

    return StreamingResponse(_stream(work), media_type="text/event-stream", headers=SSE_HEADERS)


@router.get("/variants/image")
def variant_image(name: str, id: str, key: str) -> FileResponse:
    """만들어 둔 조합의 PNG. 없으면 404."""
    try:
        return FileResponse(P.variant_file(name, id, key))
    except PortraitError as e:
        raise HTTPException(404, str(e)) from e


@router.post("/keep")
def keep(request: Request, body: KeepRequest) -> dict[str, Any]:
    """고른 조합들을 결과 폴더에 보관한다."""
    _localhost_only(request)
    try:
        return {"saved": P.keep_variants(body.name, body.id, body.keys)}
    except PortraitError as e:
        raise HTTPException(400, str(e)) from e


@router.get("/results")
def results() -> dict[str, Any]:
    """보관한 사진 목록(이름순)."""
    return {"results": P.list_results()}


@router.post("/results/enhance")
async def enhance_result(request: Request, body: EnhanceRequest) -> StreamingResponse:
    """보관한 사진 한 장을 고른 값의 모든 조합으로 만들고, 하나가 끝날 때마다 SSE 로 알린다."""
    _localhost_only(request)
    await asyncio.to_thread(_gpu_free, "faces", "restore")

    def work(emit: Callable[[dict[str, Any]], None], stopped: Callable[[], bool]) -> None:
        P.enhance_result(body.file, body.bright, body.enhance, body.face, emit, stopped)
        emit({"type": "done"})

    return StreamingResponse(_stream(work), media_type="text/event-stream", headers=SSE_HEADERS)


@router.get("/results/enhance/image")
def enhanced_image(file: str, key: str) -> FileResponse:
    """보관한 사진으로 만들어 둔 조합의 PNG. 없으면 404."""
    try:
        return FileResponse(P.enhanced_variant_file(file, key))
    except PortraitError as e:
        raise HTTPException(404, str(e)) from e


@router.post("/results/enhance/keep")
def keep_enhanced(request: Request, body: KeepEnhancedRequest) -> dict[str, Any]:
    """고른 화질 개선 조합들을 enhanced_dir 에 저장한다."""
    _localhost_only(request)
    try:
        return {"saved": P.keep_enhanced(body.file, body.keys)}
    except PortraitError as e:
        raise HTTPException(400, str(e)) from e


@router.get("/results/{file}")
def result_image(file: str) -> FileResponse:
    """보관한 사진 하나. 없으면 404."""
    try:
        return FileResponse(P.result_file(file))
    except PortraitError as e:
        raise HTTPException(404, str(e)) from e


@router.delete("/results/{file}")
def delete_result(request: Request, file: str) -> dict[str, str]:
    """보관한 사진 하나와 그것으로 만든 조합을 지운다(되돌릴 수 없다). 없으면 404."""
    _localhost_only(request)
    try:
        P.delete_result(file)
    except PortraitError as e:
        raise HTTPException(404, str(e)) from e
    return {"deleted": file}


@router.get("/refine")
def refine_info() -> dict[str, Any]:
    """얼굴 개선 화면이 쓸 값 — 고를 수 있는 사진, 지금까지 돌린 결과, 설정의 처음 값."""
    cfg = R.refine_config()
    return {
        "images": R.list_images(),
        "runs": R.list_runs(),
        "configured": bool(R.api_key()),
        "models": cfg["models"],
        "result_dir": str(R.result_dir()),
        "resolution": cfg["resolution"],
        "margin": float(cfg["margin"]),
        "prompt": cfg["prompt"],
    }


@router.post("/refine/run")
def refine_run(request: Request, body: RefineRequest) -> dict[str, Any]:
    """고칠 사진과 참조 사진들의 얼굴 둘레를 외부 모델에 보내 얼굴을 다시 그린다(끝날 때까지 기다린다)."""
    _localhost_only(request)
    _gpu_free("faces")
    try:
        return R.run(
            body.target.model_dump(),
            [ref.model_dump() for ref in body.refs],
            body.margin,
            body.resolution,
            body.prompt,
            body.model,
        )
    except PortraitError as e:
        raise HTTPException(400, str(e)) from e


@router.get("/refine/image")
def refine_image(id: str, file: str) -> FileResponse:
    """얼굴 개선 결과의 그림. 없으면 404."""
    try:
        return FileResponse(R.run_file(id, file))
    except PortraitError as e:
        raise HTTPException(404, str(e)) from e


@router.post("/refine/keep")
def refine_keep(request: Request, body: RefineKeepRequest) -> dict[str, Any]:
    """얼굴 개선 결과의 그림을 보관 폴더(`refine.result_dir`)에 저장한다."""
    _localhost_only(request)
    try:
        return {"saved": R.keep(body.id, body.files)}
    except PortraitError as e:
        raise HTTPException(400, str(e)) from e


@router.delete("/refine/runs/{run_id}")
def refine_delete(request: Request, run_id: str) -> dict[str, str]:
    """얼굴 개선 결과 하나를 지운다(보관한 사진은 그대로). 없으면 404."""
    _localhost_only(request)
    try:
        R.delete_run(run_id)
    except PortraitError as e:
        raise HTTPException(404, str(e)) from e
    return {"deleted": run_id}
