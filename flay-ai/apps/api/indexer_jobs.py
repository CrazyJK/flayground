"""인덱서 잡 — 파이프라인 정의와 실행 상태, 단계 서브프로세스의 시작·일시정지·재개.

라우트와 요청 검증은 routers/admin.py 에 있다. 상태(running_jobs)는 관리자 화면의 SSE(admin_events.py)와
GPU 잡 상호배제(_gpu.py)도 읽는다.
"""

from __future__ import annotations

import asyncio
import logging
import subprocess
import time
from typing import Any

from packages.settings import REPO_ROOT, VENV_PYTHON

log = logging.getLogger(__name__)

# 허용된 인덱서 작업 목록
ALLOWED_JOBS: set[str] = {
    "load",
    "scan",
    "history",
    "fts",
    "all",
    "refresh",
    "rebuild",
    "translate",
    "embed",
    "embed-clip",
    "extract-faces",
    "cluster-faces",
    "ocr-posters",
    "caption-posters",
    "sync-payload",
}

# 일괄(파이프라인) 작업의 단계 정의 — 메타 + AI 전체 단계를 순서대로 실행하고 흐름도로 추적.
# - refresh(증분): 각 단계 기본 동작 = 신규 건만 처리(이미 처리한 건 skip).
# - rebuild(전체): load 재적재 + AI 단계 강제 재처리(--force/--rebuild). 프론트에서 확인창.
# 순서 주의: caption-posters 는 embed 보다 먼저 — 캡션이 videos 임베딩 [장면] 블록에 반영되도록.
PIPELINE_DEFS: dict[str, list[tuple[str, list[str]]]] = {
    "refresh": [
        ("load", []),
        ("scan", []),
        ("history", []),
        ("fts", []),
        ("translate", []),
        ("caption-posters", []),
        ("embed", []),
        ("embed-clip", []),
        ("extract-faces", []),
        ("cluster-faces", []),
        ("ocr-posters", []),
        ("sync-payload", []),
    ],
    "rebuild": [
        ("load", ["--rebuild"]),
        ("scan", []),
        ("history", []),
        ("fts", []),
        ("translate", ["--force"]),
        ("caption-posters", ["--force"]),
        ("embed", ["--force"]),
        ("embed-clip", ["--force"]),
        ("extract-faces", ["--rebuild"]),
        ("cluster-faces", []),
        ("ocr-posters", ["--force"]),
        ("sync-payload", []),
    ],
}

# GPU 를 쓰는 작업 — 다른 GPU 잡과 함께 돌리지 않는다. 파이프라인은 GPU 단계를 품고 있어 통째로 GPU 잡으로 본다.
# 나머지(load·scan·history·fts·all·sync-payload)는 SQLite·Qdrant 만 쓴다.
GPU_JOBS: set[str] = {
    *PIPELINE_DEFS,
    "translate",
    "caption-posters",
    "embed",
    "embed-clip",
    "extract-faces",
    "cluster-faces",
    "ocr-posters",
}

# 실행 중·완료 작업 상태 (메모리 전용 — 재시작 시 초기화)
running_jobs: dict[str, dict[str, Any]] = {}

# 파이프라인별 현재 실행 중인 단계 서브프로세스 (일시정지 시 terminate 용 — JSON 직렬화 대상 아님)
_pipeline_procs: dict[str, subprocess.Popen] = {}


def _kick_services() -> None:
    """SSE services 스트림에 즉시 재샘플을 요청한다(작업 상태 전이 시).

    admin_events 가 이 모듈을 import 하므로 순환 방지를 위해 지연 import.
    executor 스레드에서도 안전(call_soon_threadsafe).
    """
    try:
        from apps.api.routers.admin_events import kick_services_threadsafe

        kick_services_threadsafe()
    except Exception:
        pass


def running_pipeline() -> str | None:
    """실행 중인 파이프라인 이름. 없으면 None."""
    for pj in PIPELINE_DEFS:
        info = running_jobs.get(pj)
        if info and info.get("status") == "running":
            return pj
    return None


def start(job: str) -> dict[str, Any]:
    """인덱서 잡을 서브프로세스로 띄우고 시작 응답을 돌려준다. 이벤트 루프에서 불러야 한다.

    실행해도 되는 상태인지는 부르는 쪽이 먼저 확인한다.
    """
    # 파이프라인(refresh/rebuild): 단계별 서브프로세스로 실행하며 진행상황을 추적
    if job in PIPELINE_DEFS:
        running_jobs[job] = {
            "status": "running",
            "started_at": time.time(),
            "current": 0,
            "pause_requested": False,
            "paused_step": None,
            "steps": [{"step": s, "args": a, "status": "pending"} for s, a in PIPELINE_DEFS[job]],
        }
        asyncio.get_running_loop().run_in_executor(None, _run_pipeline_sync, job, 0)
        _kick_services()
        return {"status": "started", "job": job, "pipeline": True}

    # 단일 작업
    # Windows 디버거 환경에서 asyncio.create_subprocess_exec가 NotImplementedError를
    # 발생시킬 수 있으므로 subprocess.Popen 사용
    proc = subprocess.Popen(
        [VENV_PYTHON, "-m", "packages.indexer.cli", job],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=str(REPO_ROOT),
    )
    running_jobs[job] = {
        "status": "running",
        "pid": proc.pid,
        "started_at": time.time(),
    }
    asyncio.get_running_loop().run_in_executor(None, _wait_job_sync, job, proc)
    _kick_services()
    return {"status": "started", "job": job, "pid": proc.pid}


def pause(job: str) -> None:
    """실행 중인 파이프라인에 일시정지를 요청하고 현재 단계 서브프로세스를 끝낸다."""
    running_jobs[job]["pause_requested"] = True
    proc = _pipeline_procs.get(job)
    if proc and proc.poll() is None:
        try:
            proc.terminate()  # Windows: TerminateProcess. 미커밋분만 롤백(WAL) → 안전.
        except Exception as e:
            log.warning("pause terminate failed: %s", e)
    _kick_services()


def resume(job: str) -> int:
    """일시정지된 파이프라인을 멈춘 단계부터 다시 돌리고 그 단계 번호를 돌려준다. 이벤트 루프에서 불러야 한다."""
    info = running_jobs[job]
    start_step = int(info.get("paused_step") or 0)
    info["status"] = "running"
    info["pause_requested"] = False
    for st in info["steps"][start_step:]:
        st["status"] = "pending"
    asyncio.get_running_loop().run_in_executor(None, _run_pipeline_sync, job, start_step)
    _kick_services()
    return start_step


def _wait_job_sync(job: str, proc: subprocess.Popen) -> None:
    """서브프로세스 완료를 동기적으로 기다리고 결과를 running_jobs에 기록한다."""
    try:
        stdout, stderr = proc.communicate()
        running_jobs[job].update(
            {
                "status": "done" if proc.returncode == 0 else "failed",
                "returncode": proc.returncode,
                "stdout": stdout.decode("utf-8", errors="replace")[-4000:],
                "stderr": stderr.decode("utf-8", errors="replace")[-4000:],
                "finished_at": time.time(),
            }
        )
    except Exception as e:
        running_jobs[job].update({"status": "error", "error": str(e)})
    _kick_services()


def _mark_paused(job: str, step_idx: int) -> None:
    """파이프라인을 일시정지 상태로 표시. 재개 시 step_idx 부터 재실행(증분).

    데이터 유효성: 각 단계가 WAL + 증분(완료분 commit)이라, 단계를 중단해도 손상 없이
    이미 처리된 항목은 보존되고 재개 시 skip 된다. step_idx 단계는 멱등이라 재실행 안전.
    """
    info = running_jobs.get(job)
    if not info:
        return
    info["status"] = "paused"
    info["paused_step"] = step_idx
    info["pause_requested"] = False
    info["paused_at"] = time.time()
    _pipeline_procs.pop(job, None)
    _kick_services()


def _run_pipeline_sync(job: str, start_step: int = 0) -> None:
    """파이프라인 단계를 start_step 부터 순차 실행하며 진행상황을 갱신한다.

    각 단계는 별도 서브프로세스(`cli <step>`)로 실행. 상태: pending -> running ->
    done/failed. 실패 시 중단. 일시정지 요청(pause_requested) 시:
      - 단계 시작 전이면 그 단계를 안 띄우고 paused (재개 시 그 단계부터).
      - 단계 실행 중이면 서브프로세스를 terminate() 하고(pause), 종료 후
        해당 단계를 paused 로 두어 재개 시 재실행(증분이라 중복 처리 없음).
    """
    info = running_jobs[job]
    steps = info["steps"]
    for i in range(start_step, len(steps)):
        st = steps[i]
        # 단계 시작 전 일시정지 확인 (직전 단계 사이의 깨끗한 체크포인트)
        if info.get("pause_requested"):
            _mark_paused(job, i)
            return
        info["current"] = i
        st["status"] = "running"
        st["started_at"] = time.time()
        st.pop("finished_at", None)
        _kick_services()  # 단계 시작을 SSE 로 즉시 반영
        try:
            proc = subprocess.Popen(
                [VENV_PYTHON, "-m", "packages.indexer.cli", st["step"], *st["args"]],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                cwd=str(REPO_ROOT),
            )
            _pipeline_procs[job] = proc
            out, err = proc.communicate()
            _pipeline_procs.pop(job, None)
            st["finished_at"] = time.time()
            st["returncode"] = proc.returncode
            st["stdout"] = out.decode("utf-8", errors="replace")[-2000:]
            # 일시정지 요청으로 terminate 되어 빠져나온 경우 → 이 단계를 paused 로, 재개 시 재실행
            if info.get("pause_requested"):
                st["status"] = "paused"
                _mark_paused(job, i)
                return
            if proc.returncode == 0:
                st["status"] = "done"
                _kick_services()  # 단계 완료를 SSE 로 즉시 반영
            else:
                st["status"] = "failed"
                st["stderr"] = err.decode("utf-8", errors="replace")[-2000:]
                info["status"] = "failed"
                info["finished_at"] = time.time()
                _kick_services()
                return
        except Exception as e:
            _pipeline_procs.pop(job, None)
            st["status"] = "error"
            info["status"] = "error"
            info["error"] = str(e)
            info["finished_at"] = time.time()
            _kick_services()
            return
    info["status"] = "done"
    info["paused_step"] = None
    info["finished_at"] = time.time()
    _kick_services()
