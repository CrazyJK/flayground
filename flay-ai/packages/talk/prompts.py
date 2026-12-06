"""대화(talk) 프롬프트: 기본 성격과 system 메시지 조립, 요약 지시."""

from __future__ import annotations

import yaml

from packages.settings import repo_path

# 새 인물 정보 칸에 미리 채우는 항목 틀 기본값. 실제 틀은 talk_prompts.yaml(gitignore)의
# person_template 로 바꾼다(예시: talk_prompts.example.yaml).
DEFAULT_PERSON_TEMPLATE = "기본: \n성격: \n관계: \n특징: "

# 성격·말투 기본값. 사용자가 화면에서 직접 고쳐 DB(talk_profile)에 저장하면 그 값이 우선한다.
DEFAULT_PERSONA = (
    "너는 사용자의 오랜 친구야. 반말로 2~4문장만 말해.\n"
    "사용자가 방금 한 말에 먼저 반응(맞장구)하고, 사용자가 꺼낸 화제를 이어 가. 먼저 화제를 바꾸지 마.\n"
    "판단하거나 훈계하지 마.\n"
    "한국어 문장으로만 말하고, 이모지와 마크다운은 쓰지 마."
)

# 기존 요약과 새 대화 원문을 합쳐 하나의 갱신된 요약을 쓰게 하는 지시
SUMMARY_PROMPT = (
    "아래 [기존 요약]과 [새 대화]를 합쳐, 하나의 갱신된 요약을 써라.\n"
    "출력은 반드시 다음 세 항목만, 이 제목 그대로 사용한다.\n"
    "[사용자에 대해 알게 된 것]\n"
    "[있었던 일]\n"
    "[지금 이야기 중인 화제]\n"
    "규칙:\n"
    "- 이름·날짜·숫자 같은 구체적인 사실을 빠뜨리지 마라.\n"
    "- 없는 내용을 지어내지 마라.\n"
    "- 원문의 표현 수위를 순화하거나 평가하지 말고 있는 그대로 적어라.\n"
    "- 오래되어 덜 중요한 일은 짧게 줄여라.\n"
    "- 요약 외의 설명이나 인사말은 쓰지 마라."
)

# '이어 말하기' 지시 — 저장하지 않고 그 턴의 모델 입력 끝에만 user 로 붙인다.
# 왜: 마지막이 챗봇 말인 채로 물으면 모델이 할 말이 끝났다고 보고 바로 멈추기 쉬워, 혼자 더 말하라고 알려 준다.
CONTINUE_PROMPT = (
    "(사용자는 말없이 듣고 있다. 네가 방금 한 말에 이어서 같은 화제로 계속 말해. "
    "앞에서 한 말을 되풀이하거나 정리하지 말고 새로운 내용으로 한 걸음 더 나아가. "
    "이 지시는 언급하지 마.)"
)


def person_template() -> str:
    """새 인물 정보 칸의 항목 틀을 돌려준다.

    `talk_prompts.yaml` 의 `person_template` 값을 호출마다 읽으므로 파일을 고치면 재시작 없이
    다음 호출부터 반영된다. 파일·키가 없거나 값이 비었거나 yaml 해석에 실패하면 기본값.

    Returns:
        항목 틀 문자열.
    """
    try:
        data = yaml.safe_load(repo_path("talk_prompts.yaml").read_text(encoding="utf-8")) or {}
        value = data.get("person_template") if isinstance(data, dict) else None
    except (yaml.YAMLError, OSError):
        return DEFAULT_PERSON_TEMPLATE
    if isinstance(value, str) and value.strip():
        return value.rstrip("\n")
    return DEFAULT_PERSON_TEMPLATE


def build_system(persona: str, me: str, persons: list[dict], summary: str) -> str:
    """system 메시지 조립: persona(비면 기본값) 뒤에 값이 있는 블록만 덧붙인다.

    Args:
        persona: 챗봇 성격·말투.
        me: 사용자 기본 정보.
        persons: [{"name", "nickname", "info"}] 자주 나오는 사람. 줄 형식은
            `- 이름(별명: 별명들): 정보` 이며 별명·정보가 비면 해당 부분을 생략한다.
        summary: 지금까지 대화 요약.

    Returns:
        모델에 보낼 system 문자열.
    """
    parts = [(persona or "").strip() or DEFAULT_PERSONA]
    if (me or "").strip():
        parts.append("[사용자 정보]\n" + me.strip())
    if persons:
        lines = []
        for p in persons:
            line = f"- {p['name']}"
            if p.get("nickname"):
                line += f"(별명: {p['nickname']})"
            if p.get("info"):
                line += f": {p['info']}"
            lines.append(line)
        parts.append("[자주 나오는 사람]\n" + "\n".join(lines))
    if (summary or "").strip():
        parts.append("[지금까지 대화 요약]\n" + summary.strip())
    return "\n\n".join(parts)
