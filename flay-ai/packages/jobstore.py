"""영상 잡 공용 저장소 — 잡 디렉토리 + status.json(단일 진실 소스).

화질 개선·안정화·연출 클립의 job.py 가 작업 폴더와 보존 시간만 달리해 함께 쓴다.
잡당 status.json 을 디스크에 원자적으로 기록하므로 API 를 재시작해도 폴링·결과가 이어진다.
잡을 만들 때의 스키마는 각 job.py 의 new_job 이 정한다.

레이아웃: {작업 폴더}/{job_id}/ ── in.mp4, status.json, 그 밖의 산출물
"""

from __future__ import annotations

import json
import re
import shutil
import time
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from packages.jsonfile import write_json_atomic

_JOB_ID = re.compile(r"[0-9a-f]{16}")


def new_job_id() -> str:
    """새 잡 id(16자리 16진수)를 만든다."""
    return uuid.uuid4().hex[:16]


class JobStore:
    """작업 폴더 하나의 잡 저장소."""

    def __init__(self, work_root: Callable[[], Path], retain_hours: Callable[[], float]) -> None:
        """저장소를 만든다. 설정은 쓸 때마다 읽도록 함수로 받는다.

        Args:
            work_root: 작업 폴더 경로를 돌려주는 함수(폴더는 있어야 한다).
            retain_hours: 끝난 잡의 보존 시간(시간 단위)을 돌려주는 함수. 0 이하면 지우지 않는다.
        """
        self._work_root = work_root
        self._retain_hours = retain_hours

    def job_path(self, job_id: str) -> Path:
        """잡 디렉토리 경로.

        Raises:
            ValueError: 잡 id 형식(16자리 16진수)이 아닐 때 — `..` 등으로 작업 폴더를 벗어나지 못하게 한다.
        """
        if not _JOB_ID.fullmatch(job_id):
            raise ValueError(f"잘못된 잡 id: {job_id!r}")
        return self._work_root() / job_id

    def status_path(self, job_id: str) -> Path:
        """status.json 경로. 잡 id 형식이 아니면 ValueError."""
        return self.job_path(job_id) / "status.json"

    def input_path(self, job_id: str) -> Path:
        """업로드 원본 경로. 잡 id 형식이 아니면 ValueError.

        확장자와 무관하게 고정 이름이다(ffmpeg 는 내용으로 포맷을 감지한다).
        """
        return self.job_path(job_id) / "in.mp4"

    def write(self, job_id: str, st: dict[str, Any]) -> None:
        """status.json 전체를 원자적으로 쓴다(잡 디렉토리가 없으면 만든다)."""
        write_json_atomic(self.status_path(job_id), st)

    def get_status(self, job_id: str) -> dict[str, Any] | None:
        """status.json 읽기. 없거나 깨졌거나 잡 id 형식이 아니면 None."""
        try:
            return json.loads(self.status_path(job_id).read_text(encoding="utf-8"))
        except (ValueError, OSError):  # JSONDecodeError 는 ValueError 의 하위
            return None

    def set_status(self, job_id: str, **updates: Any) -> dict[str, Any] | None:
        """status 부분 갱신(updated_at 자동). 갱신한 status, 잡이 없으면 None."""
        st = self.get_status(job_id)
        if st is None:
            return None
        st.update(updates)
        st["updated_at"] = time.time()
        self.write(job_id, st)
        return st

    def list_jobs(self) -> list[dict[str, Any]]:
        """전체 잡 status 목록(최신순)."""
        out = [st for d in self._work_root().iterdir() if (st := self.get_status(d.name))]
        out.sort(key=lambda s: s.get("created_at", 0), reverse=True)
        return out

    def cleanup_old_jobs(self, retain_hours: float | None = None) -> int:
        """보존기간 지난 완료/실패/취소 잡 디렉토리를 삭제한다.

        - 잡이 아닌 디렉토리(_analysis 등)·파일은 건드리지 않는다.
        - 진행 중(queued/running)은 나이와 무관하게 보존.
        best-effort — 디렉토리 잠김 등은 무시.

        Args:
            retain_hours: 보존 시간. None 이면 저장소 설정값, 0 이하면 지우지 않는다.

        Returns:
            삭제한 잡 개수.
        """
        if retain_hours is None:
            retain_hours = self._retain_hours()
        if retain_hours <= 0:
            return 0
        cutoff = time.time() - retain_hours * 3600
        removed = 0
        for d in self._work_root().iterdir():
            st = self.get_status(d.name)
            if st is None or st.get("status") not in ("done", "failed", "canceled"):
                continue
            if st.get("updated_at", 0) < cutoff:
                shutil.rmtree(d, ignore_errors=True)
                removed += 1
        return removed
