"""화질 개선 잡 모델 — 잡 디렉토리 + status.json(단일 진실 소스).

읽기·쓰기·목록·정리는 공용 저장소(packages/jobstore.py)가 하고, 여기는 설정과 잡 스키마만 둔다.

레이아웃: {work_dir}/{job_id}/ ── in.mp4, frames_*/, logs/, out.mp4, status.json
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from packages.jobstore import JobStore, new_job_id
from packages.settings import repo_path

from .config import enhance_config


def _work_root() -> Path:
    """잡 작업 폴더(없으면 만든다)."""
    p = repo_path(enhance_config()["work_dir"])
    p.mkdir(parents=True, exist_ok=True)
    return p


_store = JobStore(
    lambda: _work_root(),  # 테스트가 _work_root 를 바꿔치기할 수 있게 부를 때 찾는다
    lambda: float(enhance_config().get("retain_hours", 72) or 0),
)
job_path = _store.job_path
status_path = _store.status_path
input_path = _store.input_path
get_status = _store.get_status
set_status = _store.set_status
list_jobs = _store.list_jobs
cleanup_old_jobs = _store.cleanup_old_jobs
_write = _store.write


def new_job(params: dict[str, Any]) -> str:
    """새 잡 생성(queued). 16자리 hex 잡 id 를 돌려준다."""
    job_id = new_job_id()
    now = time.time()
    _write(job_id, {
        "job_id": job_id, "status": "queued", "params": params,
        "stage": None, "progress": 0,
        "created_at": now, "updated_at": now,
        "input": None, "plan": None, "outputs": [], "error": None, "note": None,
    })
    return job_id
