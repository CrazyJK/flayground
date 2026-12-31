"""정보 저장소 — 정보 DB 의 표를 메모리에 올려 두고, 바뀐 항목만 DB 에 쓴다."""

from __future__ import annotations

import logging
from collections import Counter
from collections.abc import Callable
from typing import Any, Generic, TypeVar

from packages.flay import info_db, models
from packages.flay.errors import HttpError
from packages.flay.settings import ensure_writable, is_writable

log = logging.getLogger(__name__)

T = TypeVar("T")
K = TypeVar("K")


class InfoSource(Generic[T, K]):
    """키로 찾는 목록. 목록을 밖에서 직접 넣고 빼지 않는다(키 인덱스가 어긋난다)."""

    def __init__(self, table: str, create: Callable[[K], T], unique: str | None = None) -> None:
        """
        Args:
            table: 정보 DB 의 표 이름(`info_db.COLUMNS`).
            create: 키로 빈 항목을 만드는 함수.
            unique: 적재할 때 중복을 경고할 필드 이름.
        """
        self._table = table
        self._key = info_db.COLUMNS[table][0]
        self._create = create
        self._unique = unique
        self._list: list[Any] = []
        self._index: dict[K, Any] = {}

    def load(self) -> None:
        """DB 를 읽어 메모리를 바꾼다."""
        self._list = info_db.read_items(info_db.shared(), self._table)
        self._index = {item[self._key]: item for item in self._list}
        log.info("[Info] %5d 건 - %s", len(self._list), self._table)
        if self._unique:
            for value, n in Counter(item[self._unique] for item in self._list).items():
                if n > 1:
                    log.warning("[Info] %s 중복 %s: %s (%d건)", self._table, self._unique, value, n)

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
                self.save([item])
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
        self.save([item])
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
        self.save([item])

    def delete(self, key: K) -> None:
        """없으면 404."""
        ensure_writable()
        if key not in self._index:
            raise HttpError(404, f"Not found for delete: {key}")
        del self._list[self._position(self._index.pop(key))]
        with info_db.transaction() as conn:
            info_db.delete_item(conn, self._table, key)

    def _position(self, item: Any) -> int:
        """목록에서 바로 그 객체의 위치(내용이 같은 다른 항목과 헷갈리지 않게 객체로 찾는다)."""
        return next(i for i, other in enumerate(self._list) if other is item)

    def save(self, items: list[T]) -> None:
        """목록에 있는 항목들의 지금 값을 DB 에 한꺼번에 쓴다. 표에 없는 키는 저장되지 않는다."""
        ensure_writable()
        with info_db.transaction() as conn:
            for item in items:
                info_db.save_item(conn, self._table, item)


videos: InfoSource[models.Video, str] = InfoSource("video", models.create_video)
actresses: InfoSource[models.Actress, str] = InfoSource("actress", models.create_actress)
tags: InfoSource[models.Tag, int] = InfoSource("tag", models.create_tag, unique="name")
studios: InfoSource[models.Studio, str] = InfoSource("studio", models.create_studio)
tag_groups: InfoSource[models.TagGroup, str] = InfoSource("tag_group", models.create_tag_group)


def load_all() -> None:
    """정보 DB 를 열고 표를 모두 읽는다. DB 가 없으면 FileNotFoundError."""
    info_db.open_shared()
    for source in (videos, actresses, tags, studios, tag_groups):
        source.load()
