"""영상 화질 개선 API 라우터 — 업로드 → 비동기 잡 → 폴링 → 결과 다운로드.

설계: docs/flay-ai/video-enhance-plan.md. stabilize 라우터 준용 — localhost-only,
잡은 서브프로세스(packages.enhancer.cli)로 실행하고 status.json 으로 추적한다.
GPU 상호배제(안정화·인덱싱과 동시 1잡)는 routers/_gpu.gpu_busy 공용.

엔드포인트(prefix=/api/enhance):
  POST /jobs                  업로드 + 옵션 -> 잡 생성(길이 즉시 검증)
  GET  /jobs                  잡 목록
  GET  /jobs/{id}             잡 상태(폴링)
  GET  /jobs/{id}/result      결과 mp4 (?variant=original 은 원본)
  POST /jobs/{id}/cancel      취소(프로세스 트리 종료)
  POST /jobs/{id}/retry       실패/취소 잡 재개(증분이라 이어서)
  DELETE /jobs/{id}           잡 삭제
"""

from __future__ import annotations

import asyncio
import logging
import shutil
import time
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse

from apps.api.deps import require_local
from apps.api.routers._gpu import gpu_busy
from apps.api.routers._jobs import Workers, quick_duration
from apps.api.sse import SSE_HEADERS, poll_stream
from packages.enhancer import job as J
from packages.enhancer.config import enhance_config
from packages.enhancer.plan import INTERP_MODES, SPEEDS, UPSCALE_MODES

router = APIRouter(prefix="/api/enhance", tags=["enhance"])
log = logging.getLogger(__name__)

# 실행 중 워커 서브프로세스 (취소/삭제용 — JSON 직렬화 대상 아님)
_workers = Workers("packages.enhancer.cli", J)


def _localhost_only(request: Request) -> None:
    """로컬 접속이 아니면 403."""
    require_local(request, "enhance endpoints are localhost-only")


@router.post("/jobs")
async def create_job(
    request: Request,
    file: UploadFile = File(...),
    upscale: str = Form("4k"),        # none | 2x | 4k
    speed: str = Form("0.5"),         # 1 | 0.5 | 0.25
    interpolate: str = Form("smooth"),  # off | smooth
    model: str = Form("photo"),       # photo | anime
    fps: str = Form("keep"),          # keep | 60 (smooth 보간 + 입력 fps 미만일 때만 적용)
) -> dict[str, Any]:
    _localhost_only(request)
    if upscale not in UPSCALE_MODES:
        raise HTTPException(400, "upscale 은 none | 2x | 4k")
    try:
        speed_f = float(speed)
    except ValueError:
        raise HTTPException(400, "speed 는 1 | 0.5 | 0.25") from None
    if speed_f not in SPEEDS:
        raise HTTPException(400, "speed 는 1 | 0.5 | 0.25")
    if interpolate not in INTERP_MODES:
        raise HTTPException(400, "interpolate 는 off | smooth")
    if fps not in ("keep", "60"):
        raise HTTPException(400, "fps 는 keep | 60")
    cfg = enhance_config()
    if model not in cfg["esrgan_models"]:
        raise HTTPException(400, f"model 은 {' | '.join(cfg['esrgan_models'])}")
    busy = await asyncio.to_thread(gpu_busy)
    if busy:
        raise HTTPException(409, busy)

    # 보존기간 지난 잡 정리(기회적 — 새 잡 받을 때마다)
    try:
        await asyncio.to_thread(J.cleanup_old_jobs)
    except Exception:  # noqa: BLE001 — 정리 실패가 잡 생성을 막지 않게
        pass

    params = {"upscale": upscale, "speed": speed_f,
              "interpolate": interpolate, "model": model,
              "fps": 60 if fps == "60" else 0}
    job_id = J.new_job(params)
    dest = J.input_path(job_id)
    try:
        with dest.open("wb") as f:
            await asyncio.to_thread(shutil.copyfileobj, file.file, f)
    finally:
        await file.close()

    # 길이 제한을 업로드 직후 동기 검증 — 긴 영상을 잡 시작 전에 돌려보낸다(§7)
    maxs = float(cfg.get("max_input_seconds", 0) or 0)
    dur = await asyncio.to_thread(quick_duration, cfg["ffprobe"], str(dest))
    if dur <= 0:
        shutil.rmtree(J.job_path(job_id), ignore_errors=True)
        raise HTTPException(400, "영상 정보를 읽을 수 없습니다(지원하지 않는 파일?)")
    if maxs and dur > maxs:
        shutil.rmtree(J.job_path(job_id), ignore_errors=True)
        raise HTTPException(
            400, f"입력이 너무 깁니다({dur:.0f}초 > 제한 {maxs:.0f}초) — "
                 "업스케일 비용이 프레임당 초 단위라 짧은 영상만 받습니다")

    _workers.spawn(job_id)
    return {"job_id": job_id, "status": "queued", "params": params}


@router.get("/jobs")
def list_jobs(request: Request) -> dict[str, Any]:
    _localhost_only(request)
    return {"jobs": J.list_jobs()}


@router.get("/jobs/{job_id}")
def job_status(job_id: str, request: Request) -> dict[str, Any]:
    _localhost_only(request)
    st = J.get_status(job_id)
    if not st:
        raise HTTPException(404, "job not found")
    return st


_TERMINAL_STATUSES = {"done", "failed", "canceled"}


@router.get("/jobs/{job_id}/events")
async def job_events(job_id: str, request: Request) -> StreamingResponse:
    """잡 상태 SSE 스트림 — 변화 시만 push, 종료 상태 push 후 스트림 종료.

    폴링(GET /jobs/{id})의 대체. 잡이 삭제되면 {"type":"gone"} 후 종료.
    """
    _localhost_only(request)
    if not J.get_status(job_id):
        raise HTTPException(404, "job not found")
    return StreamingResponse(
        poll_stream(
            lambda: asyncio.to_thread(J.get_status, job_id),
            lambda st: {"type": "status", "ts": time.time(), "job": st},
            interval=1.0,
            is_terminal=lambda st: st.get("status") in _TERMINAL_STATUSES,
        ),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )


@router.api_route("/jobs/{job_id}/result", methods=["GET", "HEAD"])
def job_result(job_id: str, request: Request, variant: str | None = None) -> FileResponse:
    _localhost_only(request)
    st = J.get_status(job_id)
    if not st:
        raise HTTPException(404, "job not found")
    # 원본 — 전후 비교용(업로드 파일 그대로. gif 는 image/gif 로)
    if variant == "original":
        src = J.input_path(job_id)
        if not src.exists():
            raise HTTPException(409, "원본 없음")
        fmt = (st.get("input") or {}).get("format") or ""
        media = "image/gif" if "gif" in fmt else "video/mp4"
        return FileResponse(str(src), media_type=media, filename=f"original_{job_id}")
    if st.get("status") != "done":
        raise HTTPException(409, "아직 결과가 준비되지 않았습니다")
    out = J.job_path(job_id) / "out.mp4"
    if not out.exists():
        raise HTTPException(409, "결과 파일 없음")
    return FileResponse(str(out), media_type="video/mp4", filename=f"enhanced_{job_id}.mp4")


@router.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: str, request: Request) -> dict[str, Any]:
    """대기·실행 중인 잡을 취소한다. 이미 끝난 잡은 그대로 두고 지금 상태를 돌려준다."""
    _localhost_only(request)
    st = J.get_status(job_id)
    if not st:
        raise HTTPException(404, "job not found")
    if st.get("status") in _TERMINAL_STATUSES:
        return {"status": st["status"], "job_id": job_id}
    _workers.kill(job_id)
    J.set_status(job_id, status="canceled")
    return {"status": "canceled", "job_id": job_id}


@router.post("/jobs/{job_id}/retry")
async def retry_job(job_id: str, request: Request) -> dict[str, Any]:
    """실패/취소 잡 재개 — 단계가 증분·멱등이라 멈춘 지점부터 이어간다."""
    _localhost_only(request)
    st = J.get_status(job_id)
    if not st:
        raise HTTPException(404, "job not found")
    if st.get("status") not in ("failed", "canceled"):
        raise HTTPException(409, "실패/취소된 잡만 재개할 수 있습니다")
    if not J.input_path(job_id).exists():
        raise HTTPException(409, "원본이 없어 재개할 수 없습니다")
    busy = await asyncio.to_thread(gpu_busy)
    if busy:
        raise HTTPException(409, busy)
    # GPU 를 비우며 기다리는 사이 같은 잡이 이미 재개됐거나 지워졌으면 워커를 또 띄우지 않는다
    if (J.get_status(job_id) or {}).get("status") not in ("failed", "canceled"):
        raise HTTPException(409, "실패/취소된 잡만 재개할 수 있습니다")
    J.set_status(job_id, status="queued", error=None)
    _workers.spawn(job_id)
    return {"job_id": job_id, "status": "queued"}


@router.delete("/jobs/{job_id}")
def delete_job(job_id: str, request: Request) -> dict[str, Any]:
    """잡을 지운다 — 돌고 있으면 워커를 끝내고 폴더째 삭제한다. 잡 id 형식이 아니면 404."""
    _localhost_only(request)
    try:
        d = J.job_path(job_id)
    except ValueError:
        raise HTTPException(404, "job not found") from None
    _workers.kill(job_id)
    if d.exists():
        shutil.rmtree(d, ignore_errors=True)
    return {"status": "deleted", "job_id": job_id}
