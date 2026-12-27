"""라이브러리 테스트 공용 — 설정을 임시 폴더로 바꿔 실제 파일을 건드리지 못하게 한다."""

from __future__ import annotations

import copy
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from packages.library import flay_source, history, info_source, settings
from packages.settings import load_config

_FOLDERS = {
    "archivePath": "archive", "storagePath": "storage", "coverPath": "cover", "queuePath": "queue",
    "candidatePath": "candidate", "subtitlesPath": "subtitles", "infoPath": "info",
    "backupPath": "backup", "attachPath": "attach",
}  # fmt: skip
_FOLDER_LISTS = {"stagePaths": "stage", "todayisPaths": "todayis", "imagePaths": "images"}


def _clear() -> None:
    for store in (flay_source.instance, flay_source.archive):
        store.flays = {}
        store.loaded = True
    info_source.load_all()
    history.load()


@pytest.fixture(autouse=True)
def library(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[dict[str, Any]]:
    """설정의 모든 경로를 `tmp_path` 아래로 바꾸고 쓰기를 허용한다.

    Returns:
        바꾼 `library` 설정 — 테스트에서 값을 고치면 바로 반영된다.
    """
    config = copy.deepcopy(load_config()["library"])
    config["writable"] = True
    config["data_dir"] = str(tmp_path / "data")
    flay = config["flay"]
    for key, name in _FOLDERS.items():
        (tmp_path / name).mkdir()
        flay[key] = str(tmp_path / name)
    for key, name in _FOLDER_LISTS.items():
        (tmp_path / name).mkdir()
        flay[key] = [str(tmp_path / name)]
    flay["recyclebin"] = str(tmp_path / "bin")
    for key in ("playerApp", "editorApp", "paintApp"):
        flay[key] = str(tmp_path / "no-such-app.exe")
    flay["backup"]["scriptPath"] = str(tmp_path / "no-such-script.ps1")
    monkeypatch.setattr(settings, "library_config", lambda: config)
    _clear()
    yield config
    _clear()
