"""작품 목록 검색 — Instance·Archive 가 함께 쓰도록 목록을 인자로 받는다."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

from packages.flay import info_source
from packages.flay.errors import HttpError
from packages.flay.models import Flay
from packages.flay.score import calc_score, is_favorite, like_count
from packages.flay.text import locale_key, parse_int


def query_text(flay: Flay) -> str:
    """검색 대상 문자열."""
    actress = " ".join(flay["actressList"])
    comment = flay["video"].get("comment") or ""
    return f"{flay['studio']} {flay['opus']} {flay['title']} {actress} {flay['release']} {comment}"


def _default_order(flays: list[Flay]) -> list[Flay]:
    """발매일 → 스튜디오 → 품번 내림차순."""
    return sorted(
        flays,
        key=lambda f: (locale_key(f["release"]), locale_key(f["studio"]), locale_key(f["opus"])),
        reverse=True,
    )


def find_by_query(flays: list[Flay], query: str) -> list[Flay]:
    """검색어가 들어 있는 작품(대소문자 무시)."""
    q = query.lower()
    return _default_order([f for f in flays if q in query_text(f).lower()])


def find_by_field(flays: list[Flay], field: str, value: str) -> list[Flay]:
    """한 필드로 찾는다. 모르는 필드면 500."""
    number = parse_int(value)
    filters: dict[str, Callable[[Flay], bool]] = {
        "studio": lambda f: f["studio"] == value,
        "title": lambda f: value in f["title"],
        "actress": lambda f: value in f["actressList"],
        "release": lambda f: f["release"].startswith(value),
        "rank": lambda f: f["video"]["rank"] == number,
        "play": lambda f: f["video"]["play"] == number,
        "comment": lambda f: value in f["video"]["comment"],
        "tag": lambda f: any(t["id"] == number for t in f["video"]["tags"]),
    }
    matches = filters.get(field.lower())
    if matches is None:
        raise HttpError(500, f"알 수 없는 검색 필드: {field}")
    return _default_order([f for f in flays if matches(f)])


def parse_field_query(params: Mapping[str, str], reserved: set[str]) -> tuple[str, str] | None:
    """`?field=x&value=y`, `?key=x&value=y`, `?x=y` 에서 (필드, 값)을 뽑는다.

    Args:
        params: 요청 쿼리.
        reserved: 필드 이름으로 보지 않을 예약어.
    """
    field, value = params.get("field") or params.get("key"), params.get("value")
    if field and value:
        return field, value
    skip = reserved | {"field", "key", "value"}
    return next(((k, v) for k, v in params.items() if k not in skip), None)


def find_by_tag_like(flays: list[Flay], tag_id: int) -> list[Flay]:
    """태그가 달렸거나 태그 이름·설명의 낱말이 들어 있는 작품. 태그가 없으면 404."""
    tag = info_source.tags.get(tag_id)
    words = [w.strip() for w in f"{tag['name']},{tag.get('description') or ''}".split(",")]
    words = [w for w in words if w]

    def matches(flay: Flay) -> bool:
        if any(t["id"] == tag_id for t in flay["video"]["tags"]):
            return True
        text = query_text(flay)
        return any(w in text for w in words)

    return [f for f in flays if matches(f)]


def _sort_key(sort: str | None) -> Callable[[Flay], Any]:
    keys: dict[str, Callable[[Flay], Any]] = {
        "STUDIO": lambda f: locale_key(f["studio"]),
        "TITLE": lambda f: locale_key(f["title"]),
        "ACTRESS": lambda f: locale_key(",".join(f["actressList"])),
        "RELEASE": lambda f: locale_key(f["release"]),
        "PLAY": lambda f: f["video"]["play"],
        "RANK": lambda f: f["video"]["rank"],
        "LASTPLAY": lambda f: f["video"]["lastPlay"],
        # 좋아요가 없는 작품이 가장 앞
        "LASTSHOT": lambda f: (f["video"].get("likes") or [-1])[-1],
        "LASTACCESS": lambda f: f["video"]["lastAccess"],
        "LASTMODIFIED": lambda f: f["lastModified"],
        "SCORE": calc_score,
        "LENGTH": lambda f: f["length"],
        "SHOT": like_count,
    }
    return keys.get(sort or "", lambda f: 0)


def find_by_condition(flays: list[Flay], c: Mapping[str, Any]) -> list[Flay]:
    """화면의 조건(`FlayCondition`)으로 거르고 정렬한다. 값이 같으면 품번 순."""

    def like(value: str, query: str | None) -> bool:
        return not query or query.lower() in value.lower()

    def favorite(flay: Flay) -> bool:
        if bool(c.get("withFavorite")) == bool(c.get("withNoFavorite")):
            return True
        return any(is_favorite(a) for a in flay["actressList"]) == bool(c.get("withFavorite"))

    def search(flay: Flay) -> bool:
        s = c.get("search")
        return (
            not s
            or like(flay["studio"], s)
            or like(flay["opus"], s)
            or like(flay["title"], s)
            or like(",".join(flay["actressList"]), s)
            or s in flay["release"]
            or any(t["name"] == s for t in flay["video"]["tags"])
        )

    def matches(flay: Flay) -> bool:
        return (
            search(flay)
            and like(flay["studio"], c.get("studio"))
            and like(flay["opus"], c.get("opus"))
            and like(flay["title"], c.get("title"))
            and like(",".join(flay["actressList"]), c.get("actress"))
            and (c.get("release") or "") in flay["release"]
            and (not c.get("rank") or flay["video"]["rank"] in c["rank"])
            and (not c.get("withSubtitles") or bool(flay["files"]["subtitles"]))
            and (not c.get("withLikes") or like_count(flay) > 0)
            and favorite(flay)
        )

    key = _sort_key(c.get("sort"))
    return sorted(
        [f for f in flays if matches(f)],
        key=lambda f: (key(f), locale_key(f["opus"])),
        reverse=bool(c.get("reverse")),
    )


def group_values(flays: list[Flay], group_by: str) -> list[Any]:
    """목록을 한 필드의 값 목록으로 바꾼다(스튜디오·배우·발매일은 중복 제거). 모르는 값이면 작품 그대로."""
    if group_by in ("opus", "title"):
        return [f[group_by] for f in flays]  # type: ignore[literal-required]
    if group_by in ("studio", "release"):
        return list(dict.fromkeys(f[group_by] for f in flays))  # type: ignore[literal-required]
    if group_by == "actress":
        return list(dict.fromkeys(a for f in flays for a in f["actressList"]))
    return list(flays)
