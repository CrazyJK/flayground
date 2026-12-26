"""첨부 이미지 분석(VLM). 일기 챗에 올린 사진을 비전 모델로 한국어 묘사.

일기 챗 모델(diary_llm)에는 이미지를 직접 넣지 않고, 이미지가 붙은 턴은 여기서
config.models.vision(무검열 멀티모달)으로 묘사를 만든다.
그 묘사는 ① 검색용 content('[사진: ...]')에 합류해 회상 가능하게 하고,
② 일기 텍스트 모델이 사진에 공감하는 답을 하도록 컨텍스트로 쓰인다.
"""

from __future__ import annotations

import base64
import io
import logging
import subprocess
import tempfile
from pathlib import Path

import httpx
from PIL import Image

from packages.diary.htmlutil import to_base64_payload
from packages.diary.prompts import vision_describe_prompt
from packages.ollama import ollama_url
from packages.settings import load_config

log = logging.getLogger(__name__)

# 비전 모델은 사진 해상도만큼 토큰을 쓴다(원본 한 장이 4천 토큰을 넘기도 함) — 긴 변을 이만큼으로
# 줄여 보내고(장당 약 600토큰), 여러 장이 한 번에 들어가도록 컨텍스트를 넉넉히 잡는다.
_MAX_SIDE = 896
_NUM_CTX = 8192


def describe_images(images: list[str], prompt: str | None = None) -> str:
    """첨부 이미지(여러 장)를 한 번에 보고 한국어 묘사 텍스트(한 줄) 반환. 실패 시 ''.

    images: data URL 또는 순수 base64 문자열 리스트.
    prompt 미지정 시 prompts.vision_describe_prompt()(=diary_prompts.yaml override) 사용.
    """
    if not images:
        return ""
    prompt = prompt or vision_describe_prompt()
    cfg = load_config()
    model = cfg["models"].get("vision")
    if not model:
        log.warning("config.models.vision 미설정 — 이미지 묘사 생략")
        return ""
    url = ollama_url("/api/chat")
    b64s: list[str] = []
    for img in images:
        if not img:
            continue
        payload = to_base64_payload(img)
        try:
            im = Image.open(io.BytesIO(base64.b64decode(payload))).convert("RGB")
            im.thumbnail((_MAX_SIDE, _MAX_SIDE))
            buf = io.BytesIO()
            im.save(buf, "JPEG", quality=90)
            payload = base64.b64encode(buf.getvalue()).decode()
        except (OSError, ValueError) as e:  # PIL 이 못 여는 형식은 원본 그대로 보낸다
            log.warning("이미지 축소 실패(원본 전송): %s", e)
        b64s.append(payload)
    try:
        with httpx.Client() as hc:
            r = hc.post(
                url,
                json={
                    "model": model,
                    "messages": [{"role": "user", "content": prompt, "images": b64s}],
                    "stream": False,
                    "think": False,  # 생각 단계를 꺼야 빠르게 답함
                    "options": {"temperature": 0.3, "num_predict": 256, "num_ctx": _NUM_CTX},
                },
                timeout=180.0,
            )
            r.raise_for_status()
            msg = r.json().get("message") or {}
            # 줄바꿈을 공백으로 — 묘사는 '[사진: …]' 마커와 title 속성에 한 줄로 들어간다
            return " ".join((msg.get("content") or "").split())
    except Exception as e:
        log.warning("이미지 묘사 실패: %s", e)
        return ""


def describe_image_file(path: str | Path, prompt: str | None = None) -> str:
    """디스크의 이미지 파일 한 장을 비전 모델로 묘사(회상 시 일기 사진 설명용). 실패 시 ''."""
    try:
        b64 = base64.b64encode(Path(path).read_bytes()).decode()
    except OSError as e:
        log.warning("일기 이미지 읽기 실패 %s: %s", path, e)
        return ""
    return describe_images([b64], prompt=prompt)


def _video_duration(path: Path) -> float:
    """ffprobe 로 동영상 길이(초). 실패 시 0."""
    try:
        r = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "csv=p=0", str(path)],
            capture_output=True, text=True, timeout=30,
        )
        return float(r.stdout.strip())
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return 0.0


def describe_video(path: str | Path, prompt: str | None = None) -> str:
    """동영상 키프레임(10%/50%/90% 지점)을 뽑아 VLM 으로 한 번에 묘사. 실패 시 ''.

    일기 챗 동영상 첨부용 — 묘사는 content('[동영상: ...]')에 합류해 회상 검색 가능.
    ffmpeg/ffprobe 부재·추출 실패 시 조용히 '' (첨부 자체는 마커만으로 저장됨).
    """
    p = Path(path)
    if not p.exists():
        return ""
    dur = _video_duration(p)
    positions = [dur * r for r in (0.1, 0.5, 0.9)] if dur > 1 else [0.0]
    b64s: list[str] = []
    with tempfile.TemporaryDirectory() as td:
        for i, ss in enumerate(positions):
            out = Path(td) / f"kf{i}.jpg"
            try:
                subprocess.run(
                    ["ffmpeg", "-v", "error", "-ss", f"{ss:.2f}", "-i", str(p),
                     "-frames:v", "1", "-q:v", "3", "-y", str(out)],
                    capture_output=True, timeout=60,
                )
            except (OSError, subprocess.TimeoutExpired) as e:
                log.warning("동영상 키프레임 추출 실패 %s@%.1fs: %s", p.name, ss, e)
                continue
            if out.exists() and out.stat().st_size > 0:
                b64s.append(base64.b64encode(out.read_bytes()).decode())
    if not b64s:
        return ""
    return describe_images(b64s, prompt=prompt)
