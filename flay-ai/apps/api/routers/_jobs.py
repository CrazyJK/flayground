"""영상 잡 라우터(enhance·stabilize·showcase) 공용 — 워커 띄우기·종료 감시·강제 종료, 업로드 길이 확인.

라우트 선언과 입력 검증은 각 라우터에 둔다.
"""

from __future__ import annotations

import asyncio
import subprocess
from collections.abc import Callable
from types import ModuleType

from apps.api.routers._gpu import kill_tree
from packages.settings import REPO_ROOT, VENV_PYTHON


class Workers:
    """한 종류의 잡을 실행하는 워커 서브프로세스 모음(취소·삭제할 때 찾아 끝낸다)."""

    def __init__(self, module: str, jobs: ModuleType,
                 on_crash: Callable[[str], None] | None = None) -> None:
        """워커 모음을 만든다.

        Args:
            module: 워커 CLI 모듈 경로(예: "packages.enhancer.cli").
            jobs: 그 패키지의 job 모듈(get_status·set_status 사용).
            on_crash: 워커가 비정상 종료해 잡을 failed 로 바꾼 뒤 잡 id 로 부를 함수.
        """
        self._module = module
        self._jobs = jobs
        self._on_crash = on_crash
        self._procs: dict[str, subprocess.Popen] = {}

    def spawn(self, job_id: str) -> None:
        """잡 워커를 띄우고 종료 감시를 건다. 이벤트 루프에서(async 라우트에서) 불러야 한다."""
        loop = asyncio.get_running_loop()  # 루프 밖이면 워커를 띄우기 전에 실패하게 먼저 부른다
        proc = subprocess.Popen(
            [VENV_PYTHON, "-m", self._module, "run", job_id],
            cwd=str(REPO_ROOT),
        )
        self._procs[job_id] = proc
        loop.run_in_executor(None, self._wait, job_id, proc)

    def kill(self, job_id: str) -> None:
        """잡 워커가 돌고 있으면 그 자식(ffmpeg·ncnn·서브 잡 워커)까지 종료한다."""
        proc = self._procs.get(job_id)
        if proc:
            kill_tree(proc)

    def _wait(self, job_id: str, proc: subprocess.Popen) -> None:
        """워커 종료를 기다려, 잡이 running 으로 남았으면 failed 로 바꾼다(스레드에서 돈다)."""
        proc.wait()
        self._procs.pop(job_id, None)
        st = self._jobs.get_status(job_id)
        if st and st.get("status") == "running":
            self._jobs.set_status(job_id, status="failed",
                                  error=f"워커 비정상 종료(exit {proc.returncode})")
            if self._on_crash:
                self._on_crash(job_id)


def quick_duration(ffprobe: str, path: str) -> float:
    """업로드 직후 길이 검증용 ffprobe (동기·수백 ms — async 라우트에서는 스레드로 부른다).

    Args:
        ffprobe: ffprobe 실행 파일.
        path: 영상 파일 경로.

    Returns:
        영상 길이(초). 읽을 수 없으면 0.
    """
    p = subprocess.run(
        [ffprobe, "-v", "error", "-show_entries", "format=duration",
         "-of", "default=nw=1:nk=1", path],
        capture_output=True, text=True)
    try:
        return float((p.stdout or "0").strip() or 0)
    except ValueError:
        return 0.0
