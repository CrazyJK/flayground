"""정보 DB(flay-info.db, 원본) → 검색용 SQLite ETL.

AI_PLAN.md §6.1 [1] 단계.
- studio    → studios
- tag_group → tag_groups
- tag       → tags
- actress   → actresses + actress_aliases (build_actress_master 적용)
- video     → videos (title→title_jp, desc→desc_jp) + video_tags + likes 시계열
주의: studio/release_date/actresses 는 원본의 video 에 없음 → 포스터 스캔 단계에서 채움.
"""

from __future__ import annotations

import logging
from typing import Any

from packages.flay import info_db
from packages.indexer.actress_merge import build_actress_master
from packages.indexer.db import connect, init_schema
from packages.indexer.state import update_stage

log = logging.getLogger(__name__)


# --- 개별 로더 ---------------------------------------------------------


def load_studios(conn, rows: list[Any]) -> int:
    conn.execute("DELETE FROM studios")
    conn.executemany(
        "INSERT OR REPLACE INTO studios(name, company, homepage) VALUES (?, ?, ?)",
        [(r["name"], r.get("company") or None, r.get("homepage") or None) for r in rows],
    )
    return len(rows)


def load_tag_groups(conn, rows: list[Any]) -> int:
    conn.execute("DELETE FROM tag_groups")
    conn.executemany(
        "INSERT OR REPLACE INTO tag_groups(id, name, desc) VALUES (?, ?, ?)",
        [(r["id"], r.get("name"), r.get("desc")) for r in rows],
    )
    return len(rows)


def load_tags(conn, rows: list[Any]) -> int:
    conn.execute("DELETE FROM tags")
    # group 이 string id 거나 None
    conn.executemany(
        "INSERT OR REPLACE INTO tags(id, name, group_id, description) VALUES (?, ?, ?, ?)",
        [
            (r["id"], r.get("name"), r.get("group") or None, r.get("description") or None)
            for r in rows
        ],
    )
    return len(rows)


def load_actresses(conn, rows: list[Any]) -> tuple[int, int]:
    """actresses + aliases. 반환 = (canonical 수, alias 수)."""
    actresses, aliases = build_actress_master(rows)

    conn.execute("DELETE FROM actress_aliases")
    conn.execute("DELETE FROM actresses")

    conn.executemany(
        """INSERT INTO actresses(
            canonical_name, display_name, local_name, favorite,
            birth, body, height, debut, comment, last_modified
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        [
            (
                a.canonical_name,
                a.display_name,
                a.local_name,
                int(a.favorite),
                a.birth,
                a.body,
                a.height,
                a.debut,
                a.comment,
                a.last_modified,
            )
            for a in actresses
        ],
    )
    conn.executemany(
        "INSERT OR REPLACE INTO actress_aliases(alias_norm, alias_raw, canonical_name) VALUES (?, ?, ?)",
        [(al.alias_norm, al.alias_raw, al.canonical_name) for al in aliases],
    )
    return len(actresses), len(aliases)


def load_videos(conn, rows: list[Any], rebuild: bool = False) -> tuple[int, int, int]:
    """videos + video_tags + likes. 반환 = (videos, video_tags, likes).

    rebuild=False (기본, 증분): videos 를 opus UPSERT 로 갱신. load 소유 컬럼
      (title_jp/desc_jp/comment/play/rank/last_*/like_count)만 덮어쓰고, 번역 결과
      (title_ko/desc_ko)와 scan 소유 컬럼(studio/release_*/has_poster/kind)은 보존한다.
      원본에서 사라진 opus 는 남겨두며 cleanup 이 정리한다.
    rebuild=True (전체 재구축): videos 를 비우고 처음부터 재적재 — title_ko/desc_ko 등
      파생 데이터가 모두 초기화되므로 번역/임베딩을 다시 돌려야 한다.
    """
    # likes / video_tags 는 원본에서 완전 파생되므로 항상 비우고 재적재(손실 없음).
    conn.execute("DELETE FROM likes")
    conn.execute("DELETE FROM video_tags")
    if rebuild:
        # video_actresses 는 scan 이 다시 채우고, videos 는 처음부터 재적재.
        conn.execute("DELETE FROM video_actresses")
        conn.execute("DELETE FROM videos")

    video_rows: list[tuple] = []
    vt_rows: list[tuple] = []
    like_rows: list[tuple] = []

    for r in rows:
        opus = r["opus"]
        likes = r.get("likes") or []
        video_rows.append(
            (
                opus,
                r.get("title") or None,  # title_jp
                r.get("desc") or None,  # desc_jp
                r.get("comment") or None,
                int(r.get("play") or 0),
                int(r.get("rank") or 0),
                int(r.get("lastPlay") or 0) or None,
                int(r.get("lastAccess") or 0) or None,
                int(r.get("lastModified") or 0) or None,
                len(likes),
            )
        )
        for tg in r.get("tags") or []:
            vt_rows.append((opus, tg["id"]))
        for ts in likes:
            like_rows.append((opus, int(ts)))

    if rebuild:
        conn.executemany(
            """INSERT INTO videos(
                opus, title_jp, desc_jp, comment, play, rank,
                last_play, last_access, last_modified, like_count
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            video_rows,
        )
    else:
        # 증분 UPSERT — title_ko/desc_ko 및 scan 소유 컬럼은 건드리지 않는다.
        conn.executemany(
            """INSERT INTO videos(
                opus, title_jp, desc_jp, comment, play, rank,
                last_play, last_access, last_modified, like_count
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(opus) DO UPDATE SET
                title_jp=excluded.title_jp,
                desc_jp=excluded.desc_jp,
                comment=excluded.comment,
                play=excluded.play,
                rank=excluded.rank,
                last_play=excluded.last_play,
                last_access=excluded.last_access,
                last_modified=excluded.last_modified,
                like_count=excluded.like_count""",
            video_rows,
        )
    if vt_rows:
        conn.executemany(
            "INSERT OR IGNORE INTO video_tags(opus, tag_id) VALUES (?, ?)",
            vt_rows,
        )
    if like_rows:
        conn.executemany(
            "INSERT OR IGNORE INTO likes(opus, ts) VALUES (?, ?)",
            like_rows,
        )
    return len(video_rows), len(vt_rows), len(like_rows)


# --- 오케스트레이션 ---------------------------------------------------


def run(rebuild: bool = False) -> dict[str, int]:
    """전체 ETL. rebuild=True 면 videos 를 처음부터 재적재(번역 등 파생 데이터 초기화). 반환 = 통계 dict."""
    with info_db.snapshot(info_db.db_path()) as info:
        source = {table: info_db.read_items(info, table) for table in info_db.COLUMNS}
    if not source["video"]:
        # 그대로 이어 가면 rebuild 가 videos 를 비운 채 끝난다
        raise RuntimeError(f"정보 DB 에 영상이 없습니다: {info_db.db_path()}")

    conn = connect()
    try:
        init_schema(conn)

        with conn:
            n_studios = load_studios(conn, source["studio"])
            n_groups = load_tag_groups(conn, source["tag_group"])
            n_tags = load_tags(conn, source["tag"])
            n_actr, n_alias = load_actresses(conn, source["actress"])
            n_vid, n_vt, n_likes = load_videos(conn, source["video"], rebuild=rebuild)

        stats = {
            "studios": n_studios,
            "tag_groups": n_groups,
            "tags": n_tags,
            "actresses": n_actr,
            "actress_aliases": n_alias,
            "videos": n_vid,
            "video_tags": n_vt,
            "likes": n_likes,
        }
        update_stage("load_jsons", done=True, rows=n_vid, **stats)
        return stats
    finally:
        conn.close()
