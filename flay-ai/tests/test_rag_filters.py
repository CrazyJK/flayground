"""SQL 메타 필터 동작 고정 — FTS 검색(fts_search)과 메타 전용 검색(_meta_only_search) 두 경로.

임시 SQLite 에 인덱서 스키마를 만들고 소수의 영상을 넣어, 필터마다 남는 품번을 확인한다.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from pathlib import Path

import pytest

from packages.indexer.db import connect, init_schema
from packages.rag.retriever import Filters, fts_search
from packages.rag.tools import _meta_only_search

# (opus, studio, year, month, kind, rank, play, like_count, last_play)
_VIDEOS = [
    ("A-1", "s1", 2023, 7, "instance", 5, 10, 3, 300),
    ("B-2", "s1", 2023, 8, "archive", 4, 0, 0, None),
    ("C-3", "moody", 2024, 7, "instance", 3, 2, 8, 100),
    ("D-4", "moody", 2022, 1, "archive", 0, 5, 1, 200),
]
_ALL = {"A-1", "B-2", "C-3", "D-4"}

_CASES = [
    (Filters(), _ALL),
    (Filters(year=2023), {"A-1", "B-2"}),
    (Filters(month=7), {"A-1", "C-3"}),
    (Filters(year=2023, month=7), {"A-1"}),
    (Filters(studio="moody"), {"C-3", "D-4"}),
    (Filters(studio=""), _ALL),
    (Filters(actress_canonical="Alice"), {"A-1", "C-3"}),
    (Filters(actress_canonical="Nobody"), set()),
    (Filters(kind="archive"), {"B-2", "D-4"}),
    (Filters(min_rank=4), {"A-1", "B-2"}),
    (Filters(rank=3), {"C-3"}),
    (Filters(rank=0), {"D-4"}),
    (Filters(min_likes=3), {"A-1", "C-3"}),
    (Filters(min_play=5), {"A-1", "D-4"}),
    (Filters(max_play=2), {"B-2", "C-3"}),
    (Filters(min_play=2, max_play=5), {"C-3", "D-4"}),
    (Filters(tag_groups=[[1]]), {"A-1", "B-2"}),
    (Filters(tag_groups=[[1, 2]]), {"A-1", "B-2", "C-3"}),
    (Filters(tag_groups=[[1], [2]]), {"A-1"}),
    (Filters(tag_groups=[[1, 3], [2]]), {"A-1"}),
    (Filters(tag_groups=[[]]), _ALL),
    (Filters(playable=True), {"A-1"}),
    # playable=False 는 SQL 경로에서 조건을 만들지 않는다
    (Filters(playable=False), _ALL),
]


@pytest.fixture
def conn(tmp_path: Path) -> Iterator[sqlite3.Connection]:
    """영상·배우·태그·포스터 표본이 든 임시 DB 연결."""
    db = connect(tmp_path / "flay.db")
    init_schema(db)
    for row in _VIDEOS:
        db.execute(
            "INSERT INTO videos(opus, studio, release_year, release_month, kind, rank, play, "
            "like_count, last_play) VALUES(?,?,?,?,?,?,?,?,?)",
            row,
        )
        db.execute("INSERT INTO videos_fts(opus, title_ko) VALUES(?, ?)", (row[0], "공통단어 제목"))
    db.executemany(
        "INSERT INTO video_actresses(opus, canonical_name) VALUES(?,?)",
        [("A-1", "Alice"), ("C-3", "Alice"), ("B-2", "Bea")],
    )
    db.executemany(
        "INSERT INTO video_tags(opus, tag_id) VALUES(?,?)",
        [("A-1", 1), ("A-1", 2), ("B-2", 1), ("C-3", 2), ("D-4", 3)],
    )
    db.executemany(
        "INSERT INTO posters(opus, path, video_path) VALUES(?,?,?)",
        [("A-1", "a.jpg", "a.mp4"), ("B-2", "b.jpg", None)],
    )
    db.commit()
    yield db
    db.close()


@pytest.mark.parametrize(("filters", "expected"), _CASES)
def test_fts_search_filters(conn: sqlite3.Connection, filters: Filters, expected: set[str]) -> None:
    assert {c.opus for c in fts_search(conn, "공통단어", top_k=10, filters=filters)} == expected


@pytest.mark.parametrize(("filters", "expected"), _CASES)
def test_meta_only_search_filters(
    conn: sqlite3.Connection, filters: Filters, expected: set[str]
) -> None:
    assert {h["opus"] for h in _meta_only_search(conn, filters, 10)} == expected


def test_meta_only_search_order_and_oldest(conn: sqlite3.Connection) -> None:
    """기본은 평점 → 최근 재생 순, oldest 는 미시청을 빼고 필터와 함께 적용한다."""
    assert [h["opus"] for h in _meta_only_search(conn, Filters(), 10)] == ["A-1", "B-2", "C-3", "D-4"]
    hits = _meta_only_search(conn, Filters(year=2023), 10, sort="oldest")
    assert [h["opus"] for h in hits] == ["A-1"]
    hits = _meta_only_search(conn, Filters(), 2, sort="oldest")
    assert [h["opus"] for h in hits] == ["C-3", "D-4"]
