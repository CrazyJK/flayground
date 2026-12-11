"""route_talk 단위 테스트 — Ollama 호출(_stream_chat/_complete)은 가짜로 대체, 임시 DB 사용."""

import asyncio

import pytest

from packages.indexer import db
from packages.talk import chat, prompts, store
from packages.talk.schema import init_talk_schema


@pytest.fixture(autouse=True)
def tmp_db(tmp_path, monkeypatch):
    path = tmp_path / "talk_chat_test.db"
    monkeypatch.setattr(db, "db_path", lambda: path)
    c = db.connect()
    init_talk_schema(c)
    c.close()


class Fake:
    """가짜 Ollama: 호출 기록 + 지정한 답/토큰 수 반환."""

    def __init__(self, monkeypatch, reply="응, 그랬구나.", tokens=(100, 20), summary="요약문"):
        self.chat_calls: list[list[dict]] = []
        self.temperatures: list[float] = []
        self.summary_calls: list[list[dict]] = []
        self.reply = reply
        self.tokens = tokens
        self.summary = summary
        self.summary_truncated = False
        self.digest = "뭉친 글"
        self.digest_calls: list[list[dict]] = []
        self.summary_fails = False
        outer = self

        async def stream_chat(messages, temperature):
            outer.chat_calls.append(messages)
            outer.temperatures.append(temperature)
            yield {"message": {"content": outer.reply[:2]}}
            yield {
                "message": {"content": outer.reply[2:]},
                "done": True,
                "prompt_eval_count": outer.tokens[0],
                "eval_count": outer.tokens[1],
            }

        async def complete(messages, max_tokens):
            if messages[0]["content"] == prompts.DIGEST_PROMPT:
                outer.digest_calls.append(messages)
                return outer.digest, False
            outer.summary_calls.append(messages)
            if outer.summary_fails:
                raise RuntimeError("boom")
            return outer.summary, outer.summary_truncated

        monkeypatch.setattr(chat, "_stream_chat", stream_chat)
        monkeypatch.setattr(chat, "_complete", complete)


def run(session_id, text, cont=False):
    async def go():
        return [ev async for ev in chat.route_talk(session_id, text, cont)]

    return asyncio.run(go())


def _fill(sid, n=12):
    """user/assistant 번갈아 n 개 저장 → id 목록."""
    return [
        store.add_message(sid, "user" if i % 2 == 0 else "assistant", f"m{i}")["id"]
        for i in range(n)
    ]


def test_turn_messages_and_done(monkeypatch):
    fake = Fake(monkeypatch)
    sid = store.create_session()["id"]
    events = run(sid, "오늘 고기 먹었어.")
    assert [e["type"] for e in events] == ["token", "token", "done"]
    msgs = fake.chat_calls[0]
    assert [m["role"] for m in msgs] == ["system", "user"]
    assert msgs[-1]["content"] == "오늘 고기 먹었어."
    done = events[-1]
    assert done["message"]["content"] == "응, 그랬구나."
    assert done["user_message"]["content"] == "오늘 고기 먹었어."
    assert done["tokens"] == 120
    s = store.get_session(sid)
    assert s["title"] == "오늘 고기 먹었어."
    assert s["last_prompt_tokens"] == 120


def test_only_after_summary_upto_is_sent(monkeypatch):
    fake = Fake(monkeypatch)
    sid = store.create_session()["id"]
    m1 = store.add_message(sid, "user", "옛날 말")
    store.add_message(sid, "assistant", "옛날 답")
    store.update_session(sid, summary="앞부분 요약", summary_upto=m1["id"] + 1)
    run(sid, "새 말")
    msgs = fake.chat_calls[0]
    assert [m["content"] for m in msgs[1:]] == ["새 말"]
    assert "앞부분 요약" in msgs[0]["content"]


def test_summarize_when_over_threshold(monkeypatch):
    fake = Fake(monkeypatch)
    keep = chat.load_config()["talk"]["keep_recent"]
    sid = store.create_session()["id"]
    ids = _fill(sid)
    store.update_session(sid, last_prompt_tokens=10**6)
    events = run(sid, "마지막 말")
    assert events[0] == {"type": "status", "state": "summarizing"}
    assert len(fake.summary_calls) == 1
    # 12 + 이번 user 1 = 13개 중 최근 keep 개는 원문으로 남고 앞부분이 요약됨
    all_ids = ids + [events[-1]["user_message"]["id"]]
    s = store.get_session(sid)
    assert s["summary"] == "요약문"
    assert s["summary_upto"] == all_ids[-keep - 1]
    assert s["last_prompt_tokens"] == 120  # 이번 답 기준으로 다시 저장
    assert len(fake.chat_calls[0][1:]) == keep


def test_no_summary_under_threshold(monkeypatch):
    fake = Fake(monkeypatch)
    sid = store.create_session()["id"]
    _fill(sid)
    store.update_session(sid, last_prompt_tokens=1)
    events = run(sid, "말")
    assert not fake.summary_calls
    assert all(e["type"] != "status" for e in events)


def test_summary_failure_still_answers(monkeypatch):
    fake = Fake(monkeypatch)
    fake.summary_fails = True
    sid = store.create_session()["id"]
    _fill(sid)
    store.update_session(sid, last_prompt_tokens=10**6)
    events = run(sid, "말")
    assert events[-1]["type"] == "done"
    assert store.get_session(sid)["summary_upto"] == 0


def test_regenerate_replaces_assistant(monkeypatch):
    fake = Fake(monkeypatch, reply="다시 한 답")
    sid = store.create_session()["id"]
    store.add_message(sid, "user", "질문")
    store.add_message(sid, "assistant", "예전 답")
    events = run(sid, None)
    assert events[-1]["type"] == "done"
    assert events[-1]["user_message"] is None
    msgs = store.list_messages(sid)
    assert [(m["role"], m["content"]) for m in msgs] == [
        ("user", "질문"),
        ("assistant", "다시 한 답"),
    ]
    assert [m["role"] for m in fake.chat_calls[0]] == ["system", "user"]


def test_regenerate_without_user_is_error(monkeypatch):
    Fake(monkeypatch)
    sid = store.create_session()["id"]
    assert run(sid, None)[-1]["type"] == "error"


def test_continue_adds_assistant_after_assistant(monkeypatch):
    fake = Fake(monkeypatch, reply="이어서 한 말")
    sid = store.create_session()["id"]
    store.add_message(sid, "user", "질문")
    store.add_message(sid, "assistant", "첫 답")
    events = run(sid, None, cont=True)
    assert events[-1]["type"] == "done"
    assert events[-1]["user_message"] is None
    # 이어 말하기 지시는 모델 입력에만 붙고 저장되지 않는다
    sent = fake.chat_calls[0]
    assert [m["role"] for m in sent] == ["system", "user", "assistant", "user"]
    assert sent[-1]["content"] == prompts.CONTINUE_PROMPT
    assert [(m["role"], m["content"]) for m in store.list_messages(sid)] == [
        ("user", "질문"),
        ("assistant", "첫 답"),
        ("assistant", "이어서 한 말"),
    ]


def test_continue_without_assistant_is_error(monkeypatch):
    Fake(monkeypatch)
    sid = store.create_session()["id"]
    store.add_message(sid, "user", "질문")
    assert run(sid, None, cont=True)[-1]["type"] == "error"
    assert len(store.list_messages(sid)) == 1


def test_regenerate_continued_reply(monkeypatch):
    fake = Fake(monkeypatch, reply="다시 이어 한 말")
    sid = store.create_session()["id"]
    store.add_message(sid, "user", "질문")
    store.add_message(sid, "assistant", "첫 답")
    store.add_message(sid, "assistant", "이어 한 말")
    events = run(sid, None)
    assert events[-1]["type"] == "done"
    assert fake.chat_calls[0][-1]["content"] == prompts.CONTINUE_PROMPT
    assert [m["content"] for m in store.list_messages(sid)] == ["질문", "첫 답", "다시 이어 한 말"]


def test_cancelled_stream_saves_partial(monkeypatch):
    Fake(monkeypatch)
    sid = store.create_session()["id"]

    async def go():
        gen = chat.route_talk(sid, "말")
        ev = await gen.__anext__()  # 첫 토큰만 받고 끊는다
        assert ev["type"] == "token"
        await gen.aclose()

    asyncio.run(go())
    msgs = store.list_messages(sid)
    assert [m["role"] for m in msgs] == ["user", "assistant"]
    assert msgs[-1]["content"] == "응,"


def test_attachments_are_described_and_sent_as_markers(monkeypatch):
    fake = Fake(monkeypatch)
    seen = []

    def describe_image(path):
        seen.append(("image", path.name))
        return "창가에 앉은 고양이"

    def describe_video(path):
        seen.append(("video", path.name))
        return ""  # 묘사 실패 → 마커만

    monkeypatch.setattr(chat, "describe_image_file", describe_image)
    monkeypatch.setattr(chat, "describe_video", describe_video)
    sid = store.create_session()["id"]
    atts = [
        {"kind": "image", "url": store.ASSET_URL_PREFIX + "a.jpg"},
        {"kind": "video", "url": store.ASSET_URL_PREFIX + "b.mp4"},
    ]

    async def go():
        return [ev async for ev in chat.route_talk(sid, "", attachments=atts)]

    events = asyncio.run(go())
    assert events[0] == {"type": "status", "state": "describing"}
    assert seen == [("image", "a.jpg"), ("video", "b.mp4")]
    # 저장: 본문은 그대로(빈 문자열), 묘사는 attachments 에
    saved = store.list_messages(sid)[0]
    assert saved["content"] == ""
    assert [a["caption"] for a in saved["attachments"]] == ["창가에 앉은 고양이", ""]
    assert events[-1]["user_message"]["attachments"] == saved["attachments"]
    assert store.get_session(sid)["title"] == "사진"
    # 모델 입력: 마커 줄 + system 끝의 안내
    sent = fake.chat_calls[0]
    assert sent[1]["content"] == "[사진: 창가에 앉은 고양이]\n[동영상]"
    assert sent[0]["content"].endswith(prompts.MEDIA_NOTE)


def test_no_media_note_without_attachments(monkeypatch):
    fake = Fake(monkeypatch)
    sid = store.create_session()["id"]
    run(sid, "말")
    assert prompts.MEDIA_NOTE not in fake.chat_calls[0][0]["content"]


def test_summarize_now_keeps_last_pair(monkeypatch):
    fake = Fake(monkeypatch)
    sid = store.create_session()["id"]
    ids = _fill(sid, 6)
    store.update_session(sid, last_prompt_tokens=300)
    r = asyncio.run(chat.summarize_now(sid))
    assert r == {"updated": True, "summary": "요약문", "summary_upto": ids[-3]}
    assert len(fake.summary_calls) == 1
    assert "m3" in fake.summary_calls[0][1]["content"]
    assert "m4" not in fake.summary_calls[0][1]["content"]  # 마지막 한 쌍은 요약에 넣지 않는다
    assert store.get_session(sid)["last_prompt_tokens"] == 0
    # 다음 턴의 모델 입력에는 남긴 한 쌍과 새 말만 들어간다
    run(sid, "새 말")
    assert [m["content"] for m in fake.chat_calls[0][1:]] == ["m4", "m5", "새 말"]
    assert "요약문" in fake.chat_calls[0][0]["content"]


def test_summary_events_are_bounded_and_older_lines_digested(monkeypatch):
    """[있었던 일]은 최근 summary_keep_events 줄만 남고, 넘친 줄은 '그 전' 한 줄로 뭉쳐진다."""
    facts, topic, events = prompts.SUMMARY_HEADERS
    keep = chat.load_config()["talk"]["summary_keep_events"]
    lines = [f"- 일{i}" for i in range(keep + 3)]
    # 모델이 순서를 바꿔 [있었던 일]을 가운데에 써도 저장할 때 맨 뒤로 맞춘다
    fake = Fake(monkeypatch, summary=f"{facts}\n- 사실\n\n{events}\n" + "\n".join(lines) + f"\n\n{topic}\n- 화제")
    sid = store.create_session()["id"]
    _fill(sid, 6)
    asyncio.run(chat.summarize_now(sid))
    saved = store.get_session(sid)["summary"]
    assert saved == (
        f"{facts}\n- 사실\n\n{topic}\n- 화제\n\n{events}\n"
        + prompts.DIGEST_PREFIX + "뭉친 글\n" + "\n".join(lines[3:])
    )
    assert fake.digest_calls[0][1]["content"] == "\n".join(lines[:3])


def test_truncated_summary_drops_unfinished_line(monkeypatch):
    """응답 상한에서 끊긴 요약은 쓰다 만 마지막 줄을 버리고, 앞의 항목은 그대로 둔다."""
    facts, topic, events = prompts.SUMMARY_HEADERS
    fake = Fake(monkeypatch, summary=f"{facts}\n- 사실\n\n{topic}\n- 화제\n\n{events}\n- 일1\n- 일2 쓰다 만")
    fake.summary_truncated = True
    sid = store.create_session()["id"]
    _fill(sid, 6)
    asyncio.run(chat.summarize_now(sid))
    assert store.get_session(sid)["summary"] == f"{facts}\n- 사실\n\n{topic}\n- 화제\n\n{events}\n- 일1"
    assert fake.digest_calls == []


def test_summarize_now_nothing_to_do(monkeypatch):
    fake = Fake(monkeypatch)
    sid = store.create_session()["id"]
    _fill(sid, 2)
    r = asyncio.run(chat.summarize_now(sid))
    assert r == {"updated": False, "summary": "", "summary_upto": 0}
    assert not fake.summary_calls
    assert asyncio.run(chat.summarize_now(10**6)) is None  # 없는 세션


def test_emphasis_words_are_sent_as_vocabulary(monkeypatch):
    """설정의 강조 단어가 있으면 system 끝에 '쓰는 말' 블록이 붙고, 없으면 붙지 않는다."""
    fake = Fake(monkeypatch)
    sid = store.create_session()["id"]
    run(sid, "안녕")
    assert prompts.VOCAB_NOTE not in fake.chat_calls[0][0]["content"]
    store.set_profile(1, emphasis="가나, 다라\n마바")
    run(sid, "안녕")
    assert fake.chat_calls[1][0]["content"].endswith(prompts.VOCAB_NOTE + "\n단어: 가나, 다라, 마바")


def test_imagine_switch_changes_system_and_temperature(monkeypatch):
    fake = Fake(monkeypatch)
    cfg = chat.load_config()["talk"]
    sid = store.create_session()["id"]
    run(sid, "카페에 왔어")
    assert fake.chat_calls[0][0]["content"].endswith(prompts.FACT_NOTE)  # 꺼짐: 지어내지 말라는 한 줄
    assert fake.temperatures[0] == cfg["temperature"]
    store.update_session(sid, imagine=1)
    run(sid, "자리가 없네")
    assert fake.chat_calls[1][0]["content"].endswith(prompts.DEFAULT_IMAGINE_PROMPT)
    # 마지막 사용자 말 뒤에만 지시가 붙고, 저장된 메시지는 그대로다
    assert fake.chat_calls[1][-1]["content"] == "자리가 없네\n\n" + prompts.DEFAULT_IMAGINE_TAIL
    assert fake.chat_calls[1][1]["content"] == "카페에 왔어"
    assert [m["content"] for m in store.list_messages(sid) if m["role"] == "user"][-1] == "자리가 없네"
    assert prompts.FACT_NOTE not in fake.chat_calls[1][0]["content"]
    assert fake.temperatures[1] == cfg["imagine_temperature"]
    # 설정에서 고친 문구가 있으면 기본값 대신 그 문구를 쓴다
    store.set_profile(1, imagine="내 상상 지시", imagine_tail="(내 끝 지시)")
    run(sid, "창가로 갔어")
    assert fake.chat_calls[2][0]["content"].endswith("내 상상 지시")
    assert fake.chat_calls[2][-1]["content"] == "창가로 갔어\n\n(내 끝 지시)"


def test_session_uses_its_own_set(monkeypatch):
    """대화는 만들 때 고른 세트의 성격·인물로 system 을 만든다."""
    fake = Fake(monkeypatch)
    store.set_profile(1, persona="첫 세트 성격")
    s2 = store.create_set()["id"]
    store.set_profile(s2, persona="둘째 세트 성격")
    store.add_person(s2, "영희", "", "")
    run(store.create_session()["id"], "안녕")
    run(store.create_session(s2)["id"], "안녕")
    first, second = fake.chat_calls[0][0]["content"], fake.chat_calls[1][0]["content"]
    assert "첫 세트 성격" in first and "영희" not in first
    assert "둘째 세트 성격" in second and "- 영희" in second
