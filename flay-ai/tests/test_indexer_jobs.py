"""인덱서 잡(단일 작업·파이프라인)의 시작·진행·일시정지·재개·실패 테스트.

단계 프로세스와 GPU 검사는 가짜로 바꾼다 — 실제 인덱서·DB·GPU 를 쓰지 않는다.
"""

from __future__ import annotations

import subprocess
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.api import indexer_jobs as jobs
from apps.api.routers import _gpu, admin


class FakeProc:
    """subprocess.Popen 대신 쓰는 가짜 인덱서 프로세스 — finish() 를 부르면 끝난다."""

    def __init__(self, cmd: list[str]) -> None:
        """실행 명령을 기억한다."""
        self.cmd = cmd
        self.pid = 4321
        self.returncode: int | None = None
        self.terminated = False
        self._out = (b"", b"")
        self._ended = threading.Event()

    def poll(self) -> int | None:
        """끝났으면 종료 코드, 아니면 None."""
        return self.returncode

    def communicate(self) -> tuple[bytes, bytes]:
        """끝날 때까지 기다려 출력을 돌려준다."""
        assert self._ended.wait(10)
        return self._out

    def terminate(self) -> None:
        """강제 종료 — 실패 코드로 끝난다."""
        self.terminated = True
        self.finish(1)

    def finish(self, code: int = 0, out: str = "", err: str = "") -> None:
        """종료 코드·출력을 정하고 기다리는 쪽을 깨운다."""
        if self.returncode is None:
            self._out = (out.encode(), err.encode())
            self.returncode = code
            self._ended.set()


@pytest.fixture
def env(monkeypatch):
    """단계 프로세스를 가짜로 바꾼 클라이언트와 띄운 프로세스 목록. busy 를 채우면 GPU 가 막힌 것으로 본다."""
    state = SimpleNamespace(client=None, procs=[], busy=None, gpu_calls=[], popen_error=None)

    def popen(cmd: list[str], **_: Any) -> FakeProc:
        if state.popen_error:
            raise state.popen_error
        state.procs.append(FakeProc(cmd))
        return state.procs[-1]

    def gpu_busy(*keep: str) -> str | None:
        state.gpu_calls.append(keep)
        return state.busy

    monkeypatch.setattr(jobs, "subprocess", SimpleNamespace(Popen=popen, PIPE=subprocess.PIPE))
    # 상태·정의는 여러 모듈이 같은 dict 를 가져다 쓰므로 바꿔 끼우지 않고 내용만 바꾼다
    monkeypatch.setitem(jobs.PIPELINE_DEFS, "refresh", [("load", []), ("embed", []), ("fts", [])])
    monkeypatch.setitem(jobs.PIPELINE_DEFS, "rebuild", [("load", ["--rebuild"])])
    jobs.running_jobs.clear()
    monkeypatch.setattr(admin, "gpu_busy", gpu_busy)
    # 관리자 라우터만 붙인 앱이라 기동·종료 절차가 없다. 한 루프를 계속 쓰도록 `with` 로 연다
    # (요청마다 새 루프면 잡이 끝날 때까지 응답이 돌아오지 않는다)
    app = FastAPI()
    app.include_router(admin.router)
    with TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000)) as client:
        state.client = client
        yield state
        for info in list(jobs.running_jobs.values()):
            info["pause_requested"] = True  # 남은 단계를 더 띄우지 않게
        for proc in state.procs:
            proc.finish(0)
        _until(lambda: all(i["status"] != "running" for i in jobs.running_jobs.values()))
    jobs.running_jobs.clear()


def _until(check: Callable[[], Any]) -> None:
    """다른 스레드의 진행을 잠시 기다린다."""
    for _ in range(500):
        if check():
            return
        time.sleep(0.01)
    raise AssertionError("기다리던 상태가 되지 않았다")


def _job(env, job: str) -> dict[str, Any]:
    """목록 응답에서 잡 하나의 상태."""
    return env.client.get("/api/admin/jobs").json()["jobs"][job]


def _until_status(env, job: str, status: str) -> dict[str, Any]:
    """잡이 그 상태가 될 때까지 기다려 상태를 돌려준다."""
    _until(lambda: _job(env, job)["status"] == status)
    return _job(env, job)


def _post(env, path: str):
    """관리자 잡 경로에 POST."""
    return env.client.post(f"/api/admin/jobs/{path}")


def test_unknown_job_is_rejected(env) -> None:
    """목록에 없는 작업은 400 이고 아무것도 띄우지 않는다."""
    assert _post(env, "nope").status_code == 400
    assert env.procs == []


def test_single_job_runs_and_records_result(env) -> None:
    """단일 작업 — 시작 응답, 도는 중의 재요청, 끝난 뒤의 상태."""
    r = _post(env, "embed")
    assert r.json() == {"status": "started", "job": "embed", "pid": 4321}
    assert env.procs[0].cmd[1:] == ["-m", "packages.indexer.cli", "embed"]
    assert env.procs[0].cmd[0].endswith("python.exe")
    running = _job(env, "embed")
    assert set(running) == {"status", "pid", "started_at"}
    assert running["status"] == "running"

    again = _post(env, "embed")
    assert again.json() == {"status": "already_running", "job": "embed", "pid": 4321}
    assert len(env.procs) == 1

    env.procs[0].finish(0, out="끝")
    done = _until_status(env, "embed", "done")
    assert (done["returncode"], done["stdout"], done["stderr"]) == (0, "끝", "")
    assert done["finished_at"] >= done["started_at"]


def test_single_job_failure_keeps_stderr(env) -> None:
    """단일 작업이 0 이 아닌 코드로 끝나면 failed 와 오류 출력이 남는다."""
    _post(env, "load")
    env.procs[0].finish(3, err="boom")
    failed = _until_status(env, "load", "failed")
    assert (failed["returncode"], failed["stderr"]) == (3, "boom")


def test_pipeline_runs_steps_in_order(env) -> None:
    """파이프라인은 단계를 하나씩 띄우고 단계별 상태를 갱신한다."""
    r = _post(env, "refresh")
    assert r.json() == {"status": "started", "job": "refresh", "pipeline": True}
    for i, step in enumerate(("load", "embed", "fts")):
        _until(lambda n=i + 1: len(env.procs) == n)
        assert env.procs[i].cmd[3:] == [step]
        info = _job(env, "refresh")
        assert (info["status"], info["current"]) == ("running", i)
        assert [s["status"] for s in info["steps"]] == ["done"] * i + ["running"] + ["pending"] * (2 - i)
        env.procs[i].finish(0, out=f"out {step}")
    done = _until_status(env, "refresh", "done")
    assert [s["stdout"] for s in done["steps"]] == ["out load", "out embed", "out fts"]
    assert done["paused_step"] is None


def test_pipeline_step_arguments(env) -> None:
    """전체 재구축은 단계에 정의된 인자를 붙여 띄운다."""
    _post(env, "rebuild")
    _until(lambda: env.procs)
    assert env.procs[0].cmd[3:] == ["load", "--rebuild"]


def test_only_one_pipeline_at_a_time(env) -> None:
    """다른 파이프라인이 돌면 409, 같은 파이프라인이면 already_running."""
    _post(env, "refresh")
    r = _post(env, "rebuild")
    assert r.status_code == 409
    assert r.json()["detail"] == "이미 'refresh' 파이프라인이 실행 중입니다. 완료 후 다시 시도하세요."
    assert _post(env, "refresh").json() == {"status": "already_running", "job": "refresh", "pid": None}


def test_pipeline_stops_at_failed_step(env) -> None:
    """단계가 실패하면 뒤 단계를 띄우지 않고 파이프라인도 failed."""
    _post(env, "refresh")
    _until(lambda: env.procs)
    env.procs[0].finish(1, err="bad")
    info = _until_status(env, "refresh", "failed")
    assert [s["status"] for s in info["steps"]] == ["failed", "pending", "pending"]
    assert info["steps"][0]["stderr"] == "bad"
    assert "finished_at" in info
    assert len(env.procs) == 1


def test_pipeline_spawn_error(env) -> None:
    """단계 프로세스를 띄우지 못하면 error 와 이유가 남는다."""
    env.popen_error = OSError("no exe")
    _post(env, "refresh")
    info = _until_status(env, "refresh", "error")
    assert (info["steps"][0]["status"], info["error"]) == ("error", "no exe")


def test_pause_and_resume(env) -> None:
    """일시정지는 도는 단계를 끝내고, 재개는 그 단계부터 다시 돈다."""
    _post(env, "refresh")
    _until(lambda: env.procs)
    env.procs[0].finish(0)
    _until(lambda: len(env.procs) == 2)
    # 프로세스를 띄운 직후 일시정지 대상으로 등록된다
    _until(lambda: jobs._pipeline_procs.get("refresh") is env.procs[1])
    assert _post(env, "refresh/pause").json() == {"status": "pausing", "job": "refresh"}
    assert env.procs[1].terminated
    paused = _until_status(env, "refresh", "paused")
    assert (paused["paused_step"], paused["pause_requested"]) == (1, False)
    assert [s["status"] for s in paused["steps"]] == ["done", "paused", "pending"]

    r = _post(env, "refresh/resume")
    assert r.json() == {"status": "resumed", "job": "refresh", "from_step": 1}
    for i in (2, 3):
        _until(lambda n=i + 1: len(env.procs) == n)
        env.procs[i].finish(0)
    _until_status(env, "refresh", "done")
    assert [p.cmd[3] for p in env.procs] == ["load", "embed", "embed", "fts"]


def test_pause_and_resume_need_the_right_state(env) -> None:
    """파이프라인이 아니면 400, 상태가 맞지 않으면 409."""
    assert _post(env, "embed/pause").status_code == 400
    assert _post(env, "embed/resume").status_code == 400
    assert _post(env, "refresh/pause").status_code == 409
    assert _post(env, "refresh/resume").status_code == 409


def test_resume_waits_for_the_other_pipeline(env) -> None:
    """멈춰 둔 사이 다른 파이프라인이 돌고 있으면 재개하지 않는다."""
    _post(env, "refresh")
    _until(lambda: "refresh" in jobs._pipeline_procs)
    _post(env, "refresh/pause")
    _until_status(env, "refresh", "paused")
    _post(env, "rebuild")
    r = _post(env, "refresh/resume")
    assert (r.status_code, r.json()["detail"]) == (409, "이미 'rebuild' 파이프라인이 실행 중입니다.")
    assert _job(env, "refresh")["status"] == "paused"


def test_only_local_clients(env) -> None:
    """로컬이 아닌 주소의 요청은 403."""
    remote = TestClient(env.client.app, base_url="http://localhost", client=("192.168.0.9", 50000))
    r = remote.post("/api/admin/jobs/load")
    assert (r.status_code, r.json()["detail"]) == (403, "admin endpoints are localhost-only")
    assert env.procs == []


@pytest.mark.parametrize("job", ["refresh", "embed", "cluster-faces"])
def test_gpu_job_is_blocked_while_gpu_is_busy(env, job: str) -> None:
    """다른 GPU 잡이 돌면 GPU 를 쓰는 인덱서 잡은 그 사유로 409 — 모델은 내리지 않고 확인만 한다."""
    env.busy = "화질 개선 잡 x 실행 중 — 완료 후 시도하세요."
    r = _post(env, job)
    assert (r.status_code, r.json()["detail"]) == (409, env.busy)
    assert env.gpu_calls == [_gpu.MODELS]
    assert env.procs == []
    assert job not in jobs.running_jobs


@pytest.mark.parametrize("job", ["load", "fts", "all", "sync-payload"])
def test_job_without_gpu_is_not_blocked(env, job: str) -> None:
    """GPU 를 쓰지 않는 단일 작업은 GPU 를 확인하지 않고 시작한다."""
    env.busy = "바쁨"
    assert _post(env, job).json()["status"] == "started"
    assert env.gpu_calls == []


def test_resume_is_blocked_while_gpu_is_busy(env) -> None:
    """재개도 GPU 가 비어 있을 때만 — 막히면 일시정지 상태가 그대로다."""
    _post(env, "refresh")
    _until(lambda: "refresh" in jobs._pipeline_procs)
    _post(env, "refresh/pause")
    _until_status(env, "refresh", "paused")
    env.busy = "바쁨"
    r = _post(env, "refresh/resume")
    assert (r.status_code, r.json()["detail"]) == (409, "바쁨")
    assert _job(env, "refresh")["status"] == "paused"
    env.busy = None
    assert _post(env, "refresh/resume").json()["status"] == "resumed"


def test_double_click_starts_one_process(env, monkeypatch) -> None:
    """GPU 를 확인하는 사이 같은 시작 요청이 또 와도 프로세스는 하나만 뜬다."""

    def slow(*_: str) -> None:
        time.sleep(0.1)

    monkeypatch.setattr(admin, "gpu_busy", slow)
    with ThreadPoolExecutor(2) as pool:
        got = sorted(r.json()["status"] for r in pool.map(lambda _: _post(env, "embed"), range(2)))
    assert got == ["already_running", "started"]
    assert len(env.procs) == 1


def test_every_job_is_known(env) -> None:
    """GPU 잡과 파이프라인 단계는 모두 허용된 작업이다."""
    assert jobs.GPU_JOBS <= jobs.ALLOWED_JOBS
    assert {step for steps in jobs.PIPELINE_DEFS.values() for step, _ in steps} <= jobs.ALLOWED_JOBS
