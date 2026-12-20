"""packages/crawl/store.py — 공유 SQLite(crawling.db) 조회·봤음 기록."""

from __future__ import annotations

import json
import sqlite3

import pytest

from packages.crawl import store

# flay-web 백엔드가 만드는 스키마와 같은 테이블(테스트용 최소 재현)
_DDL = """
CREATE TABLE crawl_seen(opus TEXT PRIMARY KEY, date INTEGER NOT NULL);
CREATE TABLE crawl_post(
  opus TEXT PRIMARY KEY, opus_href TEXT, cover TEXT, release TEXT, posted TEXT, posted_href TEXT,
  title TEXT, actress_json TEXT, download_json TEXT, tag_json TEXT,
  src_page_no INTEGER, collected_at INTEGER NOT NULL);
"""


@pytest.fixture
def crawl_db(tmp_path, monkeypatch):
    """포스트 3건(그중 1건은 본 기록 있음)이 든 임시 저장소. 컬렉션에는 AAA-001 만 있다."""
    path = tmp_path / "crawling.db"
    conn = sqlite3.connect(path)
    conn.executescript(_DDL)
    rows = [("AAA-001", 1, 2000), ("BBB-002", 2, 2000), ("CCC-003", 1, 1000)]
    for opus, page, at in rows:
        conn.execute(
            "INSERT INTO crawl_post VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (opus, f"https://x/{opus}", "", "2026-12-01", "2026-12-02", "", f"title {opus}",
             json.dumps([{"text": "Umi Yatsu (八掛うみ)", "href": "h"}, {"text": "無名", "href": "h2"}]),
             "[]", "[]", page, at),
        )
    conn.execute("INSERT INTO crawl_seen VALUES('BBB-002', 500)")
    conn.commit()
    conn.close()
    monkeypatch.setattr(store, "crawl_db_path", lambda: path)
    video = {"rank": 4, "play": 5, "lastModified": 1700000000000}
    monkeypatch.setattr(
        store, "_collection_videos", lambda opuses: {"AAA-001": video} if "AAA-001" in opuses else {}
    )
    monkeypatch.setattr(store, "_local_actresses", lambda names: {"無名": ("Mumei", True)})
    return path


def test_list_posts_unseen_orders_and_flags(crawl_db):
    res = store.list_posts(unseen=True)
    assert res["total"] == 2 and res["all"] == 3
    assert [p["opus"] for p in res["items"]] == ["AAA-001", "CCC-003"]  # 수집 최신순
    # 번호는 본 것까지 모두 세운 최신순(가장 최근 = 1) — 사이의 BBB-002(봄)가 2번
    assert [p["no"] for p in res["items"]] == [1, 3]
    first = res["items"][0]
    assert first["video"] == {"rank": 4, "play": 5, "lastModified": 1700000000000}
    assert first["seenAt"] is None
    assert first["actressList"] == [
        # 컬렉션에 없으면 사이트 표기를 뒤집은 영문명(성 이름), 있으면 컬렉션 표시명·즐겨찾기
        {"text": "Umi Yatsu (八掛うみ)", "href": "h", "eng": "Yatsu Umi", "jap": "八掛うみ", "favorite": False},
        {"text": "無名", "href": "h2", "eng": "Mumei", "jap": "無名", "favorite": True},
    ]
    assert res["items"][1]["video"] is None


def test_list_posts_all_includes_seen_and_pages(crawl_db):
    res = store.list_posts(unseen=False, limit=2, offset=0)
    assert res["total"] == 3
    assert [p["opus"] for p in res["items"]] == ["AAA-001", "BBB-002"]  # 같은 시각이면 페이지 순
    assert res["items"][1]["seenAt"] == 500
    assert [p["opus"] for p in store.list_posts(unseen=False, limit=2, offset=2)["items"]] == ["CCC-003"]


def test_list_posts_oldest_first(crawl_db):
    res = store.list_posts(unseen=False, oldest=True)
    # 오래된 실행 먼저, 같은 실행에서는 뒤쪽 페이지 먼저
    assert [p["opus"] for p in res["items"]] == ["CCC-003", "BBB-002", "AAA-001"]
    assert [p["no"] for p in res["items"]] == [3, 2, 1]


def test_context_is_posts_older_than_oldest_unseen(crawl_db):
    # 오래된 순: CCC-003(안 봄) < BBB-002(봄) < AAA-001(안 봄) — 가장 오래된 안 본 것이 맨 앞이라 과거가 없다
    assert store.list_posts(oldest=True, context=10)["context"] == []
    store.mark_seen("CCC-003", date=900)
    res = store.list_posts(oldest=True, context=10)
    assert [p["opus"] for p in res["items"]] == ["AAA-001"]
    assert [p["opus"] for p in res["context"]] == ["BBB-002", "CCC-003"]  # 가까운 것부터
    assert [p["no"] for p in res["context"]] == [2, 3]
    assert [p["opus"] for p in store.list_posts(oldest=True, context=1)["context"]] == ["BBB-002"]
    # 안 본 포스트가 없으면 가장 최근 포스트들
    store.mark_seen("AAA-001", date=901)
    res = store.list_posts(oldest=True, context=2)
    assert res["total"] == 0 and [p["opus"] for p in res["context"]] == ["AAA-001", "BBB-002"]


def test_mark_seen_upserts(crawl_db):
    assert store.mark_seen("AAA-001", date=777) == {"opus": "AAA-001", "date": 777}
    assert store.mark_seen("AAA-001", date=888)["date"] == 888
    assert [p["opus"] for p in store.list_posts(unseen=True)["items"]] == ["CCC-003"]


def test_missing_db_is_empty_and_mark_seen_raises(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "crawl_db_path", lambda: tmp_path / "none.db")
    assert store.list_posts() == {"total": 0, "all": 0, "items": []}
    assert store.list_posts(context=5) == {"total": 0, "all": 0, "items": [], "context": []}
    with pytest.raises(FileNotFoundError):
        store.mark_seen("AAA-001")
