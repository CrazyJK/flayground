"""에이전트 API — 로컬 Hermes Agent 에 일을 시키고 진행을 중계한다.

구성: 웹(/agent) -> 이 라우터 -> Hermes API 서버(로컬 전용). 어떤 모델로 실행할지는
Hermes 자신의 설정(데이터 폴더 config.yaml 의 model 절)이 정하고, 이 라우터는 지시만 넘긴다.

엔드포인트(prefix=/api/agent):
  GET  /status                   Hermes API 서버 응답 여부 + Hermes 에 설정된 모델 이름
  POST /power                    {on} -> Hermes API 서버를 켜거나 끈다 — localhost 전용
  POST /run                      {prompt, sessionId?} -> 실행, 진행 이벤트를 SSE 로 중계 — localhost 전용
  POST /runs/{run_id}/approval   {choice, requestId, generation} -> 승인 요청에 답한다 — localhost 전용
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import subprocess
from collections.abc import AsyncGenerator
from typing import Any, Literal

import anyio
import httpx
import yaml
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from apps.api.sse import HEARTBEAT_FRAME, SSE_HEADERS, sse_frame
from packages.settings import load_config, repo_path

router = APIRouter(prefix="/api/agent", tags=["agent"])
log = logging.getLogger(__name__)

# Hermes 실행 이벤트 -> 화면 tool 이벤트의 phase
_TOOL_PHASE = {"tool.started": "started", "tool.completed": "completed", "tool.failed": "failed"}
# 켜기·끄기 명령 뒤 Hermes 상태가 바뀔 때까지 기다리는 최대 시간(초)
_POWER_WAIT_SEC = 40


class PowerRequest(BaseModel):
    on: bool = Field(..., description="True 면 켜고 False 면 끈다")


class RunRequest(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=8000, description="Hermes 에 보낼 지시")
    session_id: str | None = Field(
        None, alias="sessionId", max_length=200, description="이어 갈 대화(없으면 새 대화)"
    )


class ApprovalRequest(BaseModel):
    choice: Literal["once", "deny"] = Field(..., description="이번 한 번 허용 / 거부")
    request_id: str = Field(
        ..., alias="requestId", min_length=1, max_length=200, description="approval 이벤트의 requestId"
    )
    generation: int = Field(..., description="approval 이벤트의 generation")


def _localhost_only(request: Request) -> None:
    client_host = request.client.host if request.client else ""
    if client_host not in ("127.0.0.1", "localhost", "::1", "ai.kamoru.jk"):
        raise HTTPException(403, "this agent endpoint is localhost-only")


def _cfg() -> dict[str, Any]:
    return load_config()["agent"]


def _hermes_headers() -> dict[str, str]:
    """Hermes 데이터 폴더의 .env 에서 API_SERVER_KEY 를 읽어 인증 헤더를 만든다.

    키를 config.yaml 에 복제하지 않기 위해 Hermes 가 쓰는 파일을 그대로 읽는다.
    """
    env_path = repo_path(_cfg()["hermes_home"]) / ".env"
    for line in env_path.read_text(encoding="utf-8").splitlines():
        if line.startswith("API_SERVER_KEY="):
            return {"Authorization": "Bearer " + line.split("=", 1)[1].strip()}
    raise HTTPException(503, "Hermes API 키(API_SERVER_KEY)가 설정되어 있지 않습니다")


def _hermes_model() -> str | None:
    """Hermes 설정 파일에서 기본 모델 이름을 읽는다(화면 표시용). 읽지 못하면 None."""
    try:
        text = (repo_path(_cfg()["hermes_home"]) / "config.yaml").read_text(encoding="utf-8")
        model = (yaml.safe_load(text) or {}).get("model") or {}
        return model.get("default") or model.get("model")
    except (OSError, yaml.YAMLError, AttributeError):
        return None


async def _hermes_up() -> bool:
    """Hermes API 서버가 응답하는지 확인한다."""
    async with httpx.AsyncClient(timeout=3.0) as client:
        try:
            return (await client.get(_cfg()["hermes_url"] + "/health")).status_code == 200
        except httpx.HTTPError:
            return False


@router.get("/status")
async def status() -> dict[str, Any]:
    """Hermes API 서버의 응답 여부와 Hermes 에 설정된 모델 이름."""
    return {"hermes": {"up": await _hermes_up(), "model": _hermes_model()}}


@router.post("/power")
async def power(req: PowerRequest, request: Request) -> dict[str, Any]:
    """Hermes API 서버(게이트웨이)를 켜거나 끈다.

    Hermes 의 `gateway start` / `gateway stop` 명령을 실행하고, 상태가 바뀔 때까지 기다린 뒤
    /status 와 같은 모양으로 답한다. 이미 원하는 상태면 명령을 실행하지 않는다.
    끌 때는 진행 중인 실행이 있어도 끈다(--yes).
    """
    _localhost_only(request)
    if await _hermes_up() != req.on:
        home = repo_path(_cfg()["hermes_home"])
        args = ["gateway", "start"] if req.on else ["gateway", "stop", "--yes"]
        try:
            # 출력은 받지 않는다 — start 가 띄운 게이트웨이가 파이프를 물려받으면 명령이 끝나지 않는다.
            await asyncio.to_thread(
                subprocess.run,
                [str(home / "bin" / "hermes.exe"), *args],
                env={**os.environ, "HERMES_HOME": str(home)},
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=60,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except (OSError, subprocess.TimeoutExpired) as e:
            raise HTTPException(502, f"Hermes 명령 실행 실패: {e}") from e
        for _ in range(_POWER_WAIT_SEC):
            if await _hermes_up() == req.on:
                break
            await asyncio.sleep(1)
    return await status()


async def _run_events(prompt: str, session_id: str | None) -> AsyncGenerator[bytes, None]:
    """Hermes 에 실행을 요청하고 그 이벤트 스트림을 화면용 SSE 프레임으로 바꿔 내보낸다.

    Hermes 이벤트(tool.started/completed/failed, message.delta, approval.request,
    run.completed/failed) -> {"type": start|tool|token|approval|done|error}.
    session_id 를 주면 Hermes 가 그 대화의 앞선 내용을 이어서 실행한다. start 프레임의
    sessionId 는 다음 지시에 그대로 돌려보내면 되는 값이다.
    승인 요청은 화면이 /runs/{id}/approval 로 답할 때까지 Hermes 가 기다린다.
    클라이언트가 끊기면(중지 포함) 실행도 중단한다.
    """
    base = _cfg()["hermes_url"]
    run_id: str | None = None
    finished = False
    try:
        headers = _hermes_headers()
        async with httpx.AsyncClient(timeout=30.0, headers=headers) as client:
            body: dict[str, Any] = {"input": prompt}
            if session_id:
                body["session_id"] = session_id
            r = await client.post(base + "/v1/runs", json=body)
            r.raise_for_status()
            run_id = r.json()["run_id"]
            # 새 대화면 Hermes 가 정한 세션 id 를 받아 온다(지정하지 않으면 실행 id 가 세션 id 가 된다)
            if not session_id:
                info = await client.get(f"{base}/v1/runs/{run_id}")
                session_id = (info.json().get("session_id") if info.status_code == 200 else None) or run_id
            yield sse_frame({"type": "start", "runId": run_id, "sessionId": session_id})

            async with client.stream("GET", f"{base}/v1/runs/{run_id}/events", timeout=None) as resp:
                resp.raise_for_status()
                async for line in resp.aiter_lines():
                    if line.startswith(":"):
                        yield HEARTBEAT_FRAME
                        continue
                    if not line.startswith("data:"):
                        continue
                    try:
                        ev = json.loads(line[5:])
                    except json.JSONDecodeError:
                        continue
                    name = ev.get("event")
                    if name in _TOOL_PHASE:
                        yield sse_frame({
                            "type": "tool",
                            "phase": _TOOL_PHASE[name],
                            "name": ev.get("tool") or "",
                            "preview": str(ev.get("preview") or "")[:300],
                        })
                    elif name == "message.delta":
                        yield sse_frame({"type": "token", "text": ev.get("delta") or ""})
                    elif name == "approval.request":
                        yield sse_frame({
                            "type": "approval",
                            # Hermes 는 이 두 값이 요청과 정확히 맞아야 응답을 받는다
                            "requestId": ev.get("prompt_id") or "",
                            "generation": ev.get("execution_generation"),
                            "command": str(ev.get("command") or "")[:2000],
                            "description": str(ev.get("description") or "")[:500],
                        })
                    elif name == "run.completed":
                        finished = True
                        yield sse_frame({"type": "done", "text": ev.get("output") or ""})
                        return
                    elif name == "run.failed":
                        finished = True
                        yield sse_frame({"type": "error", "message": str(ev.get("error") or "실행 실패")})
                        return
            # 종료 이벤트 없이 스트림이 닫힌 경우(Hermes 쪽에서 중단됨)
            finished = True
            yield sse_frame({"type": "error", "message": "실행이 결과 없이 끝났습니다"})
    except HTTPException as e:
        finished = True
        yield sse_frame({"type": "error", "message": str(e.detail)})
    except (httpx.HTTPError, OSError, KeyError, ValueError) as e:
        log.warning("hermes run failed: %s", e)
        yield sse_frame({"type": "error", "message": f"Hermes 호출 실패: {e}"})
    finally:
        if run_id and not finished:
            # 클라이언트가 끊겨 이 제너레이터가 취소되는 중에도 중단 요청은 끝까지 보낸다(shield).
            # 보내지 못하면 Hermes 실행이 승인 대기·재시도로 남아 모델을 계속 붙잡는다.
            with anyio.CancelScope(shield=True):
                try:
                    async with httpx.AsyncClient(timeout=5.0, headers=_hermes_headers()) as client:
                        await client.post(f"{base}/v1/runs/{run_id}/stop")
                except Exception:  # noqa: BLE001 — best-effort 정리
                    log.debug("hermes run stop failed", exc_info=True)


@router.post("/run")
async def run(req: RunRequest, request: Request) -> StreamingResponse:
    """Hermes 에 지시를 보내고 진행 이벤트를 SSE 로 돌려준다."""
    _localhost_only(request)
    return StreamingResponse(
        _run_events(req.prompt, req.session_id), media_type="text/event-stream", headers=SSE_HEADERS
    )


@router.post("/runs/{run_id}/approval")
async def approval(run_id: str, req: ApprovalRequest, request: Request) -> dict[str, bool]:
    """실행 중 에이전트가 낸 승인 요청(위험할 수 있는 명령 등)에 답한다."""
    _localhost_only(request)
    body = {
        "request_id": req.request_id,
        "execution_generation": req.generation,
        "choice": req.choice,
    }
    try:
        async with httpx.AsyncClient(timeout=10.0, headers=_hermes_headers()) as client:
            r = await client.post(f"{_cfg()['hermes_url']}/v1/runs/{run_id}/approval", json=body)
    except httpx.HTTPError as e:
        raise HTTPException(502, f"Hermes 호출 실패: {e}") from e
    if r.status_code >= 400:
        raise HTTPException(r.status_code, f"승인 응답 실패: {r.text[:300]}")
    return {"ok": True}
