"""데이터 형식. JSON 파일·API 응답과 같은 키를 쓰는 dict 로 다룬다.

정보 파일에 모르는 키가 있어도 잃지 않도록 클래스로 바꾸지 않고 읽은 그대로 들고 있는다.
시각은 모두 epoch ms.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal, NotRequired, TypedDict


class Tag(TypedDict):
    id: int
    name: str
    group: str
    description: str
    lastModified: int
    count: NotRequired[int]


class TagGroup(TypedDict):
    id: str
    name: str
    desc: str
    lastModified: int


class Video(TypedDict):
    opus: str
    play: int
    rank: int
    lastPlay: int
    lastAccess: int
    lastModified: int
    comment: str
    title: str
    desc: str
    tags: list[Tag]
    likes: list[int]


class Actress(TypedDict):
    favorite: bool
    name: str
    localName: str
    otherNames: list[str]
    birth: str
    body: str
    height: int
    debut: int
    comment: str
    lastModified: int
    coverSize: int


class Studio(TypedDict):
    name: str
    company: str
    homepage: str
    lastModified: int


class FlayFiles(TypedDict):
    movie: list[str]
    subtitles: list[str]
    cover: list[str]
    candidate: list[str]


class Flay(TypedDict):
    studio: str
    opus: str
    title: str
    actressList: list[str]
    release: str
    score: int
    actressPoint: int
    studioPoint: int
    archive: bool
    video: Video
    files: FlayFiles
    length: int
    lastModified: float


class History(TypedDict):
    date: str
    opus: str
    action: str
    desc: str


def now_ms() -> int:
    """현재 시각(epoch ms)."""
    return int(datetime.now().timestamp() * 1000)


def create_video(opus: str) -> Video:
    return {
        "opus": opus, "play": 0, "rank": 0, "lastPlay": -1, "lastAccess": -1, "lastModified": -1,
        "comment": "", "title": "", "desc": "", "tags": [], "likes": [],
    }  # fmt: skip


def create_actress(name: str) -> Actress:
    return {
        "favorite": False, "name": name, "localName": "", "otherNames": [], "birth": "", "body": "",
        "height": -1, "debut": -1, "comment": "", "lastModified": -1, "coverSize": 0,
    }  # fmt: skip


def create_studio(name: str) -> Studio:
    return {"name": name, "company": "", "homepage": "", "lastModified": -1}


def create_tag(tag_id: int) -> Tag:
    return {"id": tag_id, "name": "", "group": "", "description": "", "lastModified": -1}


def create_tag_group(group_id: str) -> TagGroup:
    return {"id": group_id, "name": "", "desc": "", "lastModified": -1}


def create_history(opus: str, action: Literal["PLAY", "DELETE", "UPDATE"], desc: str) -> History:
    return {
        "date": f"{datetime.now():%Y-%m-%d %H:%M:%S}",
        "opus": opus,
        "action": action,
        "desc": desc,
    }
