"""안정화 잡 모델 — 잡 디렉토리 + status.json(단일 진실 소스).

인덱서의 메모리 전용 _running_jobs 와 달리, 안정화 잡은 길고 다운로드 산출물이 있어
잡당 status.json 을 디스크에 원자적으로 기록한다(API 재시작 후에도 폴링·결과 복구).
읽기·쓰기·목록·정리는 공용 저장소(packages/jobstore.py)가 한다.

레이아웃: {work_dir}/{job_id}/  ── in.mp4, work/, out.mp4, status.json
"""

from __future__ import annotations

import time
from pathlib import Path

from packages.jobstore import JobStore, new_job_id
from packages.settings import repo_path

from .config import stabilize_config


def _work_root() -> Path:
    """잡 작업 폴더(없으면 만든다)."""
    p = repo_path(stabilize_config()["work_dir"])
    p.mkdir(parents=True, exist_ok=True)
    return p


_store = JobStore(
    lambda: _work_root(),  # 테스트가 _work_root 를 바꿔치기할 수 있게 부를 때 찾는다
    lambda: float(stabilize_config().get("retain_hours", 48) or 0),
)
job_path = _store.job_path
status_path = _store.status_path
input_path = _store.input_path
get_status = _store.get_status
set_status = _store.set_status
list_jobs = _store.list_jobs
cleanup_old_jobs = _store.cleanup_old_jobs
_write = _store.write


def new_job(mode: str, strength: str, options: dict | None = None) -> str:
    """새 잡 생성(queued). 16자리 hex 잡 id 를 돌려준다."""
    job_id = new_job_id()
    now = time.time()
    _write(job_id, {
        "job_id": job_id, "status": "queued", "mode": mode, "strength": strength,
        "options": options or {}, "stage": None, "progress": 0,
        "created_at": now, "updated_at": now,
        "input": None, "outputs": [], "error": None, "note": None,
    })
    return job_id
