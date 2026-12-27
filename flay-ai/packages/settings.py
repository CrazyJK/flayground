"""config.yaml 로더 (전체 프로젝트 공용)."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml

# repo root = packages/.. 의 부모
REPO_ROOT = Path(__file__).resolve().parent.parent
# 워커 서브프로세스를 띄울 때 쓰는 가상환경 파이썬(PATH 의 python 은 쓰지 않는다)
VENV_PYTHON = str(REPO_ROOT / ".venv" / "Scripts" / "python.exe")


@lru_cache(maxsize=1)
def load_config(path: str | Path | None = None) -> dict[str, Any]:
    """config.yaml 을 dict로 반환. 파일이 없으면 FileNotFoundError."""
    cfg_path = Path(path) if path else REPO_ROOT / "config.yaml"
    if not cfg_path.exists():
        raise FileNotFoundError(f"config not found: {cfg_path}")
    with cfg_path.open("r", encoding="utf-8") as f:
        return yaml.safe_load(f)


def repo_path(relative: str) -> Path:
    """repo 루트 기준 절대 경로. `data/` 로 시작하면 config.yaml 의 `data_root` 아래 경로."""
    parts = Path(relative).parts
    if parts[:1] == ("data",):
        return Path(load_config()["data_root"], *parts[1:]).resolve()
    return (REPO_ROOT / relative).resolve()
