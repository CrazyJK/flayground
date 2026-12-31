"""인덱서의 load · history · cleanup 이 원본(정보 DB)을 읽는 부분."""

from __future__ import annotations

import copy
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest

from packages.flay import info_db, models
from packages.flay import settings as flay_settings
from packages.indexer import cleanup, db, history, load_jsons, state
from packages.settings import load_config


@pytest.fixture(autouse=True)
def paths(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """원본·검색용 DB 와 state.json 을 임시 폴더에 둔다."""
    config = copy.deepcopy(load_config())
    config["data"]["db_path"] = str(tmp_path / "flay.db")
    config["data"]["state_path"] = str(tmp_path / "state.json")
    config["flay"]["data_dir"] = str(tmp_path / "flay")
    monkeypatch.setattr(cleanup, "_qdrant", object)  # 실제 Qdrant 에 닿지 않게 한다
    for module in (db, state, flay_settings):
        monkeypatch.setattr(module, "load_config", lambda: config)
    # 설정 키가 틀리면 실제 DB 를 지우게 되므로, 임시 폴더가 아니면 시작하지 않는다
    for path in (db.db_path(), state.state_path(), info_db.db_path()):
        assert path.is_relative_to(tmp_path.resolve()), path


def _source(videos: list[dict[str, Any]], histories: list[Any] = []) -> None:  # noqa: B006
    """원본 DB 를 만들어 채운다. 태그는 1·2번."""
    with closing(info_db.connect(info_db.db_path())) as conn, conn:
        for tag_id, name in ((1, "하나"), (2, "둘")):
            tag = {**models.create_tag(tag_id), "name": name, "group": "g"}
            info_db.save_item(conn, "tag", tag)
        info_db.save_item(conn, "studio", models.create_studio("S"))
        info_db.save_item(conn, "tag_group", {**models.create_tag_group("g"), "name": "그룹"})
        actress = {**models.create_actress("Kim A"), "otherNames": ["Kim"], "localName": "김"}
        info_db.save_item(conn, "actress", actress)
        for video in videos:
            info_db.save_item(conn, "video", {**models.create_video(video["opus"]), **video})
        for item in histories:
            info_db.add_history(conn, item)


@pytest.fixture
def conn() -> Iterator[Any]:
    with closing(db.connect()) as conn:
        db.init_schema(conn)
        yield conn


def _rows(conn: Any, sql: str) -> list[tuple[Any, ...]]:
    return [tuple(r) for r in conn.execute(sql)]


def test_load_updates_source_columns_only(conn: Any) -> None:
    with conn:
        conn.execute("INSERT INTO videos(opus, title_ko, rank) VALUES ('A-1', '번역', 1)")
        conn.execute("INSERT INTO videos(opus) VALUES ('GONE-1')")
    tags = [{"id": 2, "name": "옛 이름"}, {"id": 1}]
    _source([{"opus": "A-1", "rank": 4, "title": "題", "likes": [5, 9], "tags": tags}])
    stats = load_jsons.run()

    assert (stats["videos"], stats["video_tags"], stats["likes"]) == (1, 2, 2)
    assert _rows(
        conn, "SELECT opus, title_ko, title_jp, rank, like_count FROM videos ORDER BY 1"
    ) == [
        ("A-1", "번역", "題", 4, 2),
        ("GONE-1", None, None, 0, 0),
    ]
    assert _rows(conn, "SELECT id, name, group_id FROM tags ORDER BY 1") == [
        (1, "하나", "g"),
        (2, "둘", "g"),
    ]
    assert _rows(conn, "SELECT tag_id FROM video_tags ORDER BY 1") == [(1,), (2,)]
    aliases = _rows(conn, "SELECT alias_norm FROM actress_aliases ORDER BY 1")
    assert aliases == [("kim",), ("kim a",), ("김",)]


def test_history_is_replaced(conn: Any) -> None:
    row: Any = {"date": "2020-01-02 03:04:05", "opus": "A-1", "action": "PLAY", "desc": "a, b"}
    _source([{"opus": "A-1"}], [row, row, {**row, "date": "2020-01-02"}])
    for _ in range(2):
        stats = history.run()
        assert (stats.rows, stats.inserted, stats.skipped) == (3, 1, 1)
    assert _rows(conn, "SELECT opus, action, payload FROM history") == [("A-1", "PLAY", "a, b")]


def test_missing_videos_match_case(conn: Any) -> None:
    with conn:
        conn.executemany("INSERT INTO videos(opus) VALUES (?)", [("a-1",), ("A-1",), ("B-1",)])
    _source([{"opus": "A-1"}])
    assert sorted(cleanup._missing_videos(conn)) == ["B-1", "a-1"]


def test_cleanup_forgets_embedding_of_removed_points(conn: Any) -> None:
    """임베딩 표시가 남으면 같은 작품이 다시 들어와도 embed 단계가 건너뛴다."""
    opuses = [("KEEP-1",), ("NOFILE-1",), ("GONE-1",)]
    with conn:
        conn.executemany("INSERT INTO videos(opus) VALUES (?)", opuses)
        conn.execute("INSERT INTO posters(opus, path) VALUES ('NOFILE-1', 'Z:/none.jpg')")
        conn.executemany("INSERT INTO embed_state VALUES ('videos', ?, 's')", opuses)
    _source([{"opus": "KEEP-1"}, {"opus": "NOFILE-1"}])
    cleanup.run(apply=False)
    assert len(_rows(conn, "SELECT opus FROM embed_state")) == 3
    cleanup.run(apply=True)
    assert _rows(conn, "SELECT opus FROM embed_state") == [("KEEP-1",)]
    assert _rows(conn, "SELECT opus FROM videos ORDER BY 1") == [("KEEP-1",), ("NOFILE-1",)]


@pytest.mark.parametrize("empty", [False, True])
def test_stops_when_source_is_missing_or_empty(conn: Any, empty: bool) -> None:
    """원본이 없거나 비어 있을 때 이어 가면 검색용 DB 의 영상이 모두 지워진다."""
    with conn:
        conn.execute("INSERT INTO videos(opus) VALUES ('A-1')")
    if empty:
        _source([])
    error = RuntimeError if empty else FileNotFoundError
    for run in (lambda: load_jsons.run(rebuild=True), lambda: cleanup._missing_videos(conn)):
        with pytest.raises(error, match="정보 DB"):
            run()
    if not empty:
        with pytest.raises(FileNotFoundError):
            history.run()
        assert not info_db.db_path().exists()
    assert _rows(conn, "SELECT opus FROM videos") == [("A-1",)]
