"""사진 → 영상의 "직접 지시" 지시문 번역 — 한글 지시문을 영문으로 옮긴다.

왜: 영상 생성 모델은 영문 지시문으로 학습했다. 화면의 번역 버튼이 부르고, 사람이 결과를 확인한 뒤 만든다.
어떻게: 로컬 모델(`models.vision`, Ollama)에 묻는다.
"""

from __future__ import annotations

import re
from typing import Any

import httpx

from packages.ollama import ollama_url
from packages.photo.edit import EditError
from packages.settings import load_config

HANGUL = re.compile("[가-힣]")
_TRANSLATE = (
    "You translate notes for a video generation model. Translate the user's note into plain, "
    "literal English sentences in the present tense. Keep every detail, add nothing. "
    "Output only the English text."
)


def _ask(messages: list[dict[str, Any]], tokens: int) -> str:
    """모델에게 묻고 답을 받는다.

    Args:
        messages: Ollama 대화 형식의 글.
        tokens: 답의 최대 길이(토큰).

    Raises:
        EditError: 모델을 부르지 못했거나, 답이 비었거나, 최대 길이에서 잘렸을 때.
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
        reply = r.json()
        out = (reply.get("message", {}).get("content") or "").strip()
    except httpx.HTTPError as e:
        raise EditError(f"지시문을 번역하는 모델을 부르지 못했습니다(Ollama 확인): {e}") from e
    if not out:
        raise EditError("지시문을 번역하는 모델이 빈 답을 돌려줬습니다")
    if reply.get("done_reason") == "length":
        raise EditError("지시문이 길어 번역이 중간에 잘렸습니다 — 지시문을 줄여 주세요")
    return out


def to_english(prompt: str) -> str:
    """한글이 섞인 지시문을 영문으로 옮긴다. 한글이 없으면 그대로 돌려준다.

    Args:
        prompt: 화면에서 적은 지시문.

    Raises:
        EditError: 모델을 부르지 못했거나 번역이 잘렸을 때.
    """
    if not HANGUL.search(prompt):
        return prompt
    return _ask(
        [{"role": "system", "content": _TRANSLATE}, {"role": "user", "content": prompt}], 512
    )
