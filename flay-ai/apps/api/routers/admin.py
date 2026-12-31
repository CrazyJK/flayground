"""관리자 API 라우터 — 모니터링 대시보드 + 인덱서 작업 트리거.

엔드포인트:
  GET  /api/admin/dashboard          전체 시스템 현황 한 번에 조회
  GET  /api/admin/jobs               실행 중·완료 작업 목록
  POST /api/admin/jobs/{job}         인덱서 작업 시작
  POST /api/admin/gpu/release        GPU 에 올라간 모델 모두 내리기
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
import subprocess
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException, Request

from apps.api import indexer_jobs
from apps.api.deps import require_local
from apps.api.indexer_jobs import ALLOWED_JOBS, GPU_JOBS, PIPELINE_DEFS, running_jobs
from apps.api.routers import _gpu
from apps.api.routers._gpu import MODELS, gpu_busy
from packages.indexer.db import connect
from packages.indexer.state import load_state
from packages.settings import load_config

router = APIRouter(prefix="/api/admin", tags=["admin"])
log = logging.getLogger(__name__)


def _localhost_only(request: Request) -> None:
    """로컬 접속이 아니면 403."""
    require_local(request, "admin endpoints are localhost-only")


# ---------------------------------------------------------------------------
# 대시보드
# ---------------------------------------------------------------------------


@router.get("/dashboard")
async def dashboard(request: Request) -> dict[str, Any]:
    """Qdrant · SQLite · Ollama · GPU 모델 · 인덱서 현황을 한 번에 반환."""
    _localhost_only(request)
    qdrant_data, sqlite_data, ollama_data, gpu_data, indexer_data = await asyncio.gather(
        asyncio.to_thread(_qdrant_stats),
        asyncio.to_thread(_sqlite_stats),
        _ollama_stats(),
        asyncio.to_thread(_gpu_stats),
        asyncio.to_thread(_indexer_stats),
    )
    return {
        "qdrant": qdrant_data,
        "sqlite": sqlite_data,
        "ollama": ollama_data,
        "gpu": gpu_data,
        "indexer": indexer_data,
        "jobs": dict(running_jobs),
    }


@router.get("/monitor")
async def monitor(request: Request) -> dict[str, Any]:
    """초당 폴링용 — 시스템 지표(CPU/RAM/GPU/VRAM)만. 전부 로컬이라 매우 가볍다.

    Qdrant/Ollama 처럼 느리게 변하는(그리고 매초 찌르면 아까운) 항목은 /services 로
    분리해 저빈도 폴링한다. 무거운 SQLite 전체 집계는 /dashboard(수동·초기) 전용.
    """
    _localhost_only(request)
    return {"system": await asyncio.to_thread(_system_stats)}


@router.get("/services")
async def services(request: Request) -> dict[str, Any]:
    """저빈도 폴링용(평소 5초·작업중 2초) — Qdrant·Ollama·GPU 모델 카드 + 인덱서 진행 + 작업 상태.

    Ollama/Qdrant 를 1초 폴링(system)과 분리해, 모델 서버/벡터 DB 를 매초 찌르지 않는다.
    인덱서 집계(SQLite COUNT 6개 + Qdrant points)는 가벼워 이 주기에 포함해도 부담 적다.
    """
    _localhost_only(request)
    qdrant_data, ollama_data, gpu_data, indexer_data = await asyncio.gather(
        asyncio.to_thread(_qdrant_stats),
        _ollama_stats(),
        asyncio.to_thread(_gpu_stats),
        asyncio.to_thread(_indexer_stats),
    )
    return {
        "qdrant": qdrant_data,
        "ollama": ollama_data,
        "gpu": gpu_data,
        "indexer": indexer_data,
        "jobs": dict(running_jobs),
    }


@router.post("/gpu/release")
async def release_gpu(request: Request) -> dict[str, bool]:
    """GPU 에 올라간 모델을 모두 내린다 — Ollama LLM, 이 서버가 올려 둔 모델, 쉬고 있는 사진 편집 엔진.

    GPU 잡(영상 잡·사진 편집·인덱서)이 도는 중이면 아무것도 내리지 않고 409 로 사유를 준다.
    내린 모델은 다음에 그 기능을 쓸 때 다시 올라간다. 결과는 바로 `services` 이벤트로 나간다.
    """
    _localhost_only(request)
    # 도는 잡이 없으면 gpu_busy 가 모델을 전부 내린다(남길 모델을 주지 않았으므로)
    if busy := await asyncio.to_thread(gpu_busy):
        raise HTTPException(409, busy)
    # 순환 import 방지: admin_events 가 이 모듈을 import 하므로 지연 import
    from apps.api.routers.admin_events import kick_services

    kick_services()
    return {"ok": True}


# ---------------------------------------------------------------------------
# 인덱서 작업
# ---------------------------------------------------------------------------


# 시작·재개의 상태 확인과 실행을 한 요청씩 처리한다 — GPU 확인을 기다리는 사이 같은 잡이 두 번 뜨지 않게
_control_lock = asyncio.Lock()


async def _require_gpu_free(job: str) -> None:
    """GPU 를 쓰는 인덱서 잡이면, 다른 GPU 잡이 도는 동안 409 로 막는다.

    여기서는 GPU 모델을 내리지 않는다 — 인덱서 단계가 시작할 때 Ollama 모델을 스스로 내린다.
    """
    if job in GPU_JOBS and (busy := await asyncio.to_thread(gpu_busy, *MODELS)):
        raise HTTPException(409, busy)


@router.get("/jobs")
def list_jobs(request: Request) -> dict[str, Any]:
    """현재 메모리에 보관된 작업 상태 목록 반환."""
    _localhost_only(request)
    return {"jobs": dict(running_jobs)}


@router.post("/jobs/{job}")
async def start_job(job: str, request: Request) -> dict[str, Any]:
    """인덱서 CLI 작업을 서브프로세스로 실행한다.

    이미 실행 중이면 중복 실행하지 않고 현재 상태를 반환한다.
    """
    _localhost_only(request)
    if job not in ALLOWED_JOBS:
        raise HTTPException(
            400,
            f"알 수 없는 작업: '{job}'. 허용 목록: {sorted(ALLOWED_JOBS)}",
        )

    async with _control_lock:
        info = running_jobs.get(job)
        if info and info.get("status") == "running":
            return {"status": "already_running", "job": job, "pid": info.get("pid")}
        # 파이프라인(증분/전체)은 한 번에 하나만 — 동시 실행 시 OCR 등 단계가 중복 서브프로세스로
        # 떠 자원 충돌·중복 처리가 나므로, 다른 파이프라인이 실행 중이면 거부한다(프론트 버튼 비활성화의 백엔드 보강).
        if job in PIPELINE_DEFS and (other := indexer_jobs.running_pipeline()):
            raise HTTPException(
                409, f"이미 '{other}' 파이프라인이 실행 중입니다. 완료 후 다시 시도하세요."
            )
        await _require_gpu_free(job)
        return indexer_jobs.start(job)


@router.post("/jobs/{job}/pause")
async def pause_job(job: str, request: Request) -> dict[str, Any]:
    """실행 중인 파이프라인을 일시정지한다.

    현재 단계 서브프로세스를 terminate 하고 paused 상태로 둔다. WAL + 단계별 증분(완료분
    commit) 덕에 데이터는 손상 없이 보존되고, 재개 시 멈춘 단계부터 재실행하며 완료분은 skip.
    """
    _localhost_only(request)
    if job not in PIPELINE_DEFS:
        raise HTTPException(400, "일시정지는 파이프라인(증분/전체)만 지원합니다.")
    info = running_jobs.get(job)
    if not info or info.get("status") != "running":
        raise HTTPException(409, "실행 중인 파이프라인이 아닙니다.")
    indexer_jobs.pause(job)
    return {"status": "pausing", "job": job}


@router.post("/jobs/{job}/resume")
async def resume_job(job: str, request: Request) -> dict[str, Any]:
    """일시정지된 파이프라인을 멈춘 단계부터 재개한다(증분이라 완료분은 건너뜀)."""
    _localhost_only(request)
    if job not in PIPELINE_DEFS:
        raise HTTPException(400, "재개는 파이프라인(증분/전체)만 지원합니다.")
    async with _control_lock:
        info = running_jobs.get(job)
        if not info or info.get("status") != "paused":
            raise HTTPException(409, "일시정지 상태가 아닙니다.")
        # 다른 파이프라인이 실행 중이면 거부(동시 실행 방지)
        if other := indexer_jobs.running_pipeline():
            raise HTTPException(409, f"이미 '{other}' 파이프라인이 실행 중입니다.")
        await _require_gpu_free(job)
        start = indexer_jobs.resume(job)
    return {"status": "resumed", "job": job, "from_step": start}


# ---------------------------------------------------------------------------
# 내부 수집 함수
# ---------------------------------------------------------------------------

# Qdrant 클라이언트 캐시 — SSE 샘플러가 초 단위로 재사용하므로 매 호출 생성 금지.
# 조회 실패 시 _reset_qdrant_client() 로 버리고 다음 호출에서 재연결한다.
_qdrant_client_cache: Any = None


def _qdrant_client():
    global _qdrant_client_cache
    if _qdrant_client_cache is None:
        from qdrant_client import QdrantClient

        cfg = load_config()
        _qdrant_client_cache = QdrantClient(url=cfg["server"]["qdrant"])
    return _qdrant_client_cache


def _reset_qdrant_client() -> None:
    global _qdrant_client_cache
    qc, _qdrant_client_cache = _qdrant_client_cache, None
    if qc is not None:
        try:
            qc.close()
        except Exception:
            pass


# Ollama용 httpx 클라이언트 캐시 — 커넥션 재사용(keep-alive)
_ollama_client_cache: httpx.AsyncClient | None = None


def _ollama_http() -> httpx.AsyncClient:
    global _ollama_client_cache
    if _ollama_client_cache is None or _ollama_client_cache.is_closed:
        _ollama_client_cache = httpx.AsyncClient(timeout=5.0)
    return _ollama_client_cache


async def close_cached_clients() -> None:
    """lifespan 종료 시 캐시된 클라이언트를 정리한다."""
    global _ollama_client_cache
    c, _ollama_client_cache = _ollama_client_cache, None
    if c is not None and not c.is_closed:
        await c.aclose()
    _reset_qdrant_client()


def _qdrant_stats() -> dict[str, Any]:
    """Qdrant 컬렉션별 포인트 수·상태·벡터 차원을 조회한다.

    qdrant-client 버전마다 CollectionInfo 속성이 달라지므로 getattr 로 안전하게 접근한다.
    - vectors_count  : v1.7 이하 — 전체 벡터 수 (points × 벡터 수)
    - indexed_vectors_count : v1.7+ — HNSW 인덱스에 들어간 벡터 수
    둘 다 없으면 points_count 를 대신 사용한다.
    """
    try:
        qc = _qdrant_client()
        cols = qc.get_collections().collections
        result: list[dict[str, Any]] = []
        for col in cols:
            try:
                info = qc.get_collection(col.name)
                points: int = getattr(info, "points_count", None) or 0
                # vectors_count 는 일부 버전에만 있음 — 없으면 points_count 로 대체
                vectors: int = (
                    getattr(info, "vectors_count", None)
                    or getattr(info, "indexed_vectors_count", None)
                    or points
                )
                # 벡터 차원 (named vectors 지원 고려)
                dim: int | None = None
                try:
                    params = info.config.params  # type: ignore[union-attr]
                    if hasattr(params, "vectors"):
                        v = params.vectors
                        if hasattr(v, "size"):
                            dim = int(v.size)
                        elif isinstance(v, dict):
                            first = next(iter(v.values()), None)
                            if first and hasattr(first, "size"):
                                dim = int(first.size)
                except Exception:
                    pass
                result.append(
                    {
                        "name": col.name,
                        "points_count": points,
                        "vectors_count": vectors,
                        "dim": dim,
                        "status": str(info.status),
                    }
                )
            except Exception as e:
                result.append({"name": col.name, "error": str(e)})
        return {"available": True, "collections": result}
    except Exception as e:
        log.warning("qdrant stats error: %s", e)
        _reset_qdrant_client()
        return {"available": False, "error": str(e), "collections": []}


def _sqlite_stats() -> dict[str, Any]:
    """SQLite 테이블별 레코드 수를 조회한다.

    sqlite_master 에서 동적으로 테이블 목록을 가져오므로
    스키마가 바뀌어도 자동 반영된다.
    """
    try:
        conn = connect()
        try:
            raw_tables = conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
            ).fetchall()
            tables: list[dict[str, Any]] = []
            for row in raw_tables:
                name: str = row["name"]
                # FTS 내부 보조 테이블은 제외
                if (
                    any(
                        name.startswith(p)
                        for p in (
                            "sqlite_",
                            "videos_fts_",
                            "videos_fts_content",
                            "videos_fts_data",
                            "videos_fts_docsize",
                            "videos_fts_idx",
                            "videos_fts_config",
                        )
                    )
                    or name == "videos_fts"
                ):
                    continue
                try:
                    count: int = conn.execute(f"SELECT COUNT(*) FROM [{name}]").fetchone()[0]
                    tables.append({"name": name, "count": count})
                except Exception:
                    tables.append({"name": name, "count": -1})

            # FTS5 가상 테이블은 별도로 추가
            try:
                fts_count: int = conn.execute("SELECT COUNT(*) FROM videos_fts").fetchone()[0]
                tables.append({"name": "videos_fts", "count": fts_count, "note": "FTS5"})
            except Exception:
                pass

            # 쿼리 로그 최근 24h 건수 추가 정보
            try:
                import time as _time

                cutoff = int(_time.time()) - 86400
                recent_queries: int = conn.execute(
                    "SELECT COUNT(*) FROM query_log WHERE ts >= ?", (cutoff,)
                ).fetchone()[0]
            except Exception:
                recent_queries = 0

            return {"available": True, "tables": tables, "recent_queries_24h": recent_queries}
        finally:
            conn.close()
    except Exception as e:
        log.warning("sqlite stats error: %s", e)
        return {"available": False, "error": str(e), "tables": []}


# 모델 capabilities 는 정적이라 /api/show 로 1회만 조회해 캐시 (매 폴링마다 호출 방지)
_OLLAMA_CAPS: dict[str, list[str]] = {}


def _is_permanent(expires_at: str | None) -> bool:
    """expires_at(ISO) 의 연도가 먼 미래(>=2100)면 keep_alive=-1 영구 상주로 간주."""
    if not expires_at or len(expires_at) < 4:
        return False
    try:
        return int(expires_at[:4]) >= 2100
    except ValueError:
        return False


async def _ollama_stats() -> dict[str, Any]:
    """Ollama REST API로 설치된 모델 목록과 현재 로드된 모델을 조회한다.

    - /api/tags  : 설치된 모델 목록
    - /api/ps    : 현재 VRAM에 로드된 모델 (Ollama 0.1.33+)
    - /api/show  : 모델 capabilities (vision/tools/thinking/audio) — 정적이라 1회 캐시
    """
    try:
        cfg = load_config()
        base_url: str = cfg["server"]["ollama"]
        client = _ollama_http()  # 캐시된 AsyncClient (keep-alive 재사용)
        tags_resp = await client.get(f"{base_url}/api/tags")
        models: list[dict] = []
        if tags_resp.status_code == 200:
            models = tags_resp.json().get("models", [])

        running: list[dict] = []
        try:
            ps_resp = await client.get(f"{base_url}/api/ps")
            if ps_resp.status_code == 200:
                running = ps_resp.json().get("models", [])
        except Exception:
            pass

        # capabilities: 캐시에 없는 모델만 /api/show 1회 조회 (정적 정보)
        for m in models:
            nm = m.get("name", "")
            if nm and nm not in _OLLAMA_CAPS:
                try:
                    sh = await client.post(f"{base_url}/api/show", json={"model": nm})
                    _OLLAMA_CAPS[nm] = (
                        sh.json().get("capabilities") or [] if sh.status_code == 200 else []
                    )
                except Exception:
                    _OLLAMA_CAPS[nm] = []

        # 로드된 모델은 **정확한 이름**으로만 매칭한다.
        # (base 이름 매칭은 같은 모델의 다른 태그 e2b/e4b 를 서로 오탐해 둘 다 '로드중'으로
        #  표시하던 버그의 원인 — 제거함)
        running_map: dict[str, dict] = {}
        for m in running:
            nm = m.get("name") or m.get("model") or ""
            if nm:
                running_map[nm] = m

        slim_models = []
        for m in models:
            mname: str = m.get("name", "")
            details: dict = m.get("details", {})
            run_info = running_map.get(mname)
            expires_at = run_info.get("expires_at") if run_info else None
            slim_models.append(
                {
                    "name": mname,
                    "size": m.get("size"),
                    "modified_at": m.get("modified_at"),
                    # details 필드: parameter_size, quantization_level, family 등
                    "parameter_size": details.get("parameter_size"),
                    "quantization": details.get("quantization_level"),
                    "family": details.get("family"),
                    "capabilities": _OLLAMA_CAPS.get(mname, []),
                    # VRAM 로드 상태 (정확한 이름 매칭)
                    "loaded": run_info is not None,
                    "size_vram": run_info.get("size_vram") if run_info else None,
                    "expires_at": expires_at,
                    # keep_alive=-1(영구 상주)이면 Ollama 가 만료를 먼 미래(예: 2318)로 설정.
                    "permanent": _is_permanent(expires_at),
                }
            )
        return {"available": True, "models": slim_models, "running_count": len(running)}
    except Exception as e:
        log.warning("ollama stats error: %s", e)
        return {"available": False, "error": str(e), "models": [], "running_count": 0}


def _gpu_stats() -> dict[str, Any]:
    """GPU 메모리를 쥔 것들 — 사진 편집 엔진, 이 서버가 올려 둔 모델, 프로세스별 VRAM.

    전체 VRAM 사용량(`_system_stats`)만으로는 무엇이 차지하는지 알 수 없어 모델·프로세스 단위로 보여 준다.
    프로세스별 VRAM 은 Windows 성능 카운터 `GPU Process Memory`(작업 관리자의 "전용 GPU 메모리"와 같은 값)에서
    읽는다 — nvidia-smi 는 Windows 에서 프로세스별 사용량을 주지 않는다.

    Returns:
        engine: {on, running, model, vram} — 편집 엔진(ComfyUI)이 켜졌는지·편집 중인지·마지막으로 돌린 모델
        api: {vram, models: [{name, loaded}]} — 이 서버 프로세스와, 올려 둘 수 있는 모델(`_gpu.loaded_models`)
        processes: [{pid, name, vram, role}] — VRAM 을 많이 쓰는 순으로 10개까지(32MB 이상).
            role 은 이 서버면 "api", 편집 엔진이면 "engine", 그 밖은 ""
        error: 프로세스별 VRAM 을 읽지 못한 사유(읽었으면 없다 — 못 읽으면 vram 은 None, processes 는 빈 목록)
        vram 은 모두 바이트.
    """
    from packages.photo import edit

    engine = edit.engine_info()
    engine_pid = engine.pop("pid")
    out: dict[str, Any] = {
        "engine": {**engine, "vram": None},
        "api": {
            "vram": None,
            "models": [{"name": n, "loaded": on} for n, on in _gpu.loaded_models().items()],
        },
        "processes": [],
    }
    try:
        import psutil
        import win32pdh  # pywin32 — qdrant-client 가 쓰는 portalocker 와 함께 설치된다

        query = win32pdh.OpenQuery()
        try:
            counter = win32pdh.AddEnglishCounter(query, r"\GPU Process Memory(*)\Dedicated Usage")
            win32pdh.CollectQueryData(query)
            items = win32pdh.GetFormattedCounterArray(counter, win32pdh.PDH_FMT_LARGE)
        finally:
            win32pdh.CloseQuery(query)
        # 인스턴스 이름은 pid_1234_luid_..._phys_0 꼴 — 한 프로세스가 여러 줄이면 더한다
        usage: dict[int, int] = {}
        for instance, value in items.items():
            m = re.match(r"pid_(\d+)_", instance)
            if m:
                usage[int(m.group(1))] = usage.get(int(m.group(1)), 0) + int(value)
        out["api"]["vram"] = usage.get(os.getpid(), 0)
        if engine_pid is not None:
            out["engine"]["vram"] = usage.get(engine_pid, 0)
        roles = {os.getpid(): "api", engine_pid: "engine"}
        for pid, vram in sorted(usage.items(), key=lambda kv: -kv[1])[:10]:
            if vram < 32 * 2**20:
                break
            try:
                name = psutil.Process(pid).name()
            except psutil.Error:  # 그새 끝난 프로세스·권한 없는 프로세스
                name = ""
            out["processes"].append(
                {"pid": pid, "name": name, "vram": vram, "role": roles.get(pid, "")}
            )
    except Exception as e:  # noqa: BLE001 — 못 읽어도 모델 목록은 보여 준다
        out["error"] = str(e)
    return out


def _system_stats() -> dict[str, Any]:
    """CPU/RAM(psutil) + GPU/VRAM/온도(nvidia-smi)를 수집한다. 경량·자주 폴링용.

    - CPU: psutil.cpu_percent(interval=None) — 직전 호출 이후 사용률(비차단).
    - GPU: nvidia-smi 1회 호출(util%, VRAM used/total MiB, 온도). 미설치 시 gpu_error.
    """
    out: dict[str, Any] = {"available": True}
    try:
        import psutil

        out["cpu_percent"] = psutil.cpu_percent(interval=None)
        out["cpu_count"] = psutil.cpu_count()
        vm = psutil.virtual_memory()
        out["ram_percent"] = vm.percent
        out["ram_used"] = int(vm.used)
        out["ram_total"] = int(vm.total)
    except Exception as e:
        out["cpu_error"] = str(e)
    try:
        r = subprocess.run(
            [
                "nvidia-smi",
                # power.draw/limit 추가 — 동일 nvidia-smi 1회 호출에 필드만 더해 부하 영향 없음
                "--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu,"
                "power.draw,power.limit,name",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if r.returncode == 0 and r.stdout.strip():
            parts = [p.strip() for p in r.stdout.strip().splitlines()[0].split(",")]
            if len(parts) >= 4:
                out["gpu_available"] = True
                out["gpu_percent"] = float(parts[0])
                out["vram_used_mib"] = float(parts[1])
                out["vram_total_mib"] = float(parts[2])
                out["gpu_temp"] = float(parts[3])
                # 일부 GPU 는 [N/A] 일 수 있음 → 개별 try
                if len(parts) >= 5:
                    try:
                        out["gpu_power_w"] = float(parts[4])
                    except ValueError:
                        pass
                if len(parts) >= 6:
                    try:
                        out["gpu_power_limit_w"] = float(parts[5])  # 전력 제한(TDP)
                    except ValueError:
                        pass
                if len(parts) >= 7:
                    out["gpu_name"] = parts[6]
    except Exception as e:
        out["gpu_error"] = str(e)
    return out


def _qdrant_points_counts() -> dict[str, int]:
    """Qdrant 컬렉션별 points_count를 {컬렉션명: 포인트수} 딕셔너리로 반환."""
    try:
        qc = _qdrant_client()
        result: dict[str, int] = {}
        for name in ("videos", "posters_clip", "poster_ocr", "faces"):
            try:
                info = qc.get_collection(name)
                result[name] = getattr(info, "points_count", 0) or 0
            except Exception:
                result[name] = 0
        return result
    except Exception:
        _reset_qdrant_client()
        return {}


def _indexer_stats() -> dict[str, Any]:
    """state.json + DB + Qdrant 집계로 인덱서 진행 현황을 반환한다.

    벡터 기반 단계(embed_text, embed_clip, ocr_posters, extract_faces)는
    Qdrant points_count를 신뢰할 수 있는 완료 수로 사용한다.
    state.json이나 SQLite 컬럼은 scan/load 재실행으로 초기화될 수 있기 때문.
    """
    try:
        state = load_state()
        conn = connect()
        try:
            total_videos: int = conn.execute("SELECT COUNT(*) FROM videos").fetchone()[0]
            total_posters: int = conn.execute("SELECT COUNT(*) FROM posters").fetchone()[0]
            total_actresses: int = conn.execute("SELECT COUNT(*) FROM actresses").fetchone()[0]
            # 실제 번역 완료 수 (title_ko 가 있는 영상)
            translated: int = conn.execute(
                "SELECT COUNT(*) FROM videos WHERE title_ko IS NOT NULL AND title_ko != ''"
            ).fetchone()[0]
            # 얼굴 클러스터 수
            face_clusters: int = conn.execute("SELECT COUNT(*) FROM face_clusters").fetchone()[0]
            labeled_clusters: int = conn.execute(
                "SELECT COUNT(*) FROM face_clusters WHERE canonical_name IS NOT NULL"
            ).fetchone()[0]
            # 캡션 완료 수 (caption 이 비어있지 않은 포스터)
            captioned: int = conn.execute(
                "SELECT COUNT(*) FROM posters WHERE caption IS NOT NULL AND caption != ''"
            ).fetchone()[0]

            # 메타 단계 처리 건수(라이브) + 얼굴 추출 완료(포스터 단위).
            # state.json 은 마지막 런의 증분 건수만 담아(예: 19/20343) 누적 진행률이 왜곡됨 →
            # poster_faces 의 DISTINCT poster_opus(얼굴이 1개+ 검출된 포스터)를 라이브로 사용한다.
            def _count(sql: str) -> int:
                try:
                    return int(conn.execute(sql).fetchone()[0])
                except Exception:
                    return 0

            history_count = _count("SELECT COUNT(*) FROM history")
            fts_count = _count("SELECT COUNT(*) FROM videos_fts")
            faces_extracted = _count("SELECT COUNT(DISTINCT poster_opus) FROM poster_faces")

        finally:
            conn.close()

        # Qdrant points_count를 벡터 단계 완료 수의 기준으로 사용
        qdrant_counts = _qdrant_points_counts()
        embed_done = qdrant_counts.get("videos", 0)
        embed_clip_done = qdrant_counts.get("posters_clip", 0)
        ocr_done = qdrant_counts.get("poster_ocr", 0)
        faces_done = faces_extracted

        pending = {
            "translate": max(0, total_videos - translated),
            "embed_text": max(0, total_videos - embed_done),
            "embed_clip": max(0, total_posters - embed_clip_done),
            "ocr_posters": max(0, total_posters - ocr_done),
            "extract_faces": max(0, total_posters - faces_done),
            "caption_posters": max(0, total_posters - captioned),
        }

        return {
            "available": True,
            "state": state.get("stages", {}),
            "totals": {
                "videos": total_videos,
                "posters": total_posters,
                "actresses": total_actresses,
                "face_clusters": face_clusters,
                "labeled_clusters": labeled_clusters,
                "history": history_count,
                "videos_fts": fts_count,
            },
            "completed": {
                "translate": translated,
                "embed_text": embed_done,
                "embed_clip": embed_clip_done,
                "ocr_posters": ocr_done,
                "extract_faces": faces_done,
                "caption_posters": captioned,
            },
            "pending": pending,
        }
    except Exception as e:
        log.warning("indexer stats error: %s", e)
        return {"available": False, "error": str(e)}
