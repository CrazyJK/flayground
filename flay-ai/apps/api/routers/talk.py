"""대화(talk) API 라우터.

- GET/POST /api/talk/sessions, GET/PUT/DELETE /api/talk/sessions/{id}
- POST /api/talk/sessions/{id}/messages    (SSE) 사용자 메시지(첨부 포함) + 답변 생성
- POST /api/talk/upload                    사진·동영상 업로드(multipart) → asset URL
- GET  /static/talk-assets/{name}          첨부 파일 서빙
- POST /api/talk/sessions/{id}/regenerate  (SSE) 마지막 답변 다시 생성
- POST /api/talk/sessions/{id}/continue    (SSE) 마지막 답변 뒤에 답을 하나 더 생성
- POST /api/talk/sessions/{id}/summarize   지금까지 대화를 요약으로 정리(수동 요약)
- GET/POST /api/talk/sets, PUT/DELETE /api/talk/sets/{id}   설정 세트(프로필 칸 + 인물 묶음)
- GET/PUT /api/talk/profile?set_id=, POST /api/talk/persons?set_id=, PUT/DELETE /api/talk/persons/{id}
  (set_id 를 빼면 첫 세트)

SSE 이벤트: status(state=describing|summarizing) / token(text) /
done(message, user_message, tokens) / error(message).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import uuid
from collections.abc import AsyncGenerator
from typing import Any

from fastapi import APIRouter, Body, HTTPException, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from apps.api.routers._gpu import keep_only
from packages.settings import load_config
from packages.talk import prompts, store
from packages.talk.chat import route_talk, summarize_now

log = logging.getLogger(__name__)
router = APIRouter()
# 대화가 쓰는 모델(LLM·임베딩) — 답을 만들기 전에 이것만 GPU 에 남긴다
_KEEP = ("ollama", "embed")

# 한 메시지당 첨부 상한
MAX_ATTACHMENTS = 8
# 업로드 허용 타입(content-type → (종류, 확장자)). 확장자 폴백도 같은 집합.
_UPLOAD_TYPES = {
    "image/jpeg": ("image", "jpg"),
    "image/png": ("image", "png"),
    "image/webp": ("image", "webp"),
    "image/gif": ("image", "gif"),
    "video/mp4": ("video", "mp4"),
    "video/webm": ("video", "webm"),
    "video/quicktime": ("video", "mov"),
}
_EXT_KIND = {ext: kind for kind, ext in _UPLOAD_TYPES.values()} | {"jpeg": "image"}
# 업로드된 asset 이름(sha1.확장자) — 메시지의 attachments URL 검증·서빙용
_ASSET_RE = re.compile(r"^[0-9a-f]{40}\.(jpg|png|webp|gif|mp4|webm|mov)$")


class MessageRequest(BaseModel):
    content: str = ""
    attachments: list[str] = Field(
        default_factory=list,
        description="업로드된 asset URL(/static/talk-assets/..), 최대 8개",
    )


class SessionCreateRequest(BaseModel):
    set_id: int | None = Field(default=None, description="적용할 설정 세트(빼면 첫 세트)")


class SetRequest(BaseModel):
    name: str = ""


class SessionUpdateRequest(BaseModel):
    title: str | None = None
    imagine: bool | None = Field(default=None, description="'상상해서 답하기' 스위치")


class ProfileRequest(BaseModel):
    """프로필 저장 요청 — 보낸 항목만 바꾼다."""

    persona: str | None = None
    me: str | None = None
    imagine: str | None = Field(default=None, description="상상 지시문(비우면 기본값 사용)")
    imagine_tail: str | None = Field(
        default=None, description="상상 모드에서 마지막 말 뒤에 붙는 지시(비우면 기본값 사용)"
    )
    emphasis: str | None = Field(
        default=None, description="화면에서 강조색으로 칠할 단어 목록(쉼표·줄바꿈 구분)"
    )


class PersonRequest(BaseModel):
    name: str
    nickname: str = ""
    info: str = ""


def _sse_bytes(ev: dict[str, Any]) -> bytes:
    return ("data: " + json.dumps(ev, ensure_ascii=False, default=str) + "\n\n").encode()


def _valid_attachments(urls: list[str]) -> list[dict[str, Any]]:
    """메시지의 attachments 검증 — 업로드돼 있는 talk_assets 파일만 [{kind, url}] 로 돌려준다."""
    out: list[dict[str, Any]] = []
    for url in urls[:MAX_ATTACHMENTS]:
        name = url.rsplit("/", 1)[-1]
        if not url.startswith(store.ASSET_URL_PREFIX) or not _ASSET_RE.match(name):
            continue
        if (store.assets_dir() / name).exists():
            out.append({"kind": _EXT_KIND[name.rsplit(".", 1)[-1]], "url": url})
    return out


def _stream(
    session_id: int,
    user_text: str | None,
    cont: bool = False,
    attachments: list[dict[str, Any]] | None = None,
) -> StreamingResponse:
    """route_talk 이벤트를 SSE 로 변환."""

    async def sse() -> AsyncGenerator[bytes, None]:
        try:
            async for ev in route_talk(session_id, user_text, cont, attachments):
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


def _set_id(set_id: int | None) -> int:
    """요청의 세트 id 확인 — None 이면 첫 세트, 없는 세트면 404."""
    if set_id is None:
        return store.first_set_id()
    if not store.get_set(set_id):
        raise HTTPException(404, "set not found")
    return set_id


@router.get("/api/talk/sessions")
def talk_sessions() -> dict[str, Any]:
    return {"sessions": store.list_sessions()}


@router.post("/api/talk/sessions")
def talk_session_create(
    req: SessionCreateRequest = Body(default_factory=SessionCreateRequest),
) -> dict[str, Any]:
    """새 대화 — 고른 설정 세트(빼면 첫 세트)를 이 대화에 고정한다."""
    return store.create_session(_set_id(req.set_id))


@router.get("/api/talk/sessions/{session_id}")
def talk_session_detail(session_id: int) -> dict[str, Any]:
    s = _require_session(session_id)
    return {
        "id": s["id"],
        "title": s["title"],
        "summary": s["summary"],
        "summary_upto": s["summary_upto"],
        "last_prompt_tokens": s["last_prompt_tokens"],
        "imagine": bool(s["imagine"]),
        "set_id": s["set_id"],
        "messages": store.list_messages(session_id),
    }


@router.put("/api/talk/sessions/{session_id}")
def talk_session_update(session_id: int, req: SessionUpdateRequest) -> dict[str, bool]:
    """대화 제목·'상상해서 답하기' 스위치 변경 — 보낸 항목만 바꾼다."""
    _require_session(session_id)
    if req.title is not None:
        store.rename_session(session_id, req.title.strip())
    if req.imagine is not None:
        store.update_session(session_id, imagine=int(req.imagine))
    return {"ok": True}


@router.delete("/api/talk/sessions/{session_id}")
def talk_session_delete(session_id: int) -> dict[str, bool]:
    store.delete_session(session_id)
    return {"ok": True}


@router.post("/api/talk/sessions/{session_id}/messages")
async def talk_message(session_id: int, req: MessageRequest):
    attachments = _valid_attachments(req.attachments)
    if not req.content.strip() and not attachments:
        raise HTTPException(422, "content is empty")
    _require_session(session_id)
    await asyncio.to_thread(keep_only, *_KEEP)
    return _stream(session_id, req.content.strip(), attachments=attachments)


@router.post("/api/talk/sessions/{session_id}/regenerate")
async def talk_regenerate(session_id: int):
    _require_session(session_id)
    await asyncio.to_thread(keep_only, *_KEEP)
    return _stream(session_id, None)


@router.post("/api/talk/sessions/{session_id}/continue")
async def talk_continue(session_id: int):
    _require_session(session_id)
    await asyncio.to_thread(keep_only, *_KEEP)
    return _stream(session_id, None, cont=True)


@router.post("/api/talk/sessions/{session_id}/summarize")
async def talk_summarize(session_id: int) -> dict[str, Any]:
    """수동 요약 — 마지막 한 쌍을 뺀 요약 안 된 원문을 요약에 합친다 → {updated, summary, summary_upto}.

    요약할 원문이 없으면 updated=false. 모델 호출이 실패하면 502.
    """
    try:
        result = await summarize_now(session_id)
    except Exception as e:
        log.exception("talk summarize error: %s", e)
        raise HTTPException(502, f"요약에 실패했습니다: {e}") from e
    if result is None:
        raise HTTPException(404, "session not found")
    return result


@router.post("/api/talk/upload")
async def talk_upload(file: UploadFile) -> dict[str, Any]:
    """사진·동영상 업로드 — multipart 스트리밍 저장 → {url, kind, bytes}.

    파일명은 내용 SHA1 + 확장자(같은 파일은 한 번만 저장). 크기 상한은 config.server 의
    upload_max_bytes(사진)·upload_video_max_bytes(동영상), 넘으면 413.
    """
    hit = _UPLOAD_TYPES.get((file.content_type or "").lower())
    if not hit:
        ext = (file.filename or "").lower().rsplit(".", 1)[-1]
        if ext in _EXT_KIND:
            hit = (_EXT_KIND[ext], "jpg" if ext == "jpeg" else ext)
    if not hit:
        raise HTTPException(415, "jpg/png/webp/gif 사진과 mp4/webm/mov 동영상만 올릴 수 있습니다")
    kind, ext = hit

    server = load_config()["server"]
    key = "upload_video_max_bytes" if kind == "video" else "upload_max_bytes"
    max_bytes = int(server[key])
    folder = store.assets_dir()
    folder.mkdir(parents=True, exist_ok=True)

    h = hashlib.sha1()
    total = 0
    tmp = folder / f".upload-{uuid.uuid4().hex}.tmp"
    try:
        with tmp.open("wb") as f:
            while chunk := await file.read(1024 * 1024):
                total += len(chunk)
                if total > max_bytes:
                    raise HTTPException(413, f"{max_bytes // (1024 * 1024)}MB 이하만 올릴 수 있습니다")
                h.update(chunk)
                f.write(chunk)
        if total == 0:
            raise HTTPException(400, "빈 파일")
        final = folder / f"{h.hexdigest()}.{ext}"
        if not final.exists():
            tmp.replace(final)
        return {"url": f"{store.ASSET_URL_PREFIX}{final.name}", "kind": kind, "bytes": total}
    finally:
        tmp.unlink(missing_ok=True)


@router.get("/static/talk-assets/{name}")
def talk_asset(name: str) -> FileResponse:
    """첨부 파일 서빙 — 업로드 규칙(sha1.확장자)에 맞는 이름만 허용한다."""
    if not _ASSET_RE.match(name):
        raise HTTPException(400, "bad name")
    p = store.assets_dir() / name
    if not p.exists():
        raise HTTPException(404, "asset not found")
    return FileResponse(str(p))


@router.get("/api/talk/sets")
def talk_sets() -> dict[str, Any]:
    return {"sets": store.list_sets()}


@router.post("/api/talk/sets")
def talk_set_create(req: SetRequest = Body(default_factory=SetRequest)) -> dict[str, Any]:
    """새 세트 — 마지막 세트의 프로필 칸과 인물을 복사해 채운다(이름을 비우면 '세트 N')."""
    return store.create_set(req.name)


@router.put("/api/talk/sets/{set_id}")
def talk_set_rename(set_id: int, req: SetRequest) -> dict[str, bool]:
    if not req.name.strip():
        raise HTTPException(422, "name is empty")
    if not store.rename_set(set_id, req.name):
        raise HTTPException(404, "set not found")
    return {"ok": True}


@router.delete("/api/talk/sets/{set_id}")
def talk_set_delete(set_id: int) -> dict[str, Any]:
    """세트 삭제 — 이 세트를 쓰던 대화는 남은 첫 세트로 옮긴다. 마지막 세트는 409."""
    _set_id(set_id)
    try:
        moved_to = store.delete_set(set_id)
    except ValueError as e:
        raise HTTPException(409, str(e)) from e
    return {"ok": True, "moved_to": moved_to}


@router.get("/api/talk/profile")
def talk_profile(set_id: int | None = None) -> dict[str, Any]:
    """세트의 프로필 칸·인물 + 칸별 기본값·입력 안내 등 화면 설정. set_id 를 빼면 첫 세트."""
    sid = _set_id(set_id)
    return {
        "set_id": sid,
        **store.get_profile(sid),
        "default_persona": prompts.DEFAULT_PERSONA,
        "default_imagine": prompts.DEFAULT_IMAGINE_PROMPT,
        "default_imagine_tail": prompts.DEFAULT_IMAGINE_TAIL,
        "person_template": prompts.person_template(),
        "input_placeholder": prompts.input_placeholder(),
        "model": load_config()["models"]["talk_llm"],
        "summarize_at_tokens": int(load_config()["talk"]["summarize_at_tokens"]),
        "persons": store.list_persons(sid),
    }


@router.put("/api/talk/profile")
def talk_profile_save(req: ProfileRequest, set_id: int | None = None) -> dict[str, bool]:
    store.set_profile(_set_id(set_id), **req.model_dump(exclude_none=True))
    return {"ok": True}


@router.post("/api/talk/persons")
def talk_person_add(req: PersonRequest, set_id: int | None = None) -> dict[str, Any]:
    if not req.name.strip():
        raise HTTPException(422, "name is empty")
    return store.add_person(_set_id(set_id), req.name, req.nickname, req.info)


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
