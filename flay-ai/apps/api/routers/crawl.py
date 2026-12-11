"""크롤링 API — Hermes Agent 에 수집을 지시하고, 수집된 포스트를 조회한다.

구성: 웹(/crawl) -> 이 라우터 -> Hermes API 서버(로컬) -> 스킬 스크립트 -> flay-web 수집기.
수집 결과와 본 기록은 flay-web 백엔드와 공유하는 SQLite(packages/crawl/store.py)에서 직접 읽는다.

엔드포인트(prefix=/api/crawl):
  GET  /status        Hermes·flay-web 연결 상태 + 수집 잡 상태
  POST /run           {prompt} -> Hermes 실행, 진행 이벤트를 SSE 로 중계 — localhost 전용
  GET  /posts         수집된 포스트 목록(본 기록·보유 여부 포함)
  PUT  /seen/{opus}   '봤음' 기록 — localhost 전용
"""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncGenerator
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from apps.api.sse import HEARTBEAT_FRAME, SSE_HEADERS, sse_frame
from packages.crawl import store
from packages.settings import load_config, repo_path

router = APIRouter(prefix="/api/crawl", tags=["crawl"])
log = logging.getLogger(__name__)

# Hermes 실행 이벤트 -> 화면 tool 이벤트의 phase
_TOOL_PHASE = {"tool.started": "started", "tool.completed": "completed", "tool.failed": "failed"}


class RunRequest(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=2000, description="Hermes 에 보낼 지시")


def _localhost_only(request: Request) -> None:
    client_host = request.client.host if request.client else ""
    if client_host not in ("127.0.0.1", "localhost", "::1", "ai.kamoru.jk"):
        raise HTTPException(403, "this crawl endpoint is localhost-only")


def _cfg() -> dict[str, Any]:
    return load_config()["crawl"]


def _hermes_headers() -> dict[str, str]:
    """Hermes 데이터 폴더의 .env 에서 API_SERVER_KEY 를 읽어 인증 헤더를 만든다.

    키를 config.yaml 에 복제하지 않기 위해 Hermes 가 쓰는 파일을 그대로 읽는다.
    """
    env_path = repo_path(_cfg()["hermes_home"]) / ".env"
    for line in env_path.read_text(encoding="utf-8").splitlines():
        if line.startswith("API_SERVER_KEY="):
            return {"Authorization": "Bearer " + line.split("=", 1)[1].strip()}
    raise HTTPException(503, "Hermes API 키(API_SERVER_KEY)가 설정되어 있지 않습니다")


def _skill_instructions() -> str:
    """스킬 본문(SKILL.md, frontmatter 제외)을 읽어 실행 지시문으로 만든다.

    Hermes 실행 API 에는 스킬을 지정하는 인자가 없어, 스킬 본문을 그 실행의 추가 지시문으로 넣는다.
    본문의 {{SKILL_DIR}} 은 스킬 폴더의 절대 경로로 바꾼다.
    """
    skill_dir = repo_path(f"hermes/skills/{_cfg()['hermes_skill']}")
    text = (skill_dir / "SKILL.md").read_text(encoding="utf-8")
    if text.startswith("---"):
        text = text.split("---", 2)[2]
    return text.strip().replace("{{SKILL_DIR}}", skill_dir.as_posix())


@router.get("/status")
async def status() -> dict[str, Any]:
    """Hermes API 서버와 flay-web 백엔드의 응답 여부, flay-web 수집 잡 상태."""
    cfg = _cfg()
    hermes_up = False
    collect: dict[str, Any] | None = None
    async with httpx.AsyncClient(timeout=3.0) as client:
        try:
            hermes_up = (await client.get(cfg["hermes_url"] + "/health")).status_code == 200
        except httpx.HTTPError:
            pass
    # flay-web 은 로컬 자체 서명 인증서 — 공유 인증서 파일을 신뢰 앵커로 쓴다
    cert = str(repo_path(load_config()["server"]["ssl_certfile"]))
    try:
        async with httpx.AsyncClient(timeout=3.0, verify=cert) as client:
            r = await client.get(cfg["flay_web"] + "/api/v1/crawling/collect/status")
            if r.status_code == 200:
                collect = r.json()
    except (httpx.HTTPError, OSError):
        pass
    return {
        "hermes": {"up": hermes_up, "model": cfg["hermes_model"]},
        "flayWeb": {"up": collect is not None},
        "collect": collect,
    }


async def _run_events(prompt: str) -> AsyncGenerator[bytes, None]:
    """Hermes 에 실행을 요청하고 그 이벤트 스트림을 화면용 SSE 프레임으로 바꿔 내보낸다.

    Hermes 이벤트(tool.started/completed/failed, message.delta, run.completed/failed,
    approval.request) -> {"type": start|tool|token|done|error}. 승인이 필요한 명령은
    화면에 승인 기능이 없으므로 실행을 중단시킨다. 클라이언트가 끊기면 실행도 중단한다.
    """
    cfg = _cfg()
    base = cfg["hermes_url"]
    run_id: str | None = None
    finished = False
    try:
        headers = _hermes_headers()
        async with httpx.AsyncClient(timeout=30.0, headers=headers) as client:
            r = await client.post(
                base + "/v1/runs",
                json={
                    "input": prompt,
                    "model": cfg["hermes_model"],
                    "instructions": _skill_instructions(),
                    # 명령 1회 실행·결과 보고뿐이라 생각 단계는 끈다(응답 지연만 늘어남)
                    "model_options": {"reasoning_effort": "none"},
                },
            )
            r.raise_for_status()
            run_id = r.json()["run_id"]
            yield sse_frame({"type": "start", "runId": run_id})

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
                    elif name == "run.completed":
                        finished = True
                        yield sse_frame({"type": "done", "text": ev.get("output") or ""})
                        return
                    elif name == "run.failed":
                        finished = True
                        yield sse_frame({"type": "error", "message": str(ev.get("error") or "실행 실패")})
                        return
                    elif name == "approval.request":
                        command = str(ev.get("command") or ev.get("description") or "")[:300]
                        yield sse_frame({
                            "type": "error",
                            "message": f"승인이 필요한 명령이라 중단했습니다: {command}",
                        })
                        return
    except HTTPException as e:
        finished = True
        yield sse_frame({"type": "error", "message": str(e.detail)})
    except (httpx.HTTPError, OSError, KeyError) as e:
        log.warning("hermes run failed: %s", e)
        yield sse_frame({"type": "error", "message": f"Hermes 호출 실패: {e}"})
    finally:
        if run_id and not finished:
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
        _run_events(req.prompt), media_type="text/event-stream", headers=SSE_HEADERS
    )


@router.get("/posts")
def posts(
    unseen: bool = Query(True, description="본 기록이 없는 포스트만"),
    limit: int = Query(60, ge=1, le=200),
    offset: int = Query(0, ge=0),
    oldest: bool = Query(False, description="오래된 것부터(기본은 최신순)"),
    context: int = Query(0, ge=0, le=50, description="가장 오래된 안 본 포스트보다 과거인 포스트 건수"),
) -> dict[str, Any]:
    """수집된 포스트 목록."""
    return store.list_posts(
        unseen=unseen, limit=limit, offset=offset, oldest=oldest, context=context
    )


@router.put("/seen/{opus}")
def seen(opus: str, request: Request) -> dict[str, Any]:
    """품번을 '봤음'으로 기록한다."""
    _localhost_only(request)
    try:
        return store.mark_seen(opus)
    except FileNotFoundError as e:
        raise HTTPException(503, "크롤링 저장소가 아직 없습니다(flay-web 에서 한 번 실행 필요)") from e
