"""정보를 바꾸는 동작 중 저장 외의 처리(기록·작품 반영·알림)가 따르는 것과 배우 이름 비교."""

from __future__ import annotations

import json
import logging
from typing import Any

from packages.flay import events, flay_source, history, info_db, info_source, models, search
from packages.flay.errors import HttpError
from packages.flay.file_handler import rename_flay_actress
from packages.flay.settings import ensure_writable

log = logging.getLogger(__name__)


def matching(items: list[Any], query: str) -> list[Any]:
    """항목의 JSON 문자열(키 이름 포함)에 검색어가 들어 있는 것."""
    return [i for i in items if query in json.dumps(i, ensure_ascii=False, separators=(",", ":"))]


def patch(source: info_source.InfoSource[Any, Any], changes: dict[str, Any], key: str) -> Any:
    """저장된 항목에 받은 값을 덮어쓰고 저장한다. 받지 않은 키는 남는다. 없으면 404.

    Args:
        source: 바꿀 저장소.
        changes: 바꿀 값. 대상을 찾을 키를 포함해야 한다.
        key: 저장소의 키 필드 이름.

    Returns:
        저장된 항목(원래 객체).
    """
    ensure_writable()
    stored = source.find(changes.get(key))
    if stored is None:
        raise HttpError(404, f"Not found for update: {changes.get(key)}")
    stored.update(changes)
    source.update(stored)
    return stored


def update_video(changes: dict[str, Any]) -> Any:
    """영상 정보를 바꾸고 접근 시각·기록을 남긴다. 없으면 404.

    Args:
        changes: `opus` 와 바꿀 값.

    Returns:
        저장된 영상.
    """
    ensure_writable()
    opus = changes.get("opus")
    video: Any = info_source.videos.find(opus)  # type: ignore[arg-type]
    if video is None:
        raise HttpError(404, f"Not found for update: {opus}")
    video.update(changes)
    video["lastAccess"] = models.now_ms()

    flay = flay_source.instance.flays.get(video["opus"])
    with info_db.transaction():
        if flay:
            flay["video"] = video
            desc = json.dumps(video, ensure_ascii=False, separators=(",", ":"))
            history.save(models.create_history(video["opus"], "UPDATE", desc))
        info_source.videos.update(video)
    events.send(video)
    return video


def create_tag(body: dict[str, Any]) -> models.Tag:
    """새 id 를 붙여 태그를 만든다. 본문의 id 는 무시한다."""
    tag_id = max((t["id"] for t in info_source.tags.all()), default=0) + 1
    tag: Any = {**models.create_tag(tag_id), **body, "id": tag_id}
    return info_source.tags.create(tag)


def remove_tag(tag_id: int) -> None:
    """모든 영상에서 태그를 떼고 한 번만 저장한다. 접근이 아니므로 접근 시각·기록·알림은 남기지 않는다."""
    ensure_writable()
    tagged = [
        v for v in info_source.videos.all() if any(t["id"] == tag_id for t in v.get("tags") or [])
    ]
    if not tagged:
        return
    now = models.now_ms()
    for video in tagged:
        video["tags"] = [t for t in video["tags"] if t["id"] != tag_id]
        video["lastModified"] = now
    info_source.videos.save(tagged)


def rename_actress(actress: dict[str, Any], old_name: str) -> None:
    """배우 이름을 바꾸고 출연작의 파일 이름도 바꾼다. 이름이 같으면 정보만 고친다.

    새 이름이 이미 있으면 그 배우를 고치고, 없으면 새로 만든다. 옛 이름의 배우 정보는 남는다.

    Args:
        actress: 새 이름이 담긴 배우 정보.
        old_name: 바꾸기 전 이름.
    """
    ensure_writable()
    new_name = actress["name"]
    if new_name == old_name:
        patch(info_source.actresses, actress, "name")
        return

    log.info("[Actress] 이름 변경: %s -> %s", old_name, new_name)
    if info_source.actresses.find(new_name):
        stored = patch(info_source.actresses, actress, "name")
    else:
        item: Any = {**models.create_actress(new_name), **actress}
        stored = info_source.actresses.create(item)

    flays = search.find_by_field(flay_source.instance.all(), "actress", old_name)
    log.info("[Actress] %s -> %s: %d건", old_name, new_name, len(flays))
    for flay in flays:
        rename_flay_actress(flay, old_name, new_name)
    events.send(stored)


def similar_names(names: list[str], threshold: float) -> list[dict[str, Any]]:
    """이름 쌍의 유사도(1 - 편집 거리 / 긴 길이)가 `threshold` 이상인 것을 높은 순으로.

    이름이 많으면 오래 걸리므로 작업 스레드에서 부른다. 결과의 `distance` 는 유사도다.
    """
    results: list[dict[str, Any]] = []
    for i, a in enumerate(names):
        for b in names[i + 1 :]:
            longest = max(len(a), len(b))
            # 편집 거리는 길이 차이보다 작을 수 없으므로 넘지 못할 쌍은 계산하지 않는다
            if longest and 1 - abs(len(a) - len(b)) / longest < threshold:
                continue
            row = list(range(len(b) + 1))
            for x, ch in enumerate(a, 1):
                diagonal, row[0] = row[0], x
                for y, other in enumerate(b, 1):
                    cost = min(row[y] + 1, row[y - 1] + 1, diagonal + (ch != other))
                    diagonal, row[y] = row[y], cost
            similarity = 1 - row[-1] / longest if longest else 1
            if similarity >= threshold:
                results.append({"name1": a, "name2": b, "distance": similarity})
    return sorted(results, key=lambda r: r["distance"], reverse=True)
