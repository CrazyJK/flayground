"""packages/settings.py — 경로 절대화."""

from __future__ import annotations

from pathlib import Path

from packages import settings


def test_repo_path_maps_data_to_data_root(tmp_path, monkeypatch):
    """`data/` 로 시작하는 경로만 data_root 아래로 가고, 나머지는 저장소 기준이거나 절대 경로 그대로다."""
    monkeypatch.setattr(settings, "load_config", lambda: {"data_root": str(tmp_path)})
    assert settings.repo_path("data/sqlite/flay.db") == tmp_path / "sqlite" / "flay.db"
    assert settings.repo_path("data") == tmp_path
    assert settings.repo_path("config.yaml") == settings.REPO_ROOT / "config.yaml"
    assert settings.repo_path("database/x") == settings.REPO_ROOT / "database" / "x"
    assert settings.repo_path(str(tmp_path / "data")) == Path(tmp_path / "data")
