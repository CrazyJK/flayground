"""메모와 첨부 파일."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from apps.library.main import create_app
from packages.library import attach
from packages.library.errors import HttpError

API = "/api/v1"


@pytest.fixture
def client() -> TestClient:
    return TestClient(create_app(), raise_server_exceptions=False)


def _add(client: TestClient, attach_id: str, *files: tuple[str, bytes]) -> Any:
    return client.put(
        f"{API}/attachments", data={"id": attach_id}, files=[("file", f) for f in files]
    )


def test_memo(client: TestClient, library: dict[str, Any]) -> None:
    folder = Path(library["flay"]["infoPath"])
    assert client.get(f"{API}/memos").json() == {"html": "", "lastModified": ""}
    saved = client.post(f"{API}/memos", json={"html": "<p>가</p>\r\n"}).json()
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", saved["lastModified"])
    assert (folder / "memo.html").read_bytes() == "<p>가</p>\r\n".encode()
    assert client.get(f"{API}/memos").json() == saved

    assert client.post(f"{API}/memos", json={"html": "new"}).status_code == 200
    backups = [p for p in folder.iterdir() if re.fullmatch(r"memo\.html\.\d+", p.name)]
    assert [p.read_bytes() for p in backups] == ["<p>가</p>\r\n".encode()]
    assert (folder / "memo.html").read_text() == "new"


def test_attach_lifecycle(client: TestClient, library: dict[str, Any]) -> None:
    created = client.post(f"{API}/attachments", json={"name": "n", "type": "t"}).json()
    attach_id = created["id"]
    folder = Path(library["flay"]["attachPath"]) / attach_id
    assert list(created) == ["id", "name", "type", "files"]
    assert client.get(f"{API}/attachments/{attach_id}").json() == created

    meta = _add(client, attach_id, ("../../a.txt", b"one"), ("a.txt", b"two2")).json()
    first, second = meta["files"]
    assert [(f["name"], f["size"]) for f in meta["files"]] == [("a.txt", 3), ("a.txt", 4)]
    assert [Path(f["filePath"]) for f in meta["files"]] == [folder / "a.txt", folder / "a (1).txt"]
    assert (folder / "a.txt").read_bytes() == b"one"
    assert json.loads((folder / "attach.json").read_text(encoding="utf-8")) == meta

    url = f"{API}/attachments/{attach_id}/files/{second['id']}"
    assert client.get(url).json() == second
    download = client.get(f"{url}/download")
    assert download.content == b"two2"
    assert download.headers["content-disposition"] == 'attachment; filename="a.txt"'

    removed = client.request(
        "DELETE", f"{API}/attachments", json={"id": attach_id, "attachFileId": second["id"]}
    )
    assert removed.json()["files"] == [first]
    assert sorted(p.name for p in folder.iterdir()) == ["a.txt", "attach.json"]
    assert client.get(url).status_code == 404


def test_attach_non_ascii_name(client: TestClient) -> None:
    attach_id = client.post(f"{API}/attachments", json={}).json()["id"]
    name = _add(client, attach_id, ("é.txt", b"x")).json()["files"][0]["name"]
    assert name == "é.txt"


def test_attach_errors(client: TestClient, library: dict[str, Any]) -> None:
    attach_id = client.post(f"{API}/attachments", json={}).json()["id"]
    r = client.get(f"{API}/attachments/none")
    assert (r.status_code, r.json()) == (404, {"message": "Attach not found: none"})
    assert client.get(f"{API}/attachments/{attach_id}/files/x/download").status_code == 404
    assert _add(client, "none", ("a.txt", b"x")).status_code == 404
    r = client.put(f"{API}/attachments", data={"id": attach_id}, files={"other": ("a", b"x")})
    assert (r.status_code, r.json()) == (400, {"message": "파일이 없습니다"})
    for body in ({"id": "none"}, {"id": attach_id, "attachFileId": "x"}):
        assert client.request("DELETE", f"{API}/attachments", json=body).status_code == 404

    library["writable"] = False
    assert client.post(f"{API}/attachments", json={}).status_code == 503


@pytest.mark.parametrize("name", ["attach.json", "ATTACH.JSON. ", "..", "a/..", "a:stream"])
def test_attach_rejects_names(client: TestClient, library: dict[str, Any], name: str) -> None:
    attach_id = client.post(f"{API}/attachments", json={}).json()["id"]
    assert _add(client, attach_id, ("ok.txt", b"x"), (name, b"y")).status_code == 400
    assert [p.name for p in (Path(library["flay"]["attachPath"]) / attach_id).iterdir()] == [
        "attach.json"
    ]
    with pytest.raises(HttpError):
        attach.safe_name(name)


def test_attach_id_cannot_leave_folder(
    client: TestClient, library: dict[str, Any], tmp_path: Path
) -> None:
    (tmp_path / "attach.json").write_text('{"id": "..", "files": []}', encoding="utf-8")
    for attach_id in ("..", "../", "a/..", str(tmp_path)):
        assert attach.load(attach_id) is None
    assert _add(client, "..", ("a.txt", b"x")).status_code == 404
    assert not (tmp_path / "a.txt").exists()
