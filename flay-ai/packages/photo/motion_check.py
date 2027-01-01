"""사진 → 영상의 "직접 지시" 준비 — 사진에 실제 사람이 찍혔는지 보고, 한글 지시문을 영문으로 옮긴다.

무엇을·왜:
  - 직접 지시는 사진 속 대상이 지시문대로 움직이는 영상을 만든다. 실제 사람이 하지 않은 행동을 진짜처럼 만들지
    않도록, 사람이 찍힌 사진은 받지 않는다(그림·만화·인형은 된다).
  - 영상 생성 모델은 영문 지시문으로 학습했다.
입출력: 두 일 모두 그림을 읽는 로컬 모델(`models.vision`, Ollama) 하나로 한다 — 모델을 바꿔 올리는 시간을 아낀다.
"""

from __future__ import annotations

import base64
import io
import re
from typing import Any

import httpx
from PIL import Image

from packages.ollama import ollama_url
from packages.photo.edit import EditError
from packages.settings import load_config

_LOOK = (
    "Look at the whole image, including the background and the edges. Is any real human being, or "
    "any part of a real human body (face, hand, leg, back), visible in it? Photographs and "
    "photorealistic pictures of people count as yes. Cartoons, anime, paintings, dolls and "
    "statues count as no. Answer with one word: yes or no."
)
_TRANSLATE = (
    "You translate notes for a video generation model. Translate the user's note into plain, "
    "literal English sentences in the present tense. Keep every detail, add nothing. "
    "Output only the English text."
)


def _ask(messages: list[dict[str, Any]], tokens: int) -> str:
    """모델에게 묻고 답을 받는다.

    Args:
        messages: Ollama 대화 형식의 글(그림은 images 에 base64).
        tokens: 답의 최대 길이(토큰).

    Raises:
        EditError: 모델을 부르지 못했거나 빈 답을 받았을 때.
    """
    try:
        r = httpx.post(
            ollama_url("/api/chat"),
            json={
                "model": load_config()["models"]["vision"],
                "messages": messages,
                "stream": False,
                "think": False,
                "options": {"temperature": 0, "num_predict": tokens},
            },
            timeout=180.0,
        )
        r.raise_for_status()
        out = (r.json().get("message", {}).get("content") or "").strip()
    except httpx.HTTPError as e:
        raise EditError(f"사진·지시문을 확인하는 모델을 부르지 못했습니다(Ollama 확인): {e}") from e
    if not out:
        raise EditError("사진·지시문을 확인하는 모델이 빈 답을 돌려줬습니다")
    return out


def has_real_person(photo: Image.Image) -> bool:
    """사진에 실제 사람(몸의 일부 포함)이 찍혔는지. 답이 분명한 "no" 가 아니면 찍힌 것으로 본다.

    Args:
        photo: RGB 그림.

    Raises:
        EditError: 모델을 부르지 못했을 때.
    """
    small = photo.copy()
    small.thumbnail((1024, 1024))
    buf = io.BytesIO()
    small.save(buf, "JPEG", quality=90)
    image = base64.b64encode(buf.getvalue()).decode("ascii")
    answer = _ask([{"role": "user", "content": _LOOK, "images": [image]}], 8)
    return not re.match(r"no\b", answer.lower())


def to_english(prompt: str) -> str:
    """한글이 섞인 지시문을 영문으로 옮긴다. 한글이 없으면 그대로 돌려준다.

    Args:
        prompt: 화면에서 적은 지시문.

    Raises:
        EditError: 모델을 부르지 못했을 때.
    """
    if not re.search("[가-힣]", prompt):
        return prompt
    return _ask(
        [{"role": "system", "content": _TRANSLATE}, {"role": "user", "content": prompt}], 512
    )
