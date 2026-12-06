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
    assert {"talk_sessions", "talk_messages", "talk_profile", "talk_persons"} <= names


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
    assert store.get_profile() == empty
    store.set_profile(persona="성격", me="나")
    store.set_profile(persona="성격2", me="나2")
    assert store.get_profile() == empty | {"persona": "성격2", "me": "나2"}
    store.set_profile(imagine="상상")  # 넘긴 키만 바뀐다
    assert store.get_profile() == empty | {"persona": "성격2", "me": "나2", "imagine": "상상"}
    with pytest.raises(ValueError):
        store.set_profile(nope="x")
    p = store.add_person(" 철수 ", " 철이 ", "동료")
    assert p == {"id": p["id"], "name": "철수", "nickname": "철이", "info": "동료"}
    assert store.update_person(p["id"], "철수", " 철이, 수야 ", "친구") is True
    assert store.update_person(9999, "x", "", "y") is False
    assert store.list_persons() == [
        {"id": p["id"], "name": "철수", "nickname": "철이, 수야", "info": "친구"}
    ]
    store.delete_person(p["id"])
    assert store.list_persons() == []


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
    assert store.list_persons() == [{"id": 1, "name": "철수", "nickname": "", "info": "동료"}]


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
