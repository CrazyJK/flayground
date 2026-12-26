"""지시 편집 — 한글 메모를 편집 모델이 잘 따르는 영문 지시문으로 옮긴다.

무엇을: 화면에서 한글로 적은 "바꿀 것"·"지킬 것"을 영문 편집 지시문으로 바꾼다.
왜: 편집 모델은 영어, 그중에서도 편집 동사(Change·Keep …)로 시작하는 짧은 문장을 가장 잘 따른다.
    그래서 단순 번역이 아니라 작성 규칙(한 문장에 지시 하나, 괄호·must·draw 금지 등)을 함께 준다.
입출력: 한글(또는 한영이 섞인) 여러 줄 -> 영문 지시문 여러 줄. 모델은 번역에 쓰는 Ollama 모델
    (`models.translator_llm`)이고, 규칙·예시는 대화 형식(system · 예시 문답 · 실제 메모)으로 준다.
"""

from __future__ import annotations

import httpx

from packages.ollama import ollama_url
from packages.photo.edit import EditError
from packages.settings import load_config

_RULES = """\
You rewrite a user's notes (mostly Korean) into English instructions for an image-editing model.
Rules:
- Output only the English instructions. No explanations, no quotes, no Korean.
- Write one short sentence per instruction, one sentence per line, in the order of the notes.
- If a note line starts with "- ", start its output line with "- " too.
- Say "her" or "his" when the notes mention a woman or a man, otherwise say "the person".
- Be literal and specific. Do not add details that are not in the notes, and do not drop any.
- Do not use the words "must" or "draw", and do not use parentheses.
- A note line that is already English stays as it is."""

# 종류별 안내와 예시 문답(메모 -> 지시문) — 예시가 있어야 작은 모델도 형식을 지킨다
_KINDS: dict[str, tuple[str, str, str]] = {
    "change": (
        "These notes say what to CHANGE in the photo. Start each sentence with an editing verb "
        "such as Change, Replace, Add, Remove or Make.",
        "배경은 노을 지는 해변으로\n여자 상의는 하얀 셔츠",
        "Change the background to a beach at sunset.\nChange her top to a white shirt.",
    ),
    "keep": (
        "These notes say what must STAY THE SAME in the photo. Start each sentence with Keep, "
        'Leave or Preserve, and end it with "exactly as they are" or "unchanged".',
        "여자 얼굴이랑 머리 모양은 그대로\n자세와 구도 유지",
        "Leave her facial features and hairstyle unchanged.\n"
        "Keep the pose and the composition exactly as they are.",
    ),
}


def to_instruction(text: str, kind: str) -> str:
    """한글 메모를 영문 편집 지시문으로 옮긴다.

    Args:
        text: 한글(또는 한영이 섞인) 메모 — 줄마다 지시 하나.
        kind: "change"(바꿀 것) 또는 "keep"(지킬 것) — 문장을 시작하는 동사가 달라진다.

    Returns:
        영문 지시문(줄마다 문장 하나).

    Raises:
        EditError: 번역 모델을 부르지 못했거나 빈 답을 받았을 때.
    """
    guide, sample, answer = _KINDS[kind]
    cfg = load_config()
    try:
        r = httpx.post(
            ollama_url("/api/chat"),
            json={
                "model": cfg["models"]["translator_llm"],
                "messages": [
                    {"role": "system", "content": f"{_RULES}\n{guide}"},
                    {"role": "user", "content": sample},
                    {"role": "assistant", "content": answer},
                    {"role": "user", "content": text.strip()},
                ],
                "stream": False,
                "think": False,  # 생각 단계가 기본으로 켜진 모델은 꺼야 지시문만 나온다
                "options": {"temperature": 0.1, "num_predict": 1024},
            },
            timeout=180.0,
        )
        r.raise_for_status()
        out = (r.json().get("message", {}).get("content") or "").strip()
    except httpx.HTTPError as e:
        raise EditError(f"번역 모델을 부르지 못했습니다(Ollama 확인): {e}") from e
    if not out:
        raise EditError("번역 모델이 빈 답을 돌려줬습니다")
    return out
