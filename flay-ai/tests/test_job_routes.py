"""영상 잡 라우터(화질 개선·안정화·연출) 테스트 — 잡 id 검사, 재시도, 취소.

작업 폴더는 tmp_path 로 바꾸고 워커 프로세스와 GPU 검사는 가짜로 바꾼다(실제 data·GPU 를 쓰지 않는다).
"""

from __future__ import annotations

import subprocess
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.api.routers import _jobs, enhance, showcase, stabilize
from packages.enhancer import job as EJ
from packages.showcase import job as CJ
from packages.stabilizer import job as SJ

ROUTERS = {"enhance": enhance, "stabilize": stabilize, "showcase": showcase}
JOBS = {"enhance": EJ, "stabilize": SJ, "showcase": CJ}
# 주소의 id 자리에 넣을 잘못된 값 — 클라이언트가 점을 미리 접어 버리므로(`jobs/.` = 목록 주소) 인코딩한 것으로 보낸다
BAD_IDS = ("..", "%2E%2E", "%2E", "", "%20", "..%5Cenhance", "nope", "0123456789ABCDEF", "0" * 17)


class FakeProc:
    """subprocess.Popen 대신 쓰는 가짜 워커 — finish() 를 부르면 끝난다."""

    def __init__(self, cmd: list[str]) -> None:
        """실행 명령을 기억한다."""
        self.cmd = cmd
        self.pid = -1
        self.returncode: int | None = None
        self.ended = threading.Event()

    def poll(self) -> int | None:
        """끝났으면 종료 코드, 아니면 None."""
        return self.returncode

    def wait(self) -> int | None:
        """끝날 때까지 기다린다."""
        assert self.ended.wait(10)
        return self.returncode

    def finish(self, code: int) -> None:
        """종료 코드를 정하고 기다리는 쪽을 깨운다."""
        self.returncode = code
        self.ended.set()


@pytest.fixture
def env(tmp_path: Path, monkeypatch):
    """작업 폴더·워커·GPU 검사를 가짜로 바꾼 클라이언트와, 띄운 가짜 워커·강제 종료한 워커 목록."""
    for name, jobs in JOBS.items():
        root = tmp_path / "data" / name
        root.mkdir(parents=True)
        monkeypatch.setattr(jobs, "_work_root", lambda root=root: root)
        monkeypatch.setattr(ROUTERS[name], "gpu_busy", lambda *_: None)
    procs: list[FakeProc] = []
    killed: list[FakeProc] = []

    def popen(cmd: list[str], **_) -> FakeProc:
        procs.append(FakeProc(cmd))
        return procs[-1]

    def kill(proc: FakeProc) -> None:
        killed.append(proc)
        proc.finish(1)

    # _jobs 안에서 보이는 subprocess 만 바꾼다 — 모듈 전체의 Popen 은 그대로 둔다
    monkeypatch.setattr(_jobs, "subprocess", SimpleNamespace(Popen=popen, run=subprocess.run))
    monkeypatch.setattr(_jobs, "kill_tree", kill)
    # apps.api.main 의 앱은 쓰지 않는다 — `with` 로 열면 기동 절차가 실제 DB·편집 엔진·얼굴 모델을 건드린다
    app = FastAPI()
    for router in ROUTERS.values():
        app.include_router(router.router)
    client = TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000))
    yield SimpleNamespace(client=client, procs=procs, killed=killed, root=tmp_path)
    for proc in procs:
        proc.finish(0)


def _new(name: str) -> str:
    """원본 파일까지 있는 잡을 하나 만들고 id 를 돌려준다."""
    jobs = JOBS[name]
    job_id = jobs.new_job("background", "smooth") if name == "stabilize" else jobs.new_job({})
    jobs.input_path(job_id).write_bytes(b"video")
    return job_id


def _wait_threads(workers: _jobs.Workers, job_id: str) -> None:
    """종료 감시가 끝나 워커 목록에서 빠질 때까지 잠시 기다린다."""
    pause = threading.Event()
    for _ in range(200):
        if job_id not in workers._procs:
            return
        pause.wait(0.01)
    raise AssertionError("종료 감시가 걸리지 않았다")


@pytest.mark.parametrize("name", ROUTERS)
@pytest.mark.parametrize("bad", BAD_IDS)
def test_bad_job_id_is_rejected(env, name: str, bad: str) -> None:
    """잡 id 형식이 아니면 어떤 경로도 성공하지 않고, 아무 파일도 지워지지 않는다."""
    _new(name)
    (env.root / "keep.txt").write_text("x")
    (env.root / "data" / name / "status.json").write_text('{"status": "failed"}')
    before = sorted(env.root.rglob("*"))
    base = f"/api/{name}/jobs/{bad}"
    calls = [("GET", base), ("DELETE", base), ("GET", f"{base}/events"),
             ("GET", f"{base}/result"), ("GET", f"{base}/result?variant=original"),
             ("POST", f"{base}/cancel")]
    if name != "stabilize":  # 안정화에는 재시도 경로가 없다
        calls.append(("POST", f"{base}/retry"))
    for method, url in calls:
        r = env.client.request(method, url, follow_redirects=False)
        if bad == "":
            # id 가 비면 핸들러에 닿기 전에 라우팅에서 갈린다(목록 주소로 돌리거나 없는 경로)
            assert r.status_code in (307, 404, 405), (method, url)
        else:
            assert r.status_code == 404, (method, url)
    assert sorted(env.root.rglob("*")) == before
    assert env.procs == []


@pytest.mark.parametrize("name", ROUTERS)
def test_delete_removes_only_that_job(env, name: str) -> None:
    """올바른 id 는 그 잡의 폴더만 지운다."""
    gone, kept = _new(name), _new(name)
    assert env.client.delete(f"/api/{name}/jobs/{gone}").status_code == 200
    assert not JOBS[name].job_path(gone).exists()
    assert JOBS[name].input_path(kept).exists()


@pytest.mark.parametrize("name", ("enhance", "showcase"))
def test_retry_spawns_worker_and_watches_exit(env, name: str) -> None:
    """재시도가 200 이고, 워커가 비정상 종료하면 감시가 잡을 failed 로 바꾼다."""
    jobs = JOBS[name]
    job_id = _new(name)
    jobs.set_status(job_id, status="failed", error="앞선 실패")
    with env.client:  # 요청이 끝나도 이벤트 루프가 살아 있게 한다(감시 스레드가 돈다)
        r = env.client.post(f"/api/{name}/jobs/{job_id}/retry")
        assert r.status_code == 200
        assert r.json() == {"job_id": job_id, "status": "queued"}
        assert len(env.procs) == 1
        assert env.procs[0].cmd[-2:] == ["run", job_id]
        jobs.set_status(job_id, status="running")
        env.procs[0].finish(3)
        _wait_threads(ROUTERS[name]._workers, job_id)
    st = jobs.get_status(job_id)
    assert st["status"] == "failed"
    assert "exit 3" in st["error"]


@pytest.mark.parametrize("name", ROUTERS)
@pytest.mark.parametrize("status", ("done", "failed", "canceled"))
def test_cancel_keeps_finished_job(env, name: str, status: str) -> None:
    """끝난 잡의 취소는 상태를 바꾸지 않고 지금 상태를 돌려준다."""
    jobs = JOBS[name]
    job_id = _new(name)
    before = jobs.set_status(job_id, status=status)
    r = env.client.post(f"/api/{name}/jobs/{job_id}/cancel")
    assert r.status_code == 200
    assert r.json() == {"status": status, "job_id": job_id}
    assert jobs.get_status(job_id) == before


@pytest.mark.parametrize("name", ROUTERS)
@pytest.mark.parametrize("status", ("queued", "running"))
def test_cancel_active_job(env, name: str, status: str) -> None:
    """대기·실행 중인 잡은 canceled 가 된다."""
    job_id = _new(name)
    JOBS[name].set_status(job_id, status=status)
    r = env.client.post(f"/api/{name}/jobs/{job_id}/cancel")
    assert r.json() == {"status": "canceled", "job_id": job_id}
    assert JOBS[name].get_status(job_id)["status"] == "canceled"


def test_cancel_finished_showcase_releases_stuck_subjob(env) -> None:
    """끝난 연출 잡이라도 running 으로 남은 서브 잡은 취소로 풀린다(남으면 GPU 잡이 계속 막힌다)."""
    sub = _new("stabilize")
    SJ.set_status(sub, status="running")
    job_id = _new("showcase")
    CJ.set_status(job_id, status="failed", stab_job=sub)
    env.client.post(f"/api/showcase/jobs/{job_id}/cancel")
    assert CJ.get_status(job_id)["status"] == "failed"
    assert SJ.get_status(sub)["status"] == "canceled"


@pytest.mark.parametrize("name", ROUTERS)
def test_create_job_saves_upload_and_spawns(env, monkeypatch, name: str) -> None:
    """업로드가 원본 파일로 저장되고 워커가 한 번 뜬다."""
    if name != "stabilize":
        monkeypatch.setattr(ROUTERS[name], "quick_duration", lambda *_: 5.0)
    with env.client:
        r = env.client.post(f"/api/{name}/jobs", files={"file": ("a.mp4", b"movie", "video/mp4")})
        assert r.status_code == 200, r.text
        job_id = r.json()["job_id"]
        assert JOBS[name].input_path(job_id).read_bytes() == b"movie"
        assert [p.cmd[-1] for p in env.procs] == [job_id]
        env.procs[0].finish(0)
        _wait_threads(ROUTERS[name]._workers, job_id)
