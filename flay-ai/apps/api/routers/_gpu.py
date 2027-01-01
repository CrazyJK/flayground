"""GPU 상호배제 공용 — 안정화·화질개선·인덱싱 잡의 동시 실행 방지, 화면이 쓰는 모델만 GPU 에 남기기.

단일 GPU(RTX 4070 Ti 12GB)를 CUDA(인덱서·안정화)와 Vulkan(화질개선 ncnn)이 나눠 쓰므로
무거운 잡은 동시 1개만 허용한다. 배제 실패는 OOM 이 아니라 속도 저하로 나타나
감지가 어렵다(docs/flay-ai/video-enhance-plan.md §7) — 잡 시작 전에 여기서 막는 게 전부다.

이 서버는 기능마다 모델을 처음 쓸 때 GPU 에 올려 프로세스에 남겨 둔다. 그대로 두면 다른 화면의 모델이
GPU 에 다 올라가지 못해 일반 메모리로 밀려나며 크게 느려지므로(사진 편집 모델이 한 장 30초 → 십여 분),
GPU 를 쓰는 요청은 시작할 때 `keep_only` 로 그 화면이 쓰는 모델만 남긴다.
"""

from __future__ import annotations

import logging
import subprocess
import time
from collections.abc import Callable
from importlib import import_module
from typing import Any

from apps.api.indexer_jobs import GPU_JOBS, PIPELINE_DEFS, running_jobs

log = logging.getLogger(__name__)

# queued 영상 잡을 살아 있다고 보는 시간(초) — 워커 프로세스가 떠서 running 으로 바꾸기까지보다 넉넉히
QUEUED_GRACE_SECONDS = 60


def _stop_idle_engine() -> None:
    """쉬고 있는 사진 편집 엔진(ComfyUI)을 끈다 — 편집이 도는 중이면 건드리지 않는다."""
    from packages.photo import edit

    if not edit.running():
        edit.stop_engine()


def _releasers() -> dict[str, Callable[[], None]]:
    """GPU 에 남는 모델 이름 → 내려놓는 함수. 올라와 있지 않으면 각 함수는 아무 일도 하지 않는다.

    embed = 텍스트 임베딩(bge-m3), clip = 이미지 임베딩(OpenCLIP), faces = 얼굴 인식(InsightFace),
    nllb = 번역 폴백, cutout = 오려 내기(SAM2·YOLO), restore = 얼굴 복원, ollama = Ollama 에 올라온 LLM 전부,
    engine = 사진 편집 엔진(ComfyUI — 쉬고 있을 때만).
    """
    from packages.indexer import embed_clip, embed_text, faces, translate
    from packages.indexer.ollama_vram import unload_all_models
    from packages.photo import cutout
    from packages.photo import face as restore

    return {
        "embed": embed_text.release,
        "clip": embed_clip.release,
        "faces": faces.release,
        "nllb": translate.release,
        "cutout": cutout.release,
        "restore": restore.release,
        "ollama": unload_all_models,
        "engine": _stop_idle_engine,
    }


# 모델 이름 전부 — 아무것도 내리지 않으려면 keep_only(*MODELS)
MODELS = ("embed", "clip", "faces", "nllb", "cutout", "restore", "ollama", "engine")


def loaded_models() -> dict[str, bool]:
    """이 서버 프로세스가 올려 둘 수 있는 모델 이름 → 지금 올라와 있는지(관리자 화면의 "GPU 모델" 칸).

    Ollama 와 편집 엔진은 다른 프로세스라 여기 없다 — 이름은 `MODELS` 의 것과 같다.
    """
    from packages.indexer import embed_clip, embed_text, faces, translate
    from packages.photo import cutout
    from packages.photo import face as restore

    return {
        "embed": embed_text._EMB is not None,
        "clip": embed_clip._MODEL is not None,
        "faces": faces._FA is not None,
        "nllb": translate._MODEL is not None,
        "cutout": cutout._SAM is not None,
        "restore": bool(restore._SESSIONS),
    }


def keep_only(*keep: str) -> None:
    """이 요청이 쓰는 모델만 남기고, GPU 에 올라와 있는 나머지 모델을 내려놓는다.

    내린 모델은 다음에 그 기능을 쓸 때 다시 올라간다(첫 요청만 그만큼 늦다). 다른 요청이 쓰는 중인 모델은
    그 요청이 끝난 뒤에 내려가므로 잠시 기다릴 수 있다 — async 라우트에서는 `asyncio.to_thread` 로 부른다.

    Args:
        keep: 남길 모델 이름(`MODELS` 의 값). 없으면 전부 내린다.
    """
    for name, release in _releasers().items():
        if name in keep:
            continue
        try:
            release()
        except Exception as e:  # noqa: BLE001 — 내리지 못해도 요청은 진행한다(속도만 느려진다)
            log.warning("GPU 모델 내리기 실패(%s): %s", name, e)


def _video_job_active(st: dict[str, Any]) -> bool:
    """영상 잡이 GPU 를 쓰는 중이거나 곧 쓸 것인지 — 실행 중이거나, 워커가 뜨기를 기다리는(queued) 잡.

    워커가 뜨지 못하고 죽으면 queued 로 남으므로 최근에 갱신된 것만 본다.
    """
    if st.get("status") == "queued":
        return time.time() - st.get("updated_at", 0) < QUEUED_GRACE_SECONDS
    return st.get("status") == "running"


def gpu_busy(*keep: str) -> str | None:
    """실행 중이거나 막 시작하는 GPU 잡(영상 잡·사진 지시 편집·사진 영상 만들기·사진 다시 그리기·인덱서)이 있으면 사유 문자열, 없으면 None.

    None 을 돌려줄 때(= 새 잡이 시작될 때)는 `keep_only(*keep)` 로 그 잡이 쓰는 모델만 남기고 나머지
    (쉬고 있는 사진 편집 엔진 포함)를 내려 GPU 메모리를 비운다. 워커 프로세스로 도는 잡은 keep 없이 부른다.
    """
    # showcase 를 먼저 검사 — 체인 잡의 서브 잡(stabilize/enhance)보다 상위 잡으로 안내
    for label, module in (
        ("연출 클립", "packages.showcase.job"),
        ("영상 안정화", "packages.stabilizer.job"),
        ("화질 개선", "packages.enhancer.job"),
    ):
        try:
            for st in import_module(module).list_jobs():
                if _video_job_active(st):
                    return f"{label} 잡 {st['job_id']} 실행 중 — 완료 후 시도하세요."
        except Exception as e:  # noqa: BLE001 — 한 서브시스템 오류가 검사 전체를 막지 않게
            log.warning("GPU 잡 검사 실패(%s): %s", label, e)
    try:
        from packages.photo import edit as PE
        from packages.photo import motion as PM
        from packages.photo import redraw as PR

        if PM.running():  # 같은 엔진을 쓰므로 이때 PE.running() 도 참이다
            return "사진 영상 만들기 실행 중 — 완료 후 시도하세요."
        if PE.running() and PR.running():
            return "사진 다시 그리기 실행 중 — 완료 후 시도하세요."
        if PE.running():
            return "사진 지시 편집 실행 중 — 완료 후 시도하세요."
    except Exception as e:  # noqa: BLE001
        log.warning("GPU 잡 검사 실패(사진 지시 편집): %s", e)
    for job in sorted(GPU_JOBS):
        info = running_jobs.get(job)
        if info and info.get("status") == "running":
            kind = "파이프라인" if job in PIPELINE_DEFS else "작업"
            return f"인덱싱 '{job}' {kind} 실행 중 — 완료 후 시도하세요."
    keep_only(*keep)
    return None


def kill_tree(proc: subprocess.Popen) -> None:
    """워커 프로세스 트리 종료 — 워커가 띄운 ncnn/ffmpeg 자식까지(taskkill /T).

    Popen.terminate() 는 직계만 죽여 GPU 를 쥔 자식이 고아로 남는다(Windows).
    """
    if proc.poll() is None:
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                       capture_output=True)
