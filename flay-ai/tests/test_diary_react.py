"""맞장구 재요청(avoid) 메시지 구성 단위 테스트 — LLM 호출은 가짜로 대체."""

import asyncio

from packages.diary import chat, prompts


def _run_react(monkeypatch, avoid):
    """route_diary_chat 맞장구 경로를 돌려 LLM 에 넘어간 messages 를 돌려준다."""
    captured: dict = {}

    async def fake_chat(client, messages, tools, stream):
        captured["messages"] = messages

        async def gen():
            yield {"message": {"content": "그랬구나."}, "done": True}

        return gen()

    monkeypatch.setattr(chat, "_chat", fake_chat)

    async def run():
        history = [{"role": "user", "content": "오늘 고기 먹었다."}]
        return [ev async for ev in chat.route_diary_chat(None, "", history=history, avoid=avoid)]

    events = asyncio.run(run())
    assert events[-1]["type"] == "done"
    return captured["messages"]


def test_react_first_request_has_only_entry(monkeypatch):
    msgs = _run_react(monkeypatch, avoid=None)
    assert [m["role"] for m in msgs] == ["system", "user"]


def test_react_again_appends_previous_as_turns(monkeypatch):
    msgs = _run_react(monkeypatch, avoid=["첫 답.", "둘째 답."])
    assert [m["role"] for m in msgs] == ["system", "user", "assistant", "user", "assistant", "user"]
    assert [m["content"] for m in msgs if m["role"] == "assistant"] == ["첫 답.", "둘째 답."]
    assert msgs[-1]["content"] == prompts.react_again_prompt()
    # 이미 한 답을 system 에 붙이지 않는다(붙이면 모델이 그대로 베낀다)
    assert "첫 답." not in msgs[0]["content"]
