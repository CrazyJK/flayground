"""정보 저장소 `InfoSource`."""

from __future__ import annotations

from typing import Any

import pytest

from packages.flay import info_db, models
from packages.flay.errors import HttpError
from packages.flay.info_source import InfoSource, load_all


@pytest.fixture
def source() -> InfoSource[Any, str]:
    """a·b 두 항목이 든 저장소."""
    result: InfoSource[Any, str] = InfoSource("studio", models.create_studio)
    result.create({**models.create_studio("a"), "company": "1"})
    result.create({**models.create_studio("b"), "company": "2"})
    return result


def _saved() -> list[Any]:
    return info_db.read_items(info_db.shared(), "studio")


def test_changes_are_indexed_and_saved(source: InfoSource[Any, str]) -> None:
    source.create({**models.create_studio("c"), "company": "3"})
    source.get_or_new("d")
    source.update({**models.create_studio("b"), "company": "20"})
    source.delete("a")

    assert source.find("a") is None
    assert source.get("b")["company"] == "20"
    assert source.get("b") is source.all()[0]
    assert _saved() == source.all()
    assert [(i["name"], i["company"]) for i in _saved()] == [("b", "20"), ("c", "3"), ("d", "")]


def test_reload_follows_db(source: InfoSource[Any, str]) -> None:
    with info_db.transaction() as conn:
        info_db.delete_item(conn, "studio", "a")
        info_db.save_item(conn, "studio", {**models.create_studio("b"), "company": "9"})
    source.load()
    assert source.find("a") is None
    assert source.get("b")["company"] == "9"


def test_missing_and_duplicated(source: InfoSource[Any, str]) -> None:
    for status, call in (
        (404, lambda: source.get("x")),
        (404, lambda: source.update(models.create_studio("x"))),
        (404, lambda: source.delete("x")),
        (409, lambda: source.create(models.create_studio("a"))),
    ):
        with pytest.raises(HttpError) as error:
            call()
        assert error.value.status == status


def test_does_not_start_without_db(config: dict[str, Any]) -> None:
    config["data_dir"] += "-none"
    with pytest.raises(FileNotFoundError, match="info_convert import"):
        load_all()
    assert not info_db.db_path().parent.exists()


def test_nested_transaction_rolls_back_as_one() -> None:
    with pytest.raises(OSError), info_db.transaction() as conn:
        info_db.save_item(conn, "studio", models.create_studio("a"))
        with info_db.transaction() as inner:
            info_db.save_item(inner, "studio", models.create_studio("b"))
        raise OSError
    assert _saved() == []
