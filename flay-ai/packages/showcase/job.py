"""연출 클립 잡 모델 — 잡 디렉토리 + status.json(단일 진실 소스).

stabilizer/enhancer 와 같은 공용 저장소(packages/jobstore.py)를 쓴다. 체인 고유 필드로 서브 잡 id
(stab_job/enh_job)를 status 에 남겨 취소·재개 시 추적한다.

레이아웃: {work_dir}/{job_id}/  ── in.mp4, trim.mp4, out.mp4, status.json
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from packages.jobstore import JobStore, new_job_id
from packages.settings import repo_path

from .config import showcase_config


def _work_root() -> Path:
    """잡 작업 폴더(없으면 만든다)."""
    p = repo_path(showcase_config()["work_dir"])
    p.mkdir(parents=True, exist_ok=True)
    return p


_store = JobStore(
    lambda: _work_root(),  # 테스트가 _work_root 를 바꿔치기할 수 있게 부를 때 찾는다
    lambda: float(showcase_config().get("retain_hours", 72) or 0),
)
job_path = _store.job_path
status_path = _store.status_path
input_path = _store.input_path
get_status = _store.get_status
set_status = _store.set_status
list_jobs = _store.list_jobs
cleanup_old_jobs = _store.cleanup_old_jobs
_write = _store.write


def new_job(params: dict[str, Any]) -> str:
    """새 잡 생성(queued). params 는 구간(start/end)+안정화·화질 옵션 dict.

    Returns:
        16자리 hex 잡 id.
    """
    job_id = new_job_id()
    now = time.time()
    _write(job_id, {
        "job_id": job_id, "status": "queued", "params": params,
        "stage": None, "progress": 0, "sub": None,
        "stab_job": None, "enh_job": None,
        "created_at": now, "updated_at": now,
        "input": None, "outputs": [], "error": None, "note": None,
    })
    return job_id


def result_name(st: dict[str, Any]) -> str:
    """결과 다운로드 파일명 — 활성 단계와 설정을 이름에 명시(ASCII 안전).

    예: showcase_2.4-7.2s_person-dejitter_4k_0.5x_60fps_region_827a70.mp4
        showcase_0-8s_background-auto_noenh_abc123.mp4
    """
    p = st.get("params") or {}
    parts = [f"{float(p.get('start', 0)):g}-{float(p.get('end', 0)):g}s"]
    if p.get("output") == "photos":  # 사진 모드: showcase_<구간>_photos<N>[_<업스케일>][_region]_<id>.zip
        parts.append(f"photos{int(p.get('photo_n', 5) or 5)}")
        up = p.get("upscale")
        if up and up != "none":
            parts.append(str(up))
        if p.get("region"):
            parts.append("region")
        return "showcase_" + "_".join(parts) + f"_{st.get('job_id', '')[:6]}.zip"
    stab = p.get("stabilize") or p.get("mode") or "person"
    if stab == "off":
        parts.append("nostab")
    else:
        parts.append(f"{stab}-{p.get('strength', 'smooth')}")
    enh = p.get("enhance", True)
    if isinstance(enh, str):
        enh = enh.lower() not in ("0", "false", "off", "no")
    if not enh:
        parts.append("noenh")
    else:
        up = p.get("upscale")
        if up and up != "none":
            parts.append(str(up))
        sp = float(p.get("speed", 1) or 1)
        if sp != 1:
            parts.append(f"{sp:g}x")
        if int(p.get("fps") or 0) == 60:
            parts.append("60fps")
        if p.get("interpolate") == "off":
            parts.append("nointerp")
    if p.get("region"):
        parts.append("region")
    if p.get("mute"):
        parts.append("mute")
    return "showcase_" + "_".join(parts) + f"_{st.get('job_id', '')[:6]}.mp4"
