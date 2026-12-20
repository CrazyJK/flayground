"""크롤링 저장소 접근 — flay-web 백엔드가 만드는 SQLite(crawling.db)를 직접 읽고 쓴다.

무엇을: 수집된 포스트 목록 조회(본 기록·컬렉션 영상 정보 포함)와 '봤음' 기록.
왜: flay-web 서버가 꺼져 있어도 목록 조회·봤음 표시가 되도록 HTTP 를 거치지 않고 파일을 직접 연다.
    스키마(crawl_post, crawl_seen)는 flay-web 백엔드가 소유하며 여기서는 만들지 않는다.
입출력: list_posts -> {"total", "all", "items"[CrawlPost]}, mark_seen -> {"opus", "date"}.
    배우 항목에는 영문명(eng)·일본어명(jap)·즐겨찾기(favorite)를 붙인다.
"""

from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any

from packages.indexer.db import connect
from packages.settings import load_config, repo_path


def crawl_db_path() -> Path:
    """config.yaml 의 crawl.db_path 를 절대 경로로 돌려준다."""
    return repo_path(load_config()["crawl"]["db_path"])


def _collection_videos(opuses: list[str]) -> dict[str, dict[str, Any]]:
    """주어진 품번 중 컬렉션(flay.db videos)에 있는 것의 영상 정보. 키는 대문자 품번.

    값은 {rank, play, lastModified(ms)} — 영상 파일이 있는 것과 정보만 보관된 것을 가리지 않는다.
    """
    if not opuses:
        return {}
    conn = connect()
    try:
        marks = ",".join("?" * len(opuses))
        rows = conn.execute(
            f"SELECT opus, rank, play, last_modified FROM videos"
            f" WHERE opus COLLATE NOCASE IN ({marks})",
            opuses,
        ).fetchall()
        return {
            r["opus"].upper(): {
                "rank": r["rank"] or 0,
                "play": r["play"] or 0,
                "lastModified": r["last_modified"],
            }
            for r in rows
        }
    finally:
        conn.close()


def _split_actress_name(text: str) -> tuple[str, str]:
    """사이트 표기 `First Last (日本語)` 를 (영문명 `Last First`, 일본어명) 으로 나눈다.

    괄호가 없으면 전체를 일본어명으로 본다. 영문명 순서는 컬렉션의 배우 이름 표기(성 이름)에 맞춘다.
    """
    if text.endswith(")") and "(" in text:
        head, jap = text[:-1].split("(", 1)
        return " ".join(reversed(head.split())), jap.strip()
    return "", text.strip()


def _local_actresses(local_names: list[str]) -> dict[str, tuple[str, bool]]:
    """일본어명 -> (컬렉션의 영문 표시명, 즐겨찾기 여부). 컬렉션(flay.db actresses)에 있는 것만."""
    if not local_names:
        return {}
    conn = connect()
    try:
        marks = ",".join("?" * len(local_names))
        rows = conn.execute(
            f"SELECT local_name, display_name, favorite FROM actresses WHERE local_name IN ({marks})",
            local_names,
        ).fetchall()
        return {r["local_name"]: (r["display_name"] or "", bool(r["favorite"])) for r in rows}
    finally:
        conn.close()


# 최신순 — 한 실행 안에서는 페이지 번호가 작을수록, 같은 페이지에서는 위쪽(먼저 넣은 rowid)일수록 최근 포스트
_NEWEST_FIRST = "p.collected_at DESC, p.src_page_no ASC, p.rowid ASC"
# 수집된 포스트 전부에 본 기록(seen_at)과 최신순 번호(no — 가장 최근 포스트가 1)를 붙인 줄
_ORDERED = f"""
    WITH ordered AS (
      SELECT p.*, s.date AS seen_at, ROW_NUMBER() OVER (ORDER BY {_NEWEST_FIRST}) AS no
        FROM crawl_post p LEFT JOIN crawl_seen s ON s.opus = p.opus)
"""


def list_posts(
    unseen: bool = True, limit: int = 60, offset: int = 0, oldest: bool = False, context: int = 0
) -> dict[str, Any]:
    """수집된 포스트를 최신순(기본) 또는 오래된 순으로 돌려준다.

    Args:
        unseen: True 면 본 기록(crawl_seen)이 없는 포스트만.
        limit: 한 번에 가져올 건수.
        offset: 건너뛸 건수.
        oldest: True 면 오래된 것부터(목록 뒤쪽 페이지 -> 1페이지 방향).
        context: 0 보다 크면 가장 오래된 안 본 포스트 바로 뒤(더 과거)의 포스트를 이 건수만큼 함께 돌려준다.

    Returns:
        {"total": 조건에 맞는 전체 건수, "all": 수집된 포스트 전체 건수, "items": [포스트 dict]}.
        포스트의 "no" 는 수집된 포스트 전체를 최신순으로 세운 번호(가장 최근 = 1, 가장 오래된 것 = all).
        context 를 주면 "context" 도 포함 — 가장 오래된 안 본 포스트보다 과거인 포스트(모두 본 것)를
        가까운 것부터. 안 본 포스트가 없으면 가장 최근 포스트들. 저장소 파일이나 테이블이 아직 없으면 빈 결과.
    """
    empty: dict[str, Any] = {"total": 0, "all": 0, "items": []}
    if context > 0:
        empty["context"] = []
    path = crawl_db_path()
    if not path.exists():
        return empty
    where = "WHERE s.opus IS NULL" if unseen else ""
    context_rows: list[sqlite3.Row] = []
    conn = connect(path)
    try:
        total = conn.execute(
            f"SELECT COUNT(*) FROM crawl_post p LEFT JOIN crawl_seen s ON s.opus = p.opus {where}"
        ).fetchone()[0]
        total_all = conn.execute("SELECT COUNT(*) FROM crawl_post").fetchone()[0]
        rows = conn.execute(
            f"""{_ORDERED}
            SELECT * FROM ordered
             {"WHERE seen_at IS NULL" if unseen else ""}
             ORDER BY no {"DESC" if oldest else "ASC"}
             LIMIT ? OFFSET ?
            """,
            (limit, offset),
        ).fetchall()
        if context > 0:
            # 가장 오래된 안 본 포스트(번호가 가장 큰 안 본 것)보다 번호가 큰(더 과거) 포스트를 가까운 것부터.
            # 안 본 포스트가 없으면 1번(가장 최근)부터
            context_rows = conn.execute(
                f"""{_ORDERED}
                SELECT * FROM ordered
                 WHERE no > COALESCE((SELECT MAX(no) FROM ordered WHERE seen_at IS NULL), 0)
                 ORDER BY no
                 LIMIT ?
                """,
                (context,),
            ).fetchall()
    except sqlite3.OperationalError:  # 테이블이 아직 없음(수집 전)
        return empty
    finally:
        conn.close()

    result: dict[str, Any] = {"total": total, "all": total_all, "items": _to_items(rows)}
    if context > 0:
        result["context"] = _to_items(context_rows)
    return result


def _to_items(rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
    """crawl_post 행(+seen_at·no)을 응답 항목으로 바꾼다 — 컬렉션 영상 정보와 배우 영문명·즐겨찾기를 붙인다."""
    videos = _collection_videos([r["opus"] for r in rows])
    # 배우: 사이트 표기를 영문/일본어로 나누고, 컬렉션에 있는 배우면 그 표시명·즐겨찾기를 쓴다
    actress_lists = [json.loads(r["actress_json"] or "[]") for r in rows]
    for actresses in actress_lists:
        for a in actresses:
            a["eng"], a["jap"] = _split_actress_name(a.get("text") or "")
    local = _local_actresses(sorted({a["jap"] for al in actress_lists for a in al if a["jap"]}))
    for actresses in actress_lists:
        for a in actresses:
            name, favorite = local.get(a["jap"], (a["eng"], False))
            a["eng"], a["favorite"] = name or a["eng"], favorite
    return [
        {
            "opus": r["opus"],
            "no": r["no"],
            "opusHref": r["opus_href"] or "",
            "cover": r["cover"] or "",
            "release": r["release"] or "",
            "posted": r["posted"] or "",
            "postedHref": r["posted_href"] or "",
            "title": r["title"] or "",
            "actressList": actresses,
            "downloadList": json.loads(r["download_json"] or "[]"),
            "tagList": json.loads(r["tag_json"] or "[]"),
            "collectedAt": r["collected_at"],
            "seenAt": r["seen_at"],
            "video": videos.get(r["opus"].upper()),
        }
        for r, actresses in zip(rows, actress_lists, strict=True)
    ]


def mark_seen(opus: str, date: int | None = None) -> dict[str, Any]:
    """품번을 '봤음'으로 기록한다(이미 있으면 시각만 갱신).

    Args:
        opus: 품번.
        date: 본 시각(ms epoch). 없으면 현재 시각.

    Returns:
        {"opus", "date"}.

    Raises:
        FileNotFoundError: 저장소 파일이 아직 없을 때(flay-web 이 한 번도 만들지 않음).
    """
    path = crawl_db_path()
    if not path.exists():
        raise FileNotFoundError(str(path))
    when = int(date if date is not None else time.time() * 1000)
    conn = connect(path)
    try:
        conn.execute(
            "INSERT INTO crawl_seen(opus, date) VALUES(?, ?) "
            "ON CONFLICT(opus) DO UPDATE SET date = excluded.date",
            (opus, when),
        )
        conn.commit()
    finally:
        conn.close()
    return {"opus": opus, "date": when}
