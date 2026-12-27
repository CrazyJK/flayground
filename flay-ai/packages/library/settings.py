"""config.yaml 의 `library` 절과 쓰기 허용 여부."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from packages.library.errors import HttpError
from packages.settings import load_config, repo_path


def library_config() -> dict[str, Any]:
    """`library` 절 전체(host·port·writable·flay 등)."""
    return load_config()["library"]


def flay_config() -> dict[str, Any]:
    """작품 폴더·외부 프로그램·점수 설정. 키 이름은 `/api/v1/config` 응답과 같다."""
    return library_config()["flay"]


def info_path(filename: str) -> Path:
    """정보 폴더(`infoPath`) 안의 파일 경로."""
    return Path(flay_config()["infoPath"]) / filename


def data_dir() -> Path:
    """이 서버가 직접 만드는 파일(SQLite 등)을 두는 폴더."""
    return repo_path(library_config()["data_dir"])


def is_writable() -> bool:
    """원본(작품 파일·정보 파일·기록)을 바꿔도 되는지."""
    return bool(library_config()["writable"])


def ensure_writable() -> None:
    """읽기 전용이면 503 을 던진다. 원본을 바꾸는 함수는 첫 줄에서 부른다."""
    if not is_writable():
        raise HttpError(503, "읽기 전용 모드입니다 (config.yaml 의 library.writable)")
