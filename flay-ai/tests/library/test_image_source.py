"""이미지 목록 — 적재, 번호, 삭제, 폴더 감시."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from packages.library import image_source
from packages.library.errors import HttpError


@pytest.fixture(autouse=True)
def _reset() -> Iterator[None]:
    image_source._images = []
    image_source._changed = False
    yield
    image_source._images = []
    image_source._changed = False


def _folder(library: dict[str, Any]) -> Path:
    return Path(library["flay"]["imagePaths"][0])


async def test_load(library: dict[str, Any]) -> None:
    folder = _folder(library)
    (folder / "sub").mkdir()
    (folder / "a.JPG").write_bytes(b"aa")
    (folder / "sub" / "b.webp").write_bytes(b"b")
    (folder / "note.txt").write_bytes(b"x")
    library["flay"]["imagePaths"].append(str(folder / "no-such-folder"))
    await image_source.load()
    images = image_source.all_images()
    assert [(i["idx"], i["name"], i["length"]) for i in images] == [(0, "a", 2), (1, "b", 1)]
    assert images[1]["path"] == str(folder / "sub")
    assert images[1]["file"] == str(folder / "sub" / "b.webp")
    assert images[0]["modified"] > 0


async def test_invalid_idx_keeps_list(library: dict[str, Any]) -> None:
    folder = _folder(library)
    (folder / "a.jpg").write_bytes(b"a")
    (folder / "b.jpg").write_bytes(b"b")
    await image_source.load()
    for idx in (None, -1, 2):
        with pytest.raises(HttpError):
            image_source.get(idx)
        with pytest.raises(HttpError):
            image_source.delete(idx)
    assert len(image_source.all_images()) == 2
    assert len(list(folder.iterdir())) == 2


async def test_delete_renumbers(library: dict[str, Any]) -> None:
    folder = _folder(library)
    for name in ("a", "b", "c"):
        (folder / f"{name}.jpg").write_bytes(b"x")
    await image_source.load()
    image_source.delete(1)
    assert [(i["idx"], i["name"]) for i in image_source.all_images()] == [(0, "a"), (1, "c")]
    assert not (folder / "b.jpg").exists()


async def test_delete_read_only(library: dict[str, Any]) -> None:
    (_folder(library) / "a.jpg").write_bytes(b"a")
    await image_source.load()
    library["writable"] = False
    with pytest.raises(HttpError) as error:
        image_source.delete(0)
    assert error.value.status == 503
    assert (_folder(library) / "a.jpg").exists()


async def test_reload_only_when_changed(library: dict[str, Any]) -> None:
    await image_source.load()
    (_folder(library) / "a.jpg").write_bytes(b"a")
    await image_source.reload_if_changed()
    assert image_source.all_images() == []
    image_source.mark_changed()
    await image_source.reload_if_changed()
    assert len(image_source.all_images()) == 1


async def test_start_watches_and_cancels(
    library: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(image_source, "RELOAD_SECONDS", 0.05)
    library["flay"]["imagePaths"].append(str(_folder(library) / "no-such-folder"))
    task = asyncio.create_task(image_source.start())
    try:
        await asyncio.sleep(0.3)  # 감시가 붙을 때까지
        (_folder(library) / "a.jpg").write_bytes(b"a")
        async with asyncio.timeout(5):
            while not image_source.all_images():
                await asyncio.sleep(0.05)
    finally:
        task.cancel()
    with pytest.raises(asyncio.CancelledError):
        async with asyncio.timeout(3):
            await task
