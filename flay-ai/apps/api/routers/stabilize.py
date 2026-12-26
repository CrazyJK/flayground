"""영상 안정화 API 라우터 — 업로드 → 비동기 잡 → 폴링 → 결과 다운로드.

설계: docs/flay-ai/video-stabilization-plan.md. 인덱서 admin 과 동일하게 localhost-only,
잡은 서브프로세스(packages.stabilizer.cli)로 실행하고 status.json 으로 추적한다.

엔드포인트(prefix=/api/stabilize):
  POST /jobs                  업로드 + 옵션 -> 잡 생성
  GET  /jobs                  잡 목록
  GET  /jobs/{id}             잡 상태(폴링)
  GET  /jobs/{id}/result      결과 mp4 다운로드/재생
  POST /jobs/{id}/cancel      취소(서브프로세스 terminate)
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
from apps.api.routers._jobs import Workers
from apps.api.sse import SSE_HEADERS, poll_stream
from packages.stabilizer import job as J

router = APIRouter(prefix="/api/stabilize", tags=["stabilize"])
log = logging.getLogger(__name__)

# 실행 중 워커 서브프로세스 (취소/삭제용 — JSON 직렬화 대상 아님)
_workers = Workers("packages.stabilizer.cli", J)


def _localhost_only(request: Request) -> None:
    """로컬 접속이 아니면 403."""
    require_local(request, "stabilize endpoints are localhost-only")


def _busy() -> str | None:
    """동시 1잡 + 화질개선·인덱싱과 상호배제(공용 _gpu.gpu_busy)."""
    return gpu_busy()


@router.post("/jobs")
async def create_job(
    request: Request,
    file: UploadFile = File(...),
    mode: str = Form("background"),
    strength: str = Form("smooth"),
    subject: str | None = Form(None),  # 인물 모드 지정(클릭 좌표/박스 등) — JSON 문자열
    edge: str | None = Form(None),  # 여백 처리: blur | black | crop
    interpolate: str | None = Form(None),  # 저fps 보간(부드럽게)
    scale_lock: str | None = Form(None),  # 인물 모드 — 주인공 크기까지 고정
) -> dict[str, Any]:
    _localhost_only(request)
    if mode not in ("background", "person", "both"):
        raise HTTPException(400, "mode 는 background | person | both")
    busy = await asyncio.to_thread(_busy)
    if busy:
        raise HTTPException(409, busy)

    # 보존기간 지난 잡 정리(기회적 — 새 잡 받을 때마다)
    try:
        await asyncio.to_thread(J.cleanup_old_jobs)
    except Exception:  # noqa: BLE001 — 정리 실패가 잡 생성을 막지 않게
        pass

    options: dict[str, Any] = {}
    if subject:
        options["subject"] = subject
    if edge:
        options["edge"] = edge
    if interpolate and interpolate not in ("0", "false", "False"):
        options["interpolate"] = True
    if mode in ("person", "both") and scale_lock and scale_lock not in ("0", "false", "False"):
        options["scale_lock"] = True
    job_id = J.new_job(mode, strength, options)

    dest = J.input_path(job_id)
    try:
        with dest.open("wb") as f:
            await asyncio.to_thread(shutil.copyfileobj, file.file, f)
    finally:
        await file.close()

    _workers.spawn(job_id)
    return {"job_id": job_id, "status": "queued", "mode": mode, "strength": strength}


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
    if st.get("status") != "done":
        raise HTTPException(409, "아직 결과가 준비되지 않았습니다")
    # 원본(작업본 h264) — 최근 작업에서 다시 열 때 비교용. work.mp4 없으면 업로드 원본
    if variant == "original":
        wm = J.job_path(job_id) / "work" / "work.mp4"
        src = wm if wm.exists() else J.input_path(job_id)
        if not src.exists():
            raise HTTPException(409, "원본 없음")
        return FileResponse(str(src), media_type="video/mp4", filename=f"original_{job_id}.mp4")
    # variant 로 출력 선택('둘 다' 모드의 out_background/out_person). 없으면 첫 출력 또는 out.mp4
    outs = st.get("outputs") or []
    fname = None
    if variant:
        fname = next((o.get("file") for o in outs if o.get("variant") == variant), None)
    if not fname:
        fname = outs[0].get("file") if outs else "out.mp4"
    out = J.job_path(job_id) / fname
    if not out.exists():
        raise HTTPException(409, "결과 파일 없음")
    return FileResponse(str(out), media_type="video/mp4", filename=f"stabilized_{job_id}.mp4")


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
