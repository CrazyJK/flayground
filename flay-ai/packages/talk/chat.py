"""대화(talk) 라우팅: 매 턴 system + 최근 대화로 Ollama 에 묻고, 길어지면 오래된 원문을 요약으로 바꾼다.

요약은 두 경로로 돈다 — 입력이 커졌을 때 턴 시작에 자동으로(route_talk), 사용자가 눌렀을 때
수동으로(summarize_now). 수동 요약은 최근 원문을 거의 남기지 않아, 고친 성격·말투가 예전 답의
말버릇에 끌려가지 않고 바로 적용되게 한다. 요약의 [있었던 일]은 talk.summary_keep_events 줄까지만
그대로 두고, 넘친 오래된 줄은 한 줄로 뭉쳐 요약이 응답 상한에서 잘리지 않게 한다(_summarize).

첨부 사진·동영상은 대화 모델에 직접 넣지 않는다 — 비전 모델(config.models.vision)이 한 번 묘사하고,
그 묘사를 '[사진: …]'·'[동영상: …]' 줄로 메시지 본문 뒤에 붙여 대화 모델에 보낸다.

이벤트(SSE 로 그대로 전달): status(state=describing|summarizing) / token(text) /
done(message, user_message, tokens) / error(message). tokens 는 이번 턴의 입력+출력 토큰 수로,
talk.summarize_at_tokens 를 넘으면 다음 턴 시작 때 자동 요약이 돈다(화면의 사용량 표시에 쓴다).
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import AsyncGenerator
from typing import Any

import httpx

from packages.diary.vision import describe_image_file, describe_video
from packages.settings import load_config
from packages.talk import prompts, store

log = logging.getLogger(__name__)

# 수동 요약 때 원문 그대로 남길 최근 메시지 수 — 마지막 한 쌍(사용자 말 + 답).
# 0 이면 '다시 답하기·이어 말하기'가 이미 요약에 들어간 답을 건드리게 된다.
MANUAL_KEEP_RECENT = 2

# 오래된 [있었던 일] 줄들을 뭉친 글의 최대 토큰(두세 문장)
DIGEST_MAX_TOKENS = 200


def _ollama_url(path: str) -> str:
    return load_config()["server"]["ollama"].rstrip("/") + path


async def _stream_chat(messages: list[dict], temperature: float) -> AsyncGenerator[dict, None]:
    """Ollama /api/chat 스트리밍 — 청크(dict)를 그대로 내보낸다. 마지막 청크에 토큰 수가 들어 있다.

    Args:
        messages: 모델 입력.
        temperature: 다음 낱말을 고르는 무작위 정도(클수록 표현이 다양해진다).
    """
    cfg = load_config()
    t = cfg["talk"]
    payload = {
        "model": cfg["models"]["talk_llm"],
        "messages": messages,
        "stream": True,
        "think": False,
        "options": {
            "temperature": temperature,
            "top_p": float(t["top_p"]),
            "num_ctx": int(t["num_ctx"]),
            "num_predict": int(t["max_tokens"]),
        },
    }
    async with httpx.AsyncClient() as client:
        async with client.stream(
            "POST", _ollama_url("/api/chat"), json=payload, timeout=None
        ) as resp:
            resp.raise_for_status()
            async for line in resp.aiter_lines():
                if not line:
                    continue
                try:
                    yield json.loads(line)
                except json.JSONDecodeError:
                    continue


async def _complete(messages: list[dict], max_tokens: int) -> tuple[str, bool]:
    """Ollama /api/chat 비스트리밍 — 요약용(temperature 0.2).

    Args:
        messages: 모델에 보낼 메시지.
        max_tokens: 응답 최대 토큰(num_predict).

    Returns:
        (응답 글, 응답이 max_tokens 에서 끊겼는지).
    """
    cfg = load_config()
    t = cfg["talk"]
    payload = {
        "model": cfg["models"]["talk_llm"],
        "messages": messages,
        "stream": False,
        "think": False,
        "options": {
            "temperature": 0.2,
            "num_ctx": int(t["num_ctx"]),
            "num_predict": max_tokens,
        },
    }
    async with httpx.AsyncClient() as client:
        r = await client.post(_ollama_url("/api/chat"), json=payload, timeout=300.0)
        r.raise_for_status()
        data = r.json()
        text = ((data.get("message") or {}).get("content") or "").strip()
        return text, data.get("done_reason") == "length"


def _with_media(m: dict[str, Any]) -> str:
    """모델에 보낼 메시지 본문 — 첨부마다 '[사진: 묘사]'·'[동영상: 묘사]' 줄을 덧붙인다."""
    marks = []
    for a in m.get("attachments") or []:
        label = "동영상" if a["kind"] == "video" else "사진"
        marks.append(f"[{label}: {a['caption']}]" if a.get("caption") else f"[{label}]")
    return "\n".join(p for p in (m["content"], *marks) if p)


async def _summarize(sess: dict[str, Any], old: list[dict[str, Any]]) -> bool:
    """old(요약 안 된 원문의 앞부분)를 기존 요약에 합쳐 다시 쓰고 summary_upto 를 옮긴다.

    모델이 쓴 요약은 그대로 저장하지 않고 길이를 묶는다 — 응답 상한에서 끊긴 마지막 줄은 버리고,
    [있었던 일]은 최근 talk.summary_keep_events 줄만 그대로 두며 넘친 오래된 줄은 모델에 한 번 더 물어
    '- 그 전: …' 한 줄로 뭉친다. 세 항목 제목을 찾지 못하면 모델이 쓴 글을 그대로 저장한다.

    Args:
        sess: store.get_session 결과(기존 summary 를 읽는다).
        old: 요약에 넣을 메시지 목록(비어 있으면 안 된다).

    Returns:
        요약을 갱신했으면 True, 모델이 빈 요약을 돌려줘 그대로 두었으면 False.
    """
    transcript = "\n".join(
        f"{'사용자' if m['role'] == 'user' else '챗봇'}: {_with_media(m)}" for m in old
    )
    cfg = load_config()["talk"]
    summary, truncated = await _complete(
        [
            {"role": "system", "content": prompts.SUMMARY_PROMPT},
            {
                "role": "user",
                "content": f"[기존 요약]\n{sess['summary'] or '(없음)'}\n\n[새 대화]\n{transcript}",
            },
        ],
        int(cfg["summary_max_tokens"]),
    )
    if not summary:
        return False

    # 항목별로 나눈다 — 모델이 순서를 바꾸거나 같은 제목을 두 번 써도 제목 기준으로 모은다
    parts = re.split("(" + "|".join(re.escape(h) for h in prompts.SUMMARY_HEADERS) + ")", summary)
    sections: dict[str, list[str]] = {}
    for header, body in zip(parts[1::2], parts[2::2]):
        sections.setdefault(header, []).extend(ln for ln in body.splitlines() if ln.strip())
    if sections:
        # 상한에서 끊겼으면 마지막에 쓰던 항목의 마지막 줄은 쓰다 만 줄이다
        if truncated and len(sections[parts[-2]]) > 1:
            sections[parts[-2]].pop()
        # [있었던 일]이 길면 최근 줄만 남기고, 밀려난 오래된 줄은 한 줄로 뭉친다
        events = sections.get(prompts.EVENTS_HEADER, [])
        keep = int(cfg["summary_keep_events"])
        if len(events) > keep:
            older, recent = events[:-keep], events[-keep:]
            digest, _ = await _complete(
                [
                    {"role": "system", "content": prompts.DIGEST_PROMPT},
                    {"role": "user", "content": "\n".join(older)},
                ],
                DIGEST_MAX_TOKENS,
            )
            if digest:
                recent.insert(0, prompts.DIGEST_PREFIX + " ".join(digest.split()))
            sections[prompts.EVENTS_HEADER] = recent
        summary = "\n\n".join(
            h + "\n" + "\n".join(sections[h]) for h in prompts.SUMMARY_HEADERS if sections.get(h)
        )
    store.update_session(
        sess["id"], summary=summary, summary_upto=old[-1]["id"], last_prompt_tokens=0
    )
    return True


async def summarize_now(session_id: int) -> dict[str, Any] | None:
    """수동 요약 — 최근 MANUAL_KEEP_RECENT 개를 뺀 요약 안 된 원문을 전부 요약에 합친다.

    Args:
        session_id: talk_sessions.id.

    Returns:
        {"updated": 요약을 갱신했는지, "summary", "summary_upto"}. 세션이 없으면 None.
        요약할 원문이 없으면 모델을 부르지 않고 updated=False.
    """
    sess = store.get_session(session_id)
    if not sess:
        return None
    pending = store.list_messages(session_id, after_id=sess["summary_upto"])
    old = pending[: max(0, len(pending) - MANUAL_KEEP_RECENT)]
    updated = bool(old) and await _summarize(sess, old)
    sess = store.get_session(session_id) or sess
    return {"updated": updated, "summary": sess["summary"], "summary_upto": sess["summary_upto"]}


async def route_talk(
    session_id: int,
    user_text: str | None,
    cont: bool = False,
    attachments: list[dict[str, Any]] | None = None,
) -> AsyncGenerator[dict, None]:
    """한 턴을 처리하며 이벤트를 내보낸다.

    Args:
        session_id: talk_sessions.id.
        user_text: 문자열이면 새 턴(user 메시지 저장), None 이면 사용자 말 없이 답만 만든다.
        cont: user_text 가 None 일 때만 쓴다. False 면 '다시 답하기'(마지막 assistant 를 지우고
            다시 생성), True 면 '이어 말하기'(마지막 assistant 뒤에 답을 하나 더 만든다).
            어느 쪽이든 모델 입력의 마지막이 assistant 면 prompts.CONTINUE_PROMPT 를 덧붙인다.
        attachments: 새 턴에 붙은 첨부 [{"kind": "image"|"video", "url"}] (업로드된 파일).
            메시지를 먼저 저장한 뒤 비전 모델로 하나씩 묘사해 caption 을 채운다.

    Yields:
        status / token / done / error 이벤트 dict.
    """
    cfg = load_config()["talk"]
    saved = True  # finally 에서 부분 응답을 저장해야 하는지 판단하는 플래그
    reply = ""
    try:
        # --- 세션 확인 + 사용자 메시지 저장 -------------------------------
        sess = store.get_session(session_id)
        if not sess:
            yield {"type": "error", "message": "세션을 찾을 수 없습니다."}
            return
        user_msg: dict[str, Any] | None = None
        if user_text is not None:
            atts = [{**a, "caption": ""} for a in attachments or []]
            user_msg = store.add_message(session_id, "user", user_text, atts)
            if not sess["title"]:
                store.update_session(session_id, title=user_text.strip()[:30] or "사진")
            # --- 첨부 묘사: 비전 모델 호출은 블로킹이라 스레드에서 돌린다 --------------
            if atts:
                yield {"type": "status", "state": "describing"}
                for a in atts:
                    path = store.assets_dir() / a["url"].rsplit("/", 1)[-1]
                    describe = describe_video if a["kind"] == "video" else describe_image_file
                    a["caption"] = await asyncio.to_thread(describe, path)
                store.set_attachments(user_msg["id"], atts)
        else:
            if not cont:
                store.delete_last_assistant(session_id)
            msgs = store.list_messages(session_id)
            if cont and (not msgs or msgs[-1]["role"] != "assistant"):
                yield {"type": "error", "message": "이어 말할 답이 없습니다."}
                return
            if not msgs:
                yield {"type": "error", "message": "다시 답할 메시지가 없습니다."}
                return

        # --- 요약 갱신: 직전 입력 크기가 기준을 넘으면 오래된 원문을 요약으로 대체 ----
        if sess["last_prompt_tokens"] > int(cfg["summarize_at_tokens"]):
            pending = store.list_messages(session_id, after_id=sess["summary_upto"])
            old = pending[: max(0, len(pending) - int(cfg["keep_recent"]))]
            if old:
                yield {"type": "status", "state": "summarizing"}
                try:
                    await _summarize(sess, old)
                except Exception as e:  # 요약 실패로 대화가 끊기지 않게 한다
                    log.warning("talk 요약 실패(요약 없이 진행): %s", e)

        # --- 모델 입력 구성: system(성격·정보·인물·요약) + 요약 안 된 원문 --------
        sess = store.get_session(session_id) or sess
        # 프로필·인물은 이 대화를 만들 때 고른 설정 세트의 것을 쓴다
        profile = store.get_profile(sess["set_id"])
        imagine = bool(sess["imagine"])  # '상상해서 답하기' 스위치(대화별)
        system = prompts.build_system(
            profile["persona"], profile["me"], store.list_persons(sess["set_id"]), sess["summary"]
        )
        # 답하는 방식: 상상 모드면 상상 지시문(설정에서 비워 두면 기본값), 아니면 지난 일을 지어내지 말라는 한 줄
        system += "\n\n" + (
            (profile["imagine"].strip() or prompts.DEFAULT_IMAGINE_PROMPT)
            if imagine
            else prompts.FACT_NOTE
        )
        # 강조 단어(설정)는 화면이 칠하는 목록이자 모델이 그대로 써야 할 말이다 — 목록을 알려 다른 말로 바꾸지 않게 한다
        words = [w.strip() for w in re.split(r"[,\n]", profile["emphasis"]) if w.strip()]
        if words:
            system += "\n\n" + prompts.VOCAB_NOTE + "\n단어: " + ", ".join(words)
        history = store.list_messages(session_id, after_id=sess["summary_upto"])
        if any(m["attachments"] for m in history):
            system += "\n\n" + prompts.MEDIA_NOTE
        messages = [{"role": "system", "content": system}] + [
            {"role": m["role"], "content": _with_media(m)} for m in history
        ]
        # 마지막이 챗봇 말이면(이어 말하기) 저장하지 않는 지시를 덧붙여 혼자 말을 잇게 한다
        if history and history[-1]["role"] == "assistant":
            messages.append({"role": "user", "content": prompts.CONTINUE_PROMPT})
        # 상상 모드: 사용자의 마지막 말 뒤에 '다음 순간부터 써라'는 지시를 붙인다(저장하지 않음)
        elif history and imagine:
            messages[-1]["content"] += "\n\n" + (
                profile["imagine_tail"].strip() or prompts.DEFAULT_IMAGINE_TAIL
            )

        # --- 답변 생성(스트리밍) ------------------------------------------
        saved = False
        tokens = 0
        temperature = float(cfg["imagine_temperature"] if imagine else cfg["temperature"])
        async for chunk in _stream_chat(messages, temperature):
            text = (chunk.get("message") or {}).get("content") or ""
            if text:
                reply += text
                yield {"type": "token", "text": text}
            if chunk.get("done"):
                tokens = int(chunk.get("prompt_eval_count") or 0) + int(
                    chunk.get("eval_count") or 0
                )

        # --- 저장 + 완료 --------------------------------------------------
        reply = reply.strip()
        if not reply:
            saved = True
            yield {"type": "error", "message": "빈 응답입니다."}
            return
        assistant = store.add_message(session_id, "assistant", reply)
        saved = True
        store.update_session(
            session_id, last_prompt_tokens=tokens, updated_at=assistant["created_at"]
        )
        yield {"type": "done", "message": assistant, "user_message": user_msg, "tokens": tokens}
    except Exception as e:
        log.exception("talk error: %s", e)
        yield {"type": "error", "message": str(e)}
    finally:
        # 클라이언트가 끊어 제너레이터가 닫히면 그때까지 받은 텍스트를 저장
        if not saved and reply.strip():
            store.add_message(session_id, "assistant", reply.strip())
