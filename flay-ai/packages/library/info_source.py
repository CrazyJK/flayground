"""JSON 정보 파일 저장소 — 메모리에 올려 두고 바뀔 때마다 파일 전체를 다시 쓴다."""

from __future__ import annotations

import json
import logging
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import Any, Generic, TypeVar

from packages.jsonfile import write_json_atomic
from packages.library import models
from packages.library.errors import HttpError
from packages.library.settings import ensure_writable, info_path, is_writable

log = logging.getLogger(__name__)

T = TypeVar("T")
K = TypeVar("K")


class InfoSource(Generic[T, K]):
    """키로 찾는 목록. 목록을 밖에서 직접 넣고 빼지 않는다(키 인덱스가 어긋난다)."""

    def __init__(
        self, filename: str | Path, key: str, create: Callable[[K], T], unique: str | None = None
    ) -> None:
        """
        Args:
            filename: 정보 폴더 안의 파일 이름(절대 경로면 그대로 쓴다).
            key: 키로 쓰는 필드 이름.
            create: 키로 빈 항목을 만드는 함수.
            unique: 적재할 때 중복을 경고할 필드 이름.
        """
        self._filename = filename
        self._key = key
        self._create = create
        self._unique = unique
        self._list: list[Any] = []
        self._index: dict[K, Any] = {}

    @property
    def path(self) -> Path:
        return info_path(str(self._filename))

    def load(self) -> None:
        """파일을 읽어 메모리를 바꾼다. 파일이 없으면 빈 목록."""
        if self.path.exists():
            self._list = json.loads(self.path.read_text(encoding="utf-8"))
            log.info("[Info] %5d 건 - %s", len(self._list), self.path.name)
        else:
            log.warning("[Info] 파일 없음, 빈 목록으로 시작: %s", self.path)
            self._list = []
        self._reindex()
        if self._unique:
            for value, n in Counter(item[self._unique] for item in self._list).items():
                if n > 1:
                    log.warning(
                        "[Info] %s 중복 %s: %s (%d건)", self.path.name, self._unique, value, n
                    )

    def _reindex(self) -> None:
        """키 인덱스를 다시 만든다. 중복 키는 앞의 항목이 우선한다."""
        self._index = {}
        for item in self._list:
            self._index.setdefault(item[self._key], item)

    def all(self) -> list[T]:
        return self._list

    def find(self, key: K) -> T | None:
        return self._index.get(key)

    def get(self, key: K) -> T:
        """없으면 404."""
        item = self.find(key)
        if item is None:
            raise HttpError(404, f"Not found: {key}")
        return item

    def get_or_new(self, key: K) -> T:
        """없으면 만들어 넣는다. 읽기 전용이면 메모리에만 넣는다."""
        item = self.find(key)
        if item is None:
            item = self._create(key)
            self._list.append(item)
            self._index[key] = item
            if is_writable():
                self.save()
        return item

    def create(self, item: T) -> T:
        """새 항목을 넣는다. 키가 이미 있으면 409."""
        ensure_writable()
        data: Any = item
        key = data[self._key]
        if key in self._index:
            raise HttpError(409, f"Duplicated key: {key}")
        data["lastModified"] = models.now_ms()
        self._list.append(data)
        self._index[key] = data
        self.save()
        return item

    def update(self, item: T) -> None:
        """같은 키의 항목을 바꾼다. 없으면 404."""
        ensure_writable()
        data: Any = item
        key = data[self._key]
        if key not in self._index:
            raise HttpError(404, f"Not found for update: {key}")
        data["lastModified"] = models.now_ms()
        self._list[self._position(self._index[key])] = data
        self._index[key] = data
        self.save()

    def delete(self, key: K) -> None:
        """없으면 404."""
        ensure_writable()
        if key not in self._index:
            raise HttpError(404, f"Not found for delete: {key}")
        del self._list[self._position(self._index[key])]
        self._reindex()
        self.save()

    def _position(self, item: Any) -> int:
        """목록에서 바로 그 객체의 위치(내용이 같은 다른 항목과 헷갈리지 않게 객체로 찾는다)."""
        return next(i for i, other in enumerate(self._list) if other is item)

    def save(self) -> None:
        """메모리의 목록을 파일에 쓴다."""
        ensure_writable()
        try:
            write_json_atomic(self.path, self._list, indent=2)
        except PermissionError:
            # 다른 프로세스가 대상 파일을 열고 있으면 바꿔치기가 거부되므로 직접 쓴다
            text = json.dumps(self._list, ensure_ascii=False, indent=2)
            self.path.write_text(text, encoding="utf-8", newline="\n")
            self.path.with_name(self.path.name + ".tmp").unlink(missing_ok=True)


videos: InfoSource[models.Video, str] = InfoSource(
    "video.json", "opus", models.create_video, "opus"
)
actresses: InfoSource[models.Actress, str] = InfoSource(
    "actress.json", "name", models.create_actress, "name"
)
tags: InfoSource[models.Tag, int] = InfoSource("tag.json", "id", models.create_tag, "name")
studios: InfoSource[models.Studio, str] = InfoSource(
    "studio.json", "name", models.create_studio, "name"
)
tag_groups: InfoSource[models.TagGroup, str] = InfoSource(
    "tagGroup.json", "id", models.create_tag_group
)


def load_all() -> None:
    """정보 파일을 모두 읽는다."""
    for source in (videos, actresses, tags, studios, tag_groups):
        source.load()
