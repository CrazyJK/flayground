"""대화(talk) API 라우터.

- GET/POST /api/talk/sessions, GET/PUT/DELETE /api/talk/sessions/{id}
- POST /api/talk/sessions/{id}/messages    (SSE) 사용자 메시지 + 답변 생성
- POST /api/talk/sessions/{id}/regenerate  (SSE) 마지막 답변 다시 생성
- POST /api/talk/sessions/{id}/continue    (SSE) 마지막 답변 뒤에 답을 하나 더 생성
- GET/PUT /api/talk/profile, POST/PUT/DELETE /api/talk/persons[/{id}]

SSE 이벤트: status(state=summarizing) / token(text) / done(message, user_message) / error(message).
"""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncGenerator
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from packages.settings import load_config
from packages.talk import prompts, store
from packages.talk.chat import route_talk

log = logging.getLogger(__name__)
router = APIRouter()


class MessageRequest(BaseModel):
    content: str


class TitleRequest(BaseModel):
    title: str


class ProfileRequest(BaseModel):
    persona: str = ""
    me: str = ""


class PersonRequest(BaseModel):
    name: str
    nickname: str = ""
    info: str = ""


def _sse_bytes(ev: dict[str, Any]) -> bytes:
    return ("data: " + json.dumps(ev, ensure_ascii=False, default=str) + "\n\n").encode()


def _stream(session_id: int, user_text: str | None, cont: bool = False) -> StreamingResponse:
    """route_talk 이벤트를 SSE 로 변환."""

    async def sse() -> AsyncGenerator[bytes, None]:
        try:
            async for ev in route_talk(session_id, user_text, cont):
                yield _sse_bytes(ev)
        except Exception as e:
            log.exception("talk error: %s", e)
            yield _sse_bytes({"type": "error", "message": str(e)})

    return StreamingResponse(
        sse(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"}
    )


def _require_session(session_id: int) -> dict[str, Any]:
    s = store.get_session(session_id)
    if not s:
        raise HTTPException(404, "session not found")
    return s


@router.get("/api/talk/sessions")
def talk_sessions() -> dict[str, Any]:
    return {"sessions": store.list_sessions()}


@router.post("/api/talk/sessions")
def talk_session_create() -> dict[str, Any]:
    return store.create_session()


@router.get("/api/talk/sessions/{session_id}")
def talk_session_detail(session_id: int) -> dict[str, Any]:
    s = _require_session(session_id)
    return {
        "id": s["id"],
        "title": s["title"],
        "summary": s["summary"],
        "summary_upto": s["summary_upto"],
        "messages": store.list_messages(session_id),
    }


@router.put("/api/talk/sessions/{session_id}")
def talk_session_rename(session_id: int, req: TitleRequest) -> dict[str, bool]:
    _require_session(session_id)
    store.rename_session(session_id, req.title.strip())
    return {"ok": True}


@router.delete("/api/talk/sessions/{session_id}")
def talk_session_delete(session_id: int) -> dict[str, bool]:
    store.delete_session(session_id)
    return {"ok": True}


@router.post("/api/talk/sessions/{session_id}/messages")
async def talk_message(session_id: int, req: MessageRequest):
    if not req.content.strip():
        raise HTTPException(422, "content is empty")
    _require_session(session_id)
    return _stream(session_id, req.content.strip())


@router.post("/api/talk/sessions/{session_id}/regenerate")
async def talk_regenerate(session_id: int):
    _require_session(session_id)
    return _stream(session_id, None)


@router.post("/api/talk/sessions/{session_id}/continue")
async def talk_continue(session_id: int):
    _require_session(session_id)
    return _stream(session_id, None, cont=True)


@router.get("/api/talk/profile")
def talk_profile() -> dict[str, Any]:
    return {
        **store.get_profile(),
        "default_persona": prompts.DEFAULT_PERSONA,
        "person_template": prompts.person_template(),
        "model": load_config()["models"]["talk_llm"],
        "persons": store.list_persons(),
    }


@router.put("/api/talk/profile")
def talk_profile_save(req: ProfileRequest) -> dict[str, bool]:
    store.set_profile(req.persona, req.me)
    return {"ok": True}


@router.post("/api/talk/persons")
def talk_person_add(req: PersonRequest) -> dict[str, Any]:
    if not req.name.strip():
        raise HTTPException(422, "name is empty")
    return store.add_person(req.name, req.nickname, req.info)


@router.put("/api/talk/persons/{person_id}")
def talk_person_update(person_id: int, req: PersonRequest) -> dict[str, bool]:
    if not req.name.strip():
        raise HTTPException(422, "name is empty")
    if not store.update_person(person_id, req.name, req.nickname, req.info):
        raise HTTPException(404, "person not found")
    return {"ok": True}


@router.delete("/api/talk/persons/{person_id}")
def talk_person_delete(person_id: int) -> dict[str, bool]:
    store.delete_person(person_id)
    return {"ok": True}
