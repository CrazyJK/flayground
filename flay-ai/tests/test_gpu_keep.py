"""apps/api/routers/_gpu.py — 화면이 쓰는 모델만 GPU 에 남기기."""

from __future__ import annotations

from apps.api.routers import _gpu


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
    from packages.photo import edit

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
