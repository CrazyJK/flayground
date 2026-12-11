"""talk 스키마·저장소·system 조립 단위 테스트 — 임시 DB 사용."""

import pytest

from packages.indexer import db
from packages.talk import prompts, store
from packages.talk.schema import init_talk_schema


@pytest.fixture(autouse=True)
def tmp_db(tmp_path, monkeypatch):
    path = tmp_path / "talk_test.db"
    monkeypatch.setattr(db, "db_path", lambda: path)
    c = db.connect()
    init_talk_schema(c)
    c.close()
    return path


def test_schema_idempotent():
    c = db.connect()
    try:
        init_talk_schema(c)
        init_talk_schema(c)
        names = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    finally:
        c.close()
    assert {"talk_sessions", "talk_messages", "talk_profile", "talk_persons", "talk_sets"} <= names
    assert [s["name"] for s in store.list_sets()] == ["세트 1"]  # 세트가 없으면 1번 세트를 만든다


def test_session_message_crud_and_delete():
    s = store.create_session()
    assert s["message_count"] == 0
    m1 = store.add_message(s["id"], "user", "안녕")
    store.add_message(s["id"], "assistant", "응")
    assert store.list_sessions()[0]["message_count"] == 2
    assert [m["id"] for m in store.list_messages(s["id"], after_id=m1["id"])] == [m1["id"] + 1]
    store.rename_session(s["id"], "제목")
    assert store.get_session(s["id"])["title"] == "제목"
    assert store.delete_last_assistant(s["id"]) is True
    assert store.delete_last_assistant(s["id"]) is False  # 마지막이 user
    store.delete_session(s["id"])
    assert store.get_session(s["id"]) is None
    assert store.list_messages(s["id"]) == []


def test_profile_and_persons_crud():
    empty = {"persona": "", "me": "", "imagine": "", "imagine_tail": "", "emphasis": ""}
    assert store.get_profile(1) == empty
    store.set_profile(1, persona="성격", me="나")
    store.set_profile(1, persona="성격2", me="나2")
    assert store.get_profile(1) == empty | {"persona": "성격2", "me": "나2"}
    store.set_profile(1, imagine="상상")  # 넘긴 키만 바뀐다
    assert store.get_profile(1) == empty | {"persona": "성격2", "me": "나2", "imagine": "상상"}
    with pytest.raises(ValueError):
        store.set_profile(1, nope="x")
    p = store.add_person(1, " 철수 ", " 철이 ", "동료")
    assert p == {"id": p["id"], "name": "철수", "nickname": "철이", "info": "동료"}
    assert store.update_person(p["id"], "철수", " 철이, 수야 ", "친구") is True
    assert store.update_person(9999, "x", "", "y") is False
    assert store.list_persons(1) == [
        {"id": p["id"], "name": "철수", "nickname": "철이, 수야", "info": "친구"}
    ]
    store.delete_person(p["id"])
    assert store.list_persons(1) == []


def test_build_system_order_and_omission():
    persons = [{"name": "철수", "nickname": "", "info": "동료"}]
    s = prompts.build_system("성격", "개발자", persons, "요약본")
    assert s.index("성격") < s.index("[사용자 정보]") < s.index("[자주 나오는 사람]")
    assert s.index("[자주 나오는 사람]") < s.index("[지금까지 대화 요약]")
    assert "- 철수: 동료" in s
    assert prompts.build_system("", "", [], "") == prompts.DEFAULT_PERSONA


def test_build_system_person_line_formats():
    persons = [
        {"name": "홍길동", "nickname": "길동이, 동이", "info": "대학 동창"},
        {"name": "홍길동", "nickname": "", "info": "대학 동창"},
        {"name": "홍길동", "nickname": "길동이", "info": ""},
        {"name": "홍길동", "nickname": "", "info": ""},
    ]
    s = prompts.build_system("", "", persons, "")
    assert s.endswith(
        "[자주 나오는 사람]\n"
        "- 홍길동(별명: 길동이, 동이): 대학 동창\n"
        "- 홍길동: 대학 동창\n"
        "- 홍길동(별명: 길동이)\n"
        "- 홍길동"
    )


def test_schema_migrates_old_persons_table():
    c = db.connect()
    try:
        c.execute("DROP TABLE talk_persons")
        c.execute(
            "CREATE TABLE talk_persons (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, "
            "info TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)"
        )
        c.execute("INSERT INTO talk_persons(name, info, updated_at) VALUES('철수', '동료', 't')")
        c.commit()
        init_talk_schema(c)
        init_talk_schema(c)
    finally:
        c.close()
    assert store.list_persons(1) == [{"id": 1, "name": "철수", "nickname": "", "info": "동료"}]


def test_person_template_default_file_and_empty(tmp_path, monkeypatch):
    f = tmp_path / "talk_prompts.yaml"
    monkeypatch.setattr(prompts, "repo_path", lambda *_: f)
    assert prompts.person_template() == prompts.DEFAULT_PERSON_TEMPLATE  # 파일 없음

    f.write_text("person_template: |\n  이름: \n  나이: \n", encoding="utf-8")
    assert prompts.person_template() == "이름: \n나이: "

    f.write_text('person_template: ""\n', encoding="utf-8")
    assert prompts.person_template() == prompts.DEFAULT_PERSON_TEMPLATE

    f.write_text("{ broken: [", encoding="utf-8")
    assert prompts.person_template() == prompts.DEFAULT_PERSON_TEMPLATE


def test_profile_response_has_person_template(monkeypatch):
    from apps.api.routers import talk

    monkeypatch.setattr(prompts, "person_template", lambda: "틀: ")
    assert talk.talk_profile()["person_template"] == "틀: "


def test_attachments_roundtrip_and_migration():
    c = db.connect()
    try:
        # 첨부 컬럼이 없던 DB 를 흉내 → init 이 컬럼을 추가한다
        c.execute("ALTER TABLE talk_messages DROP COLUMN attachments")
        init_talk_schema(c)
    finally:
        c.close()
    sid = store.create_session()["id"]
    plain = store.add_message(sid, "assistant", "응")
    att = [{"kind": "image", "url": store.ASSET_URL_PREFIX + "a.jpg", "caption": ""}]
    m = store.add_message(sid, "user", "이것 봐", att)
    assert plain["attachments"] == [] and m["attachments"] == att
    store.set_attachments(m["id"], [{**att[0], "caption": "고양이"}])
    got = store.list_messages(sid)
    assert got[0]["attachments"] == []
    assert got[1]["attachments"][0]["caption"] == "고양이"


def test_delete_session_removes_unshared_assets(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "assets_dir", lambda: tmp_path)
    for name in ("own.jpg", "shared.jpg"):
        (tmp_path / name).write_bytes(b"x")

    def att(name):
        return [{"kind": "image", "url": store.ASSET_URL_PREFIX + name, "caption": ""}]

    a = store.create_session()["id"]
    b = store.create_session()["id"]
    store.add_message(a, "user", "", att("own.jpg") + att("shared.jpg"))
    store.add_message(b, "user", "", att("shared.jpg"))
    store.delete_session(a)
    assert not (tmp_path / "own.jpg").exists()
    assert (tmp_path / "shared.jpg").exists()  # 다른 대화가 쓰는 파일은 남긴다
    store.delete_session(b)
    assert not (tmp_path / "shared.jpg").exists()


def test_input_placeholder_default_and_override(tmp_path, monkeypatch):
    f = tmp_path / "talk_prompts.yaml"
    monkeypatch.setattr(prompts, "repo_path", lambda name: f)
    assert prompts.input_placeholder() == prompts.DEFAULT_INPUT_PLACEHOLDER  # 파일 없음
    f.write_text('input_placeholder: "하고 싶은 말"\n', encoding="utf-8")
    assert prompts.input_placeholder() == "하고 싶은 말"
    assert prompts.person_template() == prompts.DEFAULT_PERSON_TEMPLATE  # 다른 키는 기본값


def test_imagine_column_default_update_and_migration():
    sid = store.create_session()["id"]
    assert store.get_session(sid)["imagine"] == 0
    store.update_session(sid, imagine=1)
    assert store.get_session(sid)["imagine"] == 1
    c = db.connect()
    try:
        c.execute("ALTER TABLE talk_sessions DROP COLUMN imagine")  # 옛 스키마 흉내
        init_talk_schema(c)
        init_talk_schema(c)
    finally:
        c.close()
    assert store.get_session(sid)["imagine"] == 0


def test_sets_copy_previous_and_are_separate():
    """새 세트는 마지막 세트의 프로필·인물을 복사해 시작하고, 이후 수정은 서로 영향이 없다."""
    store.set_profile(1, persona="성격1", emphasis="가나")
    store.add_person(1, "철수", "", "동료")
    s2 = store.create_set()
    assert s2 == {"id": s2["id"], "name": "세트 2", "session_count": 0}
    assert store.get_profile(s2["id"]) == store.get_profile(1)
    assert [p["name"] for p in store.list_persons(s2["id"])] == ["철수"]
    store.set_profile(s2["id"], persona="성격2")
    store.add_person(s2["id"], "영희", "", "")
    s3 = store.create_set(" 밤 ")  # 마지막(2번) 세트를 복사한다
    assert s3["name"] == "밤"
    assert store.get_profile(s3["id"])["persona"] == "성격2"
    assert [p["name"] for p in store.list_persons(s3["id"])] == ["철수", "영희"]
    assert store.get_profile(1)["persona"] == "성격1"
    assert [p["name"] for p in store.list_persons(1)] == ["철수"]
    assert store.rename_set(s2["id"], "낮") is True
    assert store.rename_set(9999, "x") is False
    assert [s["name"] for s in store.list_sets()] == ["세트 1", "낮", "밤"]


def test_session_set_and_delete_set_moves_sessions():
    s2 = store.create_set()["id"]
    a = store.create_session()  # 세트를 빼면 첫 세트
    b = store.create_session(s2)
    assert a["set_id"] == 1 and store.get_session(b["id"])["set_id"] == s2
    assert {s["id"]: s["set_id"] for s in store.list_sessions()} == {a["id"]: 1, b["id"]: s2}
    with pytest.raises(ValueError):
        store.create_session(9999)
    store.add_person(s2, "철수", "", "")
    assert store.delete_set(1) == s2  # 1번을 쓰던 대화는 남은 첫 세트로 옮긴다
    assert store.get_session(a["id"])["set_id"] == s2
    assert store.first_set_id() == s2
    with pytest.raises(ValueError):
        store.delete_set(s2)  # 마지막 세트
    assert [s["session_count"] for s in store.list_sets()] == [2]


def test_schema_migrates_profile_without_sets():
    """세트 도입 전 DB — 프로필·인물·대화가 1번 세트로 옮겨진다."""
    c = db.connect()
    try:
        for t in ("talk_profile", "talk_sets"):
            c.execute(f"DROP TABLE {t}")
        c.execute(
            "CREATE TABLE talk_profile (key TEXT PRIMARY KEY, value TEXT NOT NULL, "
            "updated_at TEXT NOT NULL)"
        )
        c.execute("INSERT INTO talk_profile VALUES('persona', '옛 성격', 't')")
        c.execute("ALTER TABLE talk_persons DROP COLUMN set_id")
        c.execute("INSERT INTO talk_persons(name, info, updated_at) VALUES('철수', '', 't')")
        c.execute("ALTER TABLE talk_sessions DROP COLUMN set_id")
        c.execute("INSERT INTO talk_sessions(title, created_at, updated_at) VALUES('', 't', 't')")
        c.commit()
        init_talk_schema(c)
        init_talk_schema(c)
        names = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    finally:
        c.close()
    assert "talk_profile_old" not in names
    assert store.list_sets() == [{"id": 1, "name": "세트 1", "session_count": 1}]
    assert store.get_profile(1)["persona"] == "옛 성격"
    assert [p["name"] for p in store.list_persons(1)] == ["철수"]
    store.set_profile(store.create_set()["id"], persona="새 성격")
    assert store.get_profile(1)["persona"] == "옛 성격"


def test_set_api_routes():
    """세트·프로필·새 대화 API — set_id 를 빼면 첫 세트, 없는 세트는 404, 마지막 세트 삭제는 409."""
    from fastapi.testclient import TestClient

    from apps.api.main import app

    c = TestClient(app)
    s2 = c.post("/api/talk/sets", json={}).json()["id"]
    assert c.put(f"/api/talk/profile?set_id={s2}", json={"me": "둘"}).json() == {"ok": True}
    assert c.get(f"/api/talk/profile?set_id={s2}").json()["me"] == "둘"
    assert c.get("/api/talk/profile").json()["set_id"] == 1
    assert c.get("/api/talk/profile?set_id=9999").status_code == 404
    assert c.post(f"/api/talk/persons?set_id={s2}", json={"name": "철수"}).status_code == 200
    assert c.get("/api/talk/profile").json()["persons"] == []
    assert c.post("/api/talk/sessions").json()["set_id"] == 1  # 본문 없이도 된다
    sid = c.post("/api/talk/sessions", json={"set_id": s2}).json()["id"]
    assert c.get(f"/api/talk/sessions/{sid}").json()["set_id"] == s2
    assert c.put(f"/api/talk/sets/{s2}", json={"name": "밤"}).json() == {"ok": True}
    assert c.delete("/api/talk/sets/1").json() == {"ok": True, "moved_to": s2}
    assert c.delete(f"/api/talk/sets/{s2}").status_code == 409
    assert c.get("/api/talk/sets").json()["sets"] == [{"id": s2, "name": "밤", "session_count": 2}]
