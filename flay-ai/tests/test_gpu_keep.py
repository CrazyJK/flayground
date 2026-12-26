"""apps/api/routers/_gpu.py — 화면이 쓰는 모델만 GPU 에 남기기, 무거운 잡의 동시 실행 막기."""

from __future__ import annotations

import logging
import time

import pytest

from apps.api import indexer_jobs
from apps.api.routers import _gpu
from packages.enhancer import job as EJ
from packages.photo import edit
from packages.showcase import job as CJ
from packages.stabilizer import job as SJ


def _fake(monkeypatch, fail: str = "") -> list[str]:
    """모델마다 가짜 해제 함수를 끼우고, 불린 이름을 담는 목록을 돌려준다."""
    called: list[str] = []

    def make(name: str):
        def release() -> None:
            if name == fail:
                raise RuntimeError("boom")
            called.append(name)

        return release

    monkeypatch.setattr(_gpu, "_releasers", lambda: {name: make(name) for name in _gpu.MODELS})
    return called


def test_models_lists_every_releaser():
    assert tuple(_gpu._releasers()) == _gpu.MODELS


def test_keep_only_releases_the_rest(monkeypatch):
    called = _fake(monkeypatch)
    _gpu.keep_only("engine", "faces")
    assert called == [m for m in _gpu.MODELS if m not in ("engine", "faces")]
    called.clear()
    _gpu.keep_only(*_gpu.MODELS)
    assert called == []


def test_keep_only_goes_on_after_a_failure(monkeypatch):
    called = _fake(monkeypatch, fail="clip")
    _gpu.keep_only()
    assert called == [m for m in _gpu.MODELS if m != "clip"]


def test_idle_engine_is_stopped_but_running_one_is_left(monkeypatch):
    stopped: list[bool] = []
    monkeypatch.setattr(edit, "stop_engine", lambda: stopped.append(True))
    monkeypatch.setattr(edit, "running", lambda: True)
    _gpu._stop_idle_engine()
    assert stopped == []
    monkeypatch.setattr(edit, "running", lambda: False)
    _gpu._stop_idle_engine()
    assert stopped == [True]


def test_loaded_models_are_the_in_process_ones():
    # Ollama 와 편집 엔진은 다른 프로세스 — 이 서버가 올려 두는 모델만 나온다
    assert tuple(_gpu.loaded_models()) == tuple(
        m for m in _gpu.MODELS if m not in ("ollama", "engine")
    )


def test_gpu_stats_shape():
    from apps.api.routers import admin

    out = admin._gpu_stats()
    assert out["engine"] == {"on": False, "running": False, "model": None, "vram": None}
    assert [m["name"] for m in out["api"]["models"]] == list(_gpu.loaded_models())
    if "error" not in out:  # 프로세스별 VRAM 을 읽은 환경 — 많이 쓰는 순으로 온다
        assert out["api"]["vram"] is not None
        vram = [p["vram"] for p in out["processes"]]
        assert vram == sorted(vram, reverse=True)


# --- gpu_busy ----------------------------------------------------


@pytest.fixture
def idle(monkeypatch) -> list[str]:
    """도는 잡이 하나도 없는 상태로 만들고, 내린 모델 이름을 담는 목록을 돌려준다."""
    for jobs in (EJ, SJ, CJ):
        monkeypatch.setattr(jobs, "list_jobs", lambda: [])
    monkeypatch.setattr(edit, "running", lambda: False)
    for job in indexer_jobs.ALLOWED_JOBS:
        monkeypatch.delitem(indexer_jobs.running_jobs, job, raising=False)
    return _fake(monkeypatch)


def _video_job(monkeypatch, jobs, status: str, age: float = 0) -> None:
    """영상 잡 하나가 있는 것으로 만든다(age = 마지막 갱신 뒤 지난 초)."""
    st = {"job_id": "j1", "status": status, "updated_at": time.time() - age}
    monkeypatch.setattr(jobs, "list_jobs", lambda: [st])


def test_gpu_busy_releases_only_when_free(monkeypatch, idle):
    assert _gpu.gpu_busy("faces") is None
    assert idle == [m for m in _gpu.MODELS if m != "faces"]
    idle.clear()
    monkeypatch.setattr(edit, "running", lambda: True)
    assert _gpu.gpu_busy() == "사진 지시 편집 실행 중 — 완료 후 시도하세요."
    assert idle == []


@pytest.mark.parametrize(
    ("jobs", "label"), [(CJ, "연출 클립"), (SJ, "영상 안정화"), (EJ, "화질 개선")]
)
def test_gpu_busy_sees_running_and_fresh_queued_video_jobs(monkeypatch, idle, jobs, label):
    reason = f"{label} 잡 j1 실행 중 — 완료 후 시도하세요."
    _video_job(monkeypatch, jobs, "running", age=9999)
    assert _gpu.gpu_busy() == reason
    _video_job(monkeypatch, jobs, "queued", age=1)
    assert _gpu.gpu_busy() == reason
    # 워커가 뜨지 못하고 남은 queued 와 끝난 잡은 막지 않는다
    _video_job(monkeypatch, jobs, "queued", age=_gpu.QUEUED_GRACE_SECONDS + 1)
    assert _gpu.gpu_busy() is None
    _video_job(monkeypatch, jobs, "done")
    assert _gpu.gpu_busy() is None


@pytest.mark.parametrize(
    ("job", "kind"), [("refresh", "파이프라인"), ("rebuild", "파이프라인"), ("embed", "작업")]
)
def test_gpu_busy_sees_running_indexer_jobs(monkeypatch, idle, job, kind):
    monkeypatch.setitem(indexer_jobs.running_jobs, job, {"status": "running"})
    assert _gpu.gpu_busy() == f"인덱싱 '{job}' {kind} 실행 중 — 완료 후 시도하세요."
    monkeypatch.setitem(indexer_jobs.running_jobs, job, {"status": "paused"})
    assert _gpu.gpu_busy() is None


def test_gpu_busy_ignores_indexer_jobs_without_gpu(monkeypatch, idle):
    monkeypatch.setitem(indexer_jobs.running_jobs, "load", {"status": "running"})
    assert _gpu.gpu_busy() is None


def test_gpu_busy_logs_a_failed_check_and_goes_on(monkeypatch, idle, caplog):
    def boom():
        raise OSError("disk")

    monkeypatch.setattr(CJ, "list_jobs", boom)
    _video_job(monkeypatch, EJ, "running")
    with caplog.at_level(logging.WARNING, logger=_gpu.__name__):
        assert _gpu.gpu_busy() == "화질 개선 잡 j1 실행 중 — 완료 후 시도하세요."
    assert "연출 클립" in caplog.text and "disk" in caplog.text
