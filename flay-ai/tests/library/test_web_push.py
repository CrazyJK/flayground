"""브라우저 푸시 — 구독 저장과 발송. pywebpush 는 가짜 모듈로 바꾼다."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from apps.library.main import create_app
from packages.library import events, web_push
from packages.library.errors import HttpError

API = "/api/v1"
SUBSCRIPTION = {"endpoint": "https://push.test/1", "keys": {"p256dh": "p", "auth": "a"}}


@pytest.fixture
def client() -> TestClient:
    return TestClient(create_app(), raise_server_exceptions=False)


def _keys(library: dict[str, Any]) -> None:
    folder = Path(library["data_dir"])
    folder.mkdir(parents=True, exist_ok=True)
    keys = {"publicKey": "PUB", "privateKey": "PRI", "subject": "mailto:test@example.com"}
    (folder / "webpush.json").write_text(json.dumps(keys), encoding="utf-8")


def test_subscriptions(client: TestClient) -> None:
    url = f"{API}/push/subscriptions"
    headers = {"x-forwarded-for": "10.0.0.1, 10.0.0.2"}
    assert client.get(url, headers=headers).json() is None
    r = client.post(url, json=SUBSCRIPTION, headers=headers)
    assert (r.status_code, r.content) == (200, b"")
    assert client.get(url, headers=headers).json() == SUBSCRIPTION
    assert client.get(url).json() is None
    changed = {**SUBSCRIPTION, "keys": {"p256dh": "q", "auth": "b"}}
    client.post(url, json=changed)
    assert client.get(url).json() == changed
    assert client.get(url, headers=headers).json() is None
    assert client.request("DELETE", url, json=changed).status_code == 200
    assert client.get(url).json() is None


def test_public_key(client: TestClient, library: dict[str, Any]) -> None:
    url = f"{API}/push/vapid-public-key"
    assert client.get(url).status_code == 503
    _keys(library)
    assert client.get(url).text == "PUB"


def test_read_only(client: TestClient, library: dict[str, Any]) -> None:
    library["writable"] = False
    url = f"{API}/push/subscriptions"
    assert client.get(url).json() is None
    assert client.post(url, json=SUBSCRIPTION).status_code == 503
    assert client.request("DELETE", url, json=SUBSCRIPTION).status_code == 503
    assert not Path(library["data_dir"]).exists()


def test_broadcast(library: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    sent: list[dict[str, Any]] = []

    class Gone(Exception):
        response = SimpleNamespace(status_code=410)

    def webpush(**kwargs: Any) -> None:
        if kwargs["subscription_info"]["endpoint"].endswith("gone"):
            raise Gone
        sent.append(kwargs)

    fake = ModuleType("pywebpush")
    fake.webpush = webpush  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "pywebpush", fake)
    web_push.subscribe("u1", SUBSCRIPTION)
    web_push.subscribe("u2", {**SUBSCRIPTION, "endpoint": "https://push.test/gone"})

    web_push.broadcast("t", "b")  # 키가 없으면 보내지 않는다
    assert sent == []
    _keys(library)
    web_push.broadcast("t", "b", {"type": "Notice"})
    assert json.loads(sent[0]["data"]) == {
        "title": "t", "body": "b", "icon": "/dist/favicon/flay.png", "data": {"type": "Notice"},
    }  # fmt: skip
    assert sent[0]["vapid_private_key"] == "PRI"
    assert web_push.find_subscription("u2") is None
    assert web_push.find_subscription("u1")

    monkeypatch.setitem(sys.modules, "pywebpush", None)
    with pytest.raises(HttpError) as error:
        web_push.broadcast("t", "b")
    assert error.value.status == 503


def test_notice_handler(monkeypatch: pytest.MonkeyPatch) -> None:
    messages: list[tuple[Any, ...]] = []
    monkeypatch.setattr(web_push, "broadcast", lambda *a: messages.append(a))
    web_push.init()
    try:
        events.send({"type": "Notice", "message": "알림"})
        events.send({"type": "Batch", "message": "x"})
        web_push._executor.submit(lambda: None).result()
    finally:
        events.set_notice_handler(None)
    assert [(m[0], m[1], m[2]["type"]) for m in messages] == [("🔔 중요 알림", "알림", "Notice")]
