"""영상·배우·스튜디오·태그·태그 그룹·기록 라우트."""

from __future__ import annotations

from datetime import date
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from apps.flay.main import create_app
from apps.flay.routers import info
from packages.flay import events, flay_source, history, info_db, info_service, info_source

API = "/api/v1/info"


@pytest.fixture
def client() -> TestClient:
    # with 없이 열어 기동 절차(실제 적재)를 돌리지 않는다
    return TestClient(create_app(), raise_server_exceptions=False)


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    """화면에 보낸 알림 객체."""
    result: list[Any] = []
    monkeypatch.setattr(events, "send", result.append)
    return result


async def _load(config: dict[str, Any], *names: str) -> None:
    for name in names:
        (Path(config["options"]["storagePath"]) / f"{name}.mp4").write_bytes(b"x")
    await flay_source.reload_instance()


def _tag(client: TestClient, name: str, group: str = "g") -> int:
    return client.post(f"{API}/tags", json={"id": -1, "name": name, "group": group}).json()["id"]


@pytest.mark.parametrize(
    ("route", "body"),
    [("rank", {"rank": v}) for v in (None, "3", 1.5, -2, 6, {}, True)]
    + [("rank", {})]
    + [("comment", {"comment": v}) for v in (1, None)]
    + [("comment", {})],
)
def test_rank_comment_reject(client: TestClient, route: str, body: dict[str, Any]) -> None:
    assert client.put(f"{API}/videos/NONE-1/{route}", json=body).status_code == 400


@pytest.mark.parametrize(
    ("route", "body"),
    [("rank", {"rank": v}) for v in (-1, 0, 5)] + [("comment", {"comment": ""})],
)
def test_rank_comment_reach_lookup(client: TestClient, route: str, body: dict[str, Any]) -> None:
    assert client.put(f"{API}/videos/NONE-1/{route}", json=body).status_code == 404


async def test_video_changes(client: TestClient, config: dict[str, Any], sent: list[Any]) -> None:
    await _load(config, "[S][ABC-1][T][A][2020.01.02]")
    video = info_source.videos.get("ABC-1")
    assert client.put(f"{API}/videos/ABC-1/rank", json={"rank": 4}).status_code == 204
    assert (
        client.put(f"{API}/videos/ABC-1/comment", json={"comment": " 좋음, 다시 "}).status_code
        == 204
    )
    assert client.put(f"{API}/videos/ABC-1/like").status_code == 204
    assert client.put(f"{API}/videos/ABC-1/like").status_code == 204

    assert (video["rank"], video["comment"], len(video["likes"])) == (4, "좋음, 다시", 1)
    assert video["lastAccess"] > 0
    assert flay_source.instance.get("ABC-1")["video"] is video
    assert info_db.read_items(info_db.shared(), "video") == [video]
    assert sent == [video] * 3
    assert [(h["opus"], h["action"]) for h in history.all_histories()] == [("ABC-1", "UPDATE")] * 3


async def test_video_toggle_tag(client: TestClient, config: dict[str, Any]) -> None:
    await _load(config, "[S][ABC-1][T][A][2020.01.02]")
    tag_id = _tag(client, "t")
    url = f"{API}/videos/ABC-1/tags/{tag_id}"
    for checked in (True, "true"):
        assert client.put(url, json={"checked": checked}).status_code == 204
    assert [t["id"] for t in info_source.videos.get("ABC-1")["tags"]] == [tag_id]
    assert client.put(url, json={"checked": False}).status_code == 204
    assert info_source.videos.get("ABC-1")["tags"] == []
    assert client.put(f"{API}/videos/ABC-1/tags/99", json={"checked": True}).status_code == 404


def test_video_crud(client: TestClient, sent: list[Any]) -> None:
    created = client.post(f"{API}/videos", json={"opus": "N-1", "rank": 2})
    assert (created.status_code, created.json()["tags"]) == (200, [])
    assert client.post(f"{API}/videos", json={"opus": "N-1"}).status_code == 409
    assert client.post(f"{API}/videos", json={}).status_code == 400

    put = client.put(f"{API}/videos", json={"opus": "N-2", "title": "제목", "desc": "d"}).json()
    assert (put["title"], put["rank"]) == ("제목", 0)
    assert client.patch(f"{API}/videos", json={"opus": "N-1", "desc": "x"}).status_code == 204
    assert client.get(f"{API}/videos/N-1").json()["rank"] == 2
    assert [v["opus"] for v in client.get(f"{API}/videos?search=제목").json()] == ["N-2"]

    assert client.request("DELETE", f"{API}/videos", json={"opus": "N-1"}).status_code == 204
    r = client.get(f"{API}/videos/N-1")
    assert (r.status_code, r.json()) == (404, None)
    assert client.patch(f"{API}/videos", json={"opus": "N-1"}).status_code == 404
    assert len(client.get(f"{API}/videos").json()) == 1
    assert len(sent) == 4


async def test_delete_tag_saves_videos_once(
    client: TestClient, config: dict[str, Any], sent: list[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    removed, kept = _tag(client, "a"), _tag(client, "b")
    for opus in ("A-1", "A-2", "A-3"):
        video = info_source.videos.get_or_new(opus)
        video["lastAccess"] = 100
        if opus != "A-3":
            video["tags"] = [dict(info_source.tags.get(removed)), dict(info_source.tags.get(kept))]
    saves: list[list[str]] = []
    save = info_source.videos.save

    def spy(items: list[Any]) -> None:
        saves.append([v["opus"] for v in items])
        save(items)

    monkeypatch.setattr(info_source.videos, "save", spy)
    sent.clear()

    assert client.request("DELETE", f"{API}/tags", json={"id": removed}).status_code == 204
    assert saves == [["A-1", "A-2"]]
    videos = info_source.videos.all()
    assert [(v["lastAccess"], [t["id"] for t in v["tags"]]) for v in videos] == [
        (100, [kept]),
        (100, [kept]),
        (100, []),
    ]
    assert info_source.tags.find(removed) is None
    assert [(o["id"], "group" in o) for o in sent] == [(removed, True)]
    assert client.request("DELETE", f"{API}/tags", json={"id": removed}).status_code == 404
    assert len(saves) == 1


async def test_tags(client: TestClient, config: dict[str, Any]) -> None:
    await _load(config, "[S][ABC-1][T][A][2020.01.02]")
    assert client.post(f"{API}/tags?opus=NONE-1", json={"name": "x"}).status_code == 404
    assert info_source.tags.all() == []
    first = client.post(f"{API}/tags?opus=ABC-1", json={"id": -1, "name": "one"}).json()
    assert first["id"] == 1
    assert (
        client.put(f"{API}/tags", json={"id": -1, "name": "two", "group": "g"}).status_code == 204
    )
    assert client.put(f"{API}/tags", json={"id": 2, "description": "d"}).status_code == 204
    # 보내지 않은 `group` 은 남는다
    assert client.patch(f"{API}/tags", json={"id": 2, "name": "둘"}).status_code == 204
    assert client.get(f"{API}/tags/2").json() | {"lastModified": 0} == {
        "id": 2, "name": "둘", "group": "g", "description": "d", "lastModified": 0,
    }  # fmt: skip
    assert client.get(f"{API}/tags?include=count").json() == [
        {"id": 1, "name": "one", "group": "", "description": "", "count": 1},
        {"id": 2, "name": "둘", "group": "g", "description": "d", "count": 0},
    ]
    assert [t["id"] for t in client.get(f"{API}/tags?search=둘").json()] == [2]
    assert client.get(f"{API}/tags/9").status_code == 404
    assert client.patch(f"{API}/tags", json={"id": 9}).status_code == 404


def test_tag_groups(client: TestClient) -> None:
    url = f"{API}/tag-groups"
    assert client.post(url, json={"id": "g", "name": "그룹"}).json()["desc"] == ""
    assert client.post(url, json={"id": "g"}).status_code == 409
    assert client.patch(url, json={"id": "g", "desc": "d"}).status_code == 204
    assert (client.get(f"{url}/g").json()["name"], len(client.get(url).json())) == ("그룹", 1)
    assert client.request("DELETE", url, json={"id": "g"}).status_code == 204
    assert client.get(f"{url}/g").status_code == 404


async def test_studios(client: TestClient, config: dict[str, Any], sent: list[Any]) -> None:
    await _load(
        config,
        "[S1][AB-001][T][A][2020.01.02]",
        "[S2][AB-002][T][A][2020.01.02]",
        "[S3][CAB-003][T][A][2020.01.02]",
    )
    flay_source.instance.get("AB-001")["lastModified"] = 1
    flay_source.instance.get("AB-002")["lastModified"] = 2
    url = f"{API}/studios"
    assert client.get(f"{url}?opus=AB-123").json()["name"] == "S2"
    for opus in ("B-1", "AB"):
        assert client.get(f"{url}?opus={opus}").json() == {
            "name": "",
            "homepage": "",
            "lastModified": -1,
        }

    assert client.post(url, json={"name": "New", "homepage": "h"}).json()["company"] == ""
    assert client.patch(url, json={"name": "New", "company": "c"}).status_code == 204
    assert client.get(f"{url}/New").json()["homepage"] == "h"
    assert [s["name"] for s in client.get(f"{url}?search=New").json()] == ["New"]
    assert client.request("DELETE", url, json={"name": "New"}).status_code == 204
    assert client.get(f"{url}/New").status_code == 404
    assert len(sent) == 3


def test_actresses(client: TestClient, sent: list[Any]) -> None:
    url = f"{API}/actresses"
    assert client.post(url, json={"name": "Kim A", "localName": "김"}).json()["favorite"] is False
    assert client.put(url, json={"name": "Kim A", "comment": "c"}).status_code == 204
    assert client.put(url, json={"name": "Lee", "height": 160}).status_code == 204
    assert client.patch(f"{url}/Kim A/favorite", json={"checked": "true"}).status_code == 204
    assert client.patch(f"{url}/None/favorite", json={"checked": True}).status_code == 404

    kim = client.get(f"{url}/Kim A").json()
    assert (kim["localName"], kim["comment"], kim["favorite"]) == ("김", "c", True)
    assert client.get(f"{url}?format=map").json()["Lee"]["height"] == 160
    assert [a["name"] for a in client.get(f"{url}?localname=김").json()] == ["Kim A"]
    # 수정 시각도 검색 대상이라 다른 배우가 우연히 걸릴 수 있다
    assert "Lee" in [a["name"] for a in client.get(f"{url}?search=160").json()]
    assert client.patch(url, json={"name": "Lee", "debut": 2020}).status_code == 204
    assert client.get(f"{url}/Lee").json()["height"] == 160
    assert client.request("DELETE", url, json={"name": "Lee"}).status_code == 204
    assert client.get(f"{url}/Lee").status_code == 404
    assert len(sent) == 6


async def test_name_check(client: TestClient, config: dict[str, Any]) -> None:
    await _load(config, "[S][A-1][T][abcd,abce,zzzzzzzz][2020.01.02]")
    url = f"{API}/actresses/name-check"
    assert client.get(f"{url}?threshold=0.7").json() == [
        {"name1": "abcd", "name2": "abce", "distance": 0.75}
    ]
    assert [r["distance"] for r in client.get(url).json()] == [0.75, 0, 0]


async def test_rename_actress(
    client: TestClient, config: dict[str, Any], sent: list[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    await _load(config, "[S][A-1][T][Old,B][2020.01.02]", "[S][A-2][T][B][2020.01.02]")
    renamed: list[tuple[str, str, str]] = []
    monkeypatch.setattr(
        info_service,
        "rename_flay_actress",
        lambda flay, old, new: renamed.append((flay["opus"], old, new)),
    )
    url = f"{API}/actresses"

    assert client.put(f"{url}/Old", json={"name": "Old", "comment": "c"}).status_code == 204
    assert (renamed, sent) == ([], [])
    assert client.put(f"{url}/Old", json={"name": "New"}).status_code == 204
    assert renamed == [("A-1", "Old", "New")]
    assert info_source.actresses.get("New")["favorite"] is False
    assert info_source.actresses.find("Old")
    assert [a["name"] for a in sent] == ["New"]


def test_histories(
    client: TestClient, config: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    class Today(date):
        @classmethod
        def today(cls) -> Today:
            return cls(2026, 12, 26)

    monkeypatch.setattr(info, "date", Today)
    rows = ["2026-12-24 23:00:00", "2026-12-25 00:00:00", "2026-12-26 00:30:00"]
    for row in rows:
        history.save({"date": row, "opus": "A-1", "action": "PLAY", "desc": "d"})

    def dates(query: str) -> list[str]:
        return [h["date"] for h in client.get(f"{API}/histories{query}").json()]

    assert dates("") == rows
    assert dates("?action=PLAY&days=1") == [rows[2], rows[1]]
    assert dates("?action=PLAY") == rows[::-1]
    assert dates("?action=PLAY&days=x") == []
    assert dates("?search=12-24") == [rows[0]]
    assert dates("?action=DELETE") == []


def test_read_only_keeps_memory(client: TestClient, config: dict[str, Any]) -> None:
    info_source.videos.get_or_new("A-1")
    config["writable"] = False
    assert client.put(f"{API}/videos/A-1/rank", json={"rank": 3}).status_code == 503
    assert info_source.videos.get("A-1")["rank"] == 0


async def test_video_and_history_are_saved_together(
    client: TestClient, config: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    await _load(config, "[S][ABC-1][T][A][2020.01.02]")

    def fail(items: list[Any]) -> None:
        raise OSError("boom")

    monkeypatch.setattr(info_source.videos, "save", fail)
    assert client.put(f"{API}/videos/ABC-1/rank", json={"rank": 3}).status_code == 500
    assert history.all_histories() == []  # 영상을 저장하지 못하면 기록도 남지 않는다


def test_history_lookup(client: TestClient) -> None:
    for time, opus, action, desc in (
        ("2026-01-01 00:00:02", "A-1", "PLAY", "[S][A-1][Tt]"),
        ("2026-01-01 00:00:01", "A-1", "PLAY", "x"),
        ("2026-01-01 00:00:03", "A-1", "UPDATE", '{"comment":"a, b"}'),
        ("2026-01-01 00:00:03", "a-1", "PLAY", "y"),
    ):
        history.save({"date": time, "opus": opus, "action": action, "desc": desc})
    last = history.find_last_play("A-1")
    assert last and last["date"][-1] == "1"  # 날짜가 아니라 쌓인 순서로 마지막
    assert history.find_last_play("B-1") is None

    def found(query: str) -> list[str]:
        return [h["desc"] for h in client.get(f"{API}/histories?search={query}").json()]

    assert found("a, b") == ['{"comment":"a, b"}']
    assert (found("Tt"), found("tt")) == (["[S][A-1][Tt]"], [])
    assert found("a-1") == ["y"]
