"""작품 점수."""

from __future__ import annotations

from packages.library import flay_source, info_source
from packages.library.models import Flay
from packages.library.settings import flay_config
from packages.library.text import locale_key

# 랭크가 0 일 때 랭크로 보는 태그 id → 랭크(높은 랭크부터)
_RANK_TAGS = {66: 5, 65: 4, 64: 3, 63: 2, 50: 1}


def like_count(flay: Flay) -> int:
    return len(flay["video"].get("likes") or [])


def is_favorite(actress_name: str) -> bool:
    """즐겨찾는 배우인지. 등록되지 않은 배우면 False."""
    actress = info_source.actresses.find(actress_name)
    return bool(actress and actress["favorite"])


def calc_score(flay: Flay) -> int:
    """점수를 계산해 `score` 에 넣고 돌려준다."""
    point = flay_config()["score"]
    rank = flay["video"]["rank"]
    if rank == 0:
        tag_ids = {t["id"] for t in flay["video"]["tags"]}
        rank = next((r for tag, r in _RANK_TAGS.items() if tag in tag_ids), 0)
    flay["score"] = (
        like_count(flay) * point["likePoint"]
        + rank * point["rankPoint"]
        + (point["subtitlesPoint"] if flay["files"]["subtitles"] else 0)
        + sum(is_favorite(a) for a in flay["actressList"]) * point["favoritePoint"]
    )
    return flay["score"]


def order_by_score_desc(flays: list[Flay]) -> list[Flay]:
    """랭크가 매겨지고 영상이 있는 작품을 좋아요 → 점수 → 발매일 → 수정 시각 내림차순으로."""
    target = [f for f in flays if f["video"]["rank"] > 0 and f["files"]["movie"]]
    return sorted(
        target,
        key=lambda f: (like_count(f), calc_score(f), locale_key(f["release"]), f["lastModified"]),
        reverse=True,
    )


def low_score_list() -> list[Flay]:
    """점수 순으로 더해 보관 한도(`storageLimit` GB)를 넘어선 작품."""
    limit = flay_config()["storageLimit"] * 1024**3
    result: list[Flay] = []
    total = 0
    for flay in order_by_score_desc(flay_source.instance.all()):
        total += flay["length"]
        if total > limit:
            result.append(flay)
    return result
