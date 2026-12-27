"""정보 파일 저장소 `InfoSource`."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from packages.library.errors import HttpError
from packages.library.info_source import InfoSource

_ITEMS = [{"id": "a", "v": 1}, {"id": "b", "v": 2}]


def _open(path: Path, items: list[dict[str, Any]] | None = None) -> InfoSource[Any, str]:
    """임시 파일에 연결된 저장소를 만들고 읽는다."""
    path.write_text(json.dumps(_ITEMS if items is None else items), encoding="utf-8")
    source: InfoSource[Any, str] = InfoSource(path, "id", lambda key: {"id": key, "v": 0})
    source.load()
    return source


def test_changes_are_indexed_and_saved(tmp_path: Path) -> None:
    folder = tmp_path / "items"
    folder.mkdir()
    source = _open(folder / "item.json")
    source.create({"id": "c", "v": 3})
    source.get_or_new("d")
    source.update({"id": "b", "v": 20})
    source.delete("a")

    assert source.find("a") is None
    assert source.get("b")["v"] == 20
    assert source.get("b") is source.all()[0]
    saved = json.loads(source.path.read_text(encoding="utf-8"))
    assert saved == source.all()
    assert [(i["id"], i["v"]) for i in saved] == [("b", 20), ("c", 3), ("d", 0)]
    assert [p.name for p in folder.iterdir()] == ["item.json"]


def test_duplicated_key_returns_first(tmp_path: Path) -> None:
    source = _open(tmp_path / "item.json", [{"id": "a", "v": 1}, {"id": "a", "v": 2}])
    assert source.get("a")["v"] == 1
    source.delete("a")
    assert source.get("a")["v"] == 2


def test_reload_follows_file(tmp_path: Path) -> None:
    source = _open(tmp_path / "item.json")
    source.path.write_text('[{"id": "z", "v": 9}]', encoding="utf-8")
    source.load()
    assert source.find("a") is None
    assert source.get("z")["v"] == 9
    source.path.unlink()
    source.load()
    assert source.find("z") is None


def test_missing_and_duplicated(tmp_path: Path) -> None:
    source = _open(tmp_path / "item.json")
    for status, call in (
        (404, lambda: source.get("x")),
        (404, lambda: source.update({"id": "x", "v": 0})),
        (404, lambda: source.delete("x")),
        (409, lambda: source.create({"id": "a", "v": 0})),
    ):
        with pytest.raises(HttpError) as error:
            call()
        assert error.value.status == status
