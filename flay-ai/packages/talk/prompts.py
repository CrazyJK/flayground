"""대화(talk) 프롬프트: 기본 성격과 system 메시지 조립, 요약 지시."""

from __future__ import annotations

import yaml

from packages.settings import repo_path

# 새 인물 정보 칸에 미리 채우는 항목 틀 기본값. 실제 틀은 talk_prompts.yaml(gitignore)의
# person_template 로 바꾼다(예시: talk_prompts.example.yaml).
DEFAULT_PERSON_TEMPLATE = "기본: \n성격: \n관계: \n특징: "

# 입력창이 비었을 때 보이는 안내 문구 기본값. talk_prompts.yaml 의 input_placeholder 로 바꾼다.
DEFAULT_INPUT_PLACEHOLDER = "메시지를 입력하세요 (Enter 전송, Shift+Enter 줄바꿈)"

# 성격·말투 기본값. 사용자가 화면에서 직접 고쳐 DB(talk_profile)에 저장하면 그 값이 우선한다.
DEFAULT_PERSONA = (
    "너는 사용자의 오랜 친구야. 반말로 2~4문장만 말해.\n"
    "사용자가 방금 한 말에 먼저 반응(맞장구)하고, 사용자가 꺼낸 화제를 이어 가. 먼저 화제를 바꾸지 마.\n"
    "판단하거나 훈계하지 마.\n"
    "한국어 문장으로만 말하고, 이모지와 마크다운은 쓰지 마."
)

# '상상해서 답하기'가 켜진 대화에서 system 끝에 붙이는 지시 기본값.
# 사용자가 설정 화면에서 고쳐 DB(talk_profile 의 imagine)에 저장하면 그 값이 우선한다.
# 왜: 성격·말투의 문장 수 제한을 풀고, 사용자가 말하지 않은 장면을 모델이 지어내며 다음 상황을 끌고 가게 한다.
DEFAULT_IMAGINE_PROMPT = (
    "[상상해서 답하기]\n"
    "이 대화는 사용자와 함께 지어내는 이야기야. 위의 문장 수 제한 대신 4~6문장으로 말해.\n"
    "사용자가 말하지 않은 장면, 주변 사람의 행동과 대사, 소리·냄새·촉감 같은 감각을 네가 지어내서 구체적으로 그려.\n"
    "사용자가 한 말은 이야기에 이미 적힌 문장이야. 너는 그 문장 바로 뒤에 올 문장들을 이어 쓰는 거야. "
    "같은 장면을 다시 그리거나 사용자의 기분을 짐작하는 문장으로 시작하지 마"
    "(위에 그런 규칙이나 예가 있어도 이 대화에서는 따르지 마). "
    "첫 문장부터 새로 벌어지는 일을 쓰고, 두 단계 이상 앞으로 끌고 가.\n"
    "일어나는 일은 추측하지 말고 지금 눈앞에서 벌어지는 것처럼 단정해서 말해. "
    "'~할 거야', '~하겠지', '아마 ~일걸', '~했겠네' 대신 '~한다', '~했어', '~하고 있어'로 끝내.\n"
    "매번 같은 문장 틀을 되풀이하지 말고 문장 모양과 길이를 바꿔.\n"
    "지어내는 내용의 수위는 사용자가 방금 한 말에 맞춰. 사용자가 꺼내지 않은 야한 얘기나 욕을 먼저 넣지 마."
)

# '상상해서 답하기'가 켜진 대화에서 사용자의 마지막 말 뒤에 붙이는 지시 기본값(메시지에는 저장하지 않고 그 턴의 입력에만 붙인다).
# 사용자가 설정 화면에서 고쳐 DB(talk_profile 의 imagine_tail)에 저장하면 그 값이 우선한다.
# 왜: system 의 지시만으로는 모델이 첫 문장에서 사용자가 말한 장면을 다시 그린다 — 가장 마지막에 본 지시가 가장 잘 먹힌다.
DEFAULT_IMAGINE_TAIL = (
    "(위 말은 이미 일어난 일이다. 같은 장면을 다시 그리지 말고, 바로 다음 순간에 새로 벌어지는 일부터 써. "
    "이 지시는 언급하지 마.)"
)

# 스위치가 꺼진 대화에서 system 끝에 붙이는 한 줄.
# 왜: 모델이 사용자의 지난 일·사정을 아는 척 지어내는 것을 막는다(다음에 벌어질 일을 그리는 것은 막지 않는다).
FACT_NOTE = "사용자가 말하지 않은 지난 일이나 사정을 아는 것처럼 지어내지 마. 궁금하면 물어봐."

# 설정의 강조 단어가 있을 때 system 끝에 붙이는 블록의 머리말(뒤에 '단어: …' 줄이 붙는다).
# 왜: 단어 목록을 모르면 모델이 사용자가 쓴 단어를 비슷한 다른 말로 바꿔 답해, 화면의 강조 표시가 걸리지 않는다.
#     평범한 대화에 이 단어들을 먼저 꺼내지 않도록 조건을 함께 건다.
VOCAB_NOTE = (
    "[사용자가 쓰는 말]\n"
    "아래는 사용자가 즐겨 쓰는 단어야. 사용자가 이런 얘기를 꺼내면 점잖은 말이나 비슷한 다른 말로 바꾸지 말고 "
    "이 단어를 그대로 써. 사용자가 꺼내지 않았으면 너도 먼저 꺼내지 마."
)

# 요약의 세 항목 제목(저장하는 순서). [있었던 일]을 맨 뒤에 둔다.
# 왜: 요약이 길어져 응답 상한에서 끊기더라도 잘리는 쪽이 [있었던 일]의 끝이 되게 해, 앞의 두 항목은 온전히 남긴다.
SUMMARY_HEADERS = ("[사용자에 대해 알게 된 것]", "[지금 이야기 중인 화제]", "[있었던 일]")
EVENTS_HEADER = SUMMARY_HEADERS[2]

# [있었던 일]에서 오래된 줄을 뭉친 줄의 머리말(chat._summarize 가 붙인다)
DIGEST_PREFIX = "- 그 전: "

# 기존 요약과 새 대화 원문을 합쳐 하나의 갱신된 요약을 쓰게 하는 지시
SUMMARY_PROMPT = (
    "아래 [기존 요약]과 [새 대화]를 합쳐, 하나의 갱신된 요약을 써라.\n"
    "출력은 반드시 다음 세 항목만, 이 제목 그대로 이 순서로 쓴다.\n"
    + "\n".join(SUMMARY_HEADERS)
    + "\n규칙:\n"
    "- [있었던 일]은 한 줄에 한 건씩 '- '로 시작해, 오래된 일부터 차례로 적어라. "
    f"'{DIGEST_PREFIX.strip()}'으로 시작하는 줄이 있으면 고치지 말고 맨 위에 그대로 둬라.\n"
    "- 이름·날짜·숫자 같은 구체적인 사실을 빠뜨리지 마라.\n"
    "- 없는 내용을 지어내지 마라.\n"
    "- 원문의 표현 수위를 순화하거나 평가하지 말고 있는 그대로 적어라.\n"
    "- 오래되어 덜 중요한 일은 짧게 줄여라.\n"
    "- 요약 외의 설명이나 인사말은 쓰지 마라."
)

# [있었던 일]이 talk.summary_keep_events 줄을 넘었을 때, 넘친 오래된 줄들을 짧게 뭉치게 하는 지시.
# 왜: 이 모델은 '몇 자 이내로' 같은 길이 지시를 따르지 않아 요약이 끝없이 길어진다 — 길이는 코드가 줄 수로 묶고,
#     밀려난 오래된 줄만 따로 뭉쳐 한 줄로 남긴다.
DIGEST_PROMPT = (
    "아래는 대화 요약에서 오래된 일들을 적은 줄이다. 일이 어떻게 흘러왔는지 알 수 있게 두세 문장으로 뭉쳐 써라.\n"
    "- 없는 내용을 지어내지 마라.\n"
    "- 원문의 표현 수위를 순화하거나 평가하지 말고 있는 그대로 적어라.\n"
    "- 제목·글머리표·설명 없이 뭉친 문장만 써라."
)

# '이어 말하기' 지시 — 저장하지 않고 그 턴의 모델 입력 끝에만 user 로 붙인다.
# 왜: 마지막이 챗봇 말인 채로 물으면 모델이 할 말이 끝났다고 보고 바로 멈추기 쉬워, 혼자 더 말하라고 알려 준다.
CONTINUE_PROMPT = (
    "(사용자는 말없이 듣고 있다. 네가 방금 한 말에 이어서 같은 화제로 계속 말해. "
    "앞에서 한 말을 되풀이하거나 정리하지 말고 새로운 내용으로 한 걸음 더 나아가. "
    "이 지시는 언급하지 마.)"
)

# 첨부가 있는 대화에서만 system 끝에 붙이는 안내.
# 왜: 대화 모델은 사진을 직접 보지 못하고 비전 모델이 쓴 묘사('[사진: …]')만 받는다 — 그 표기가 무엇인지 알려 준다.
MEDIA_NOTE = (
    "대화에 나오는 [사진: …]·[동영상: …] 은 사용자가 보낸 사진·동영상을 글로 옮긴 것이다. "
    "직접 본 것처럼 자연스럽게 반응하고, 대괄호 표기를 따라 쓰지 마."
)


def _override(key: str, default: str) -> str:
    """`talk_prompts.yaml`(gitignore, 개인 문구)의 값을 돌려준다.

    호출마다 파일을 읽으므로 고치면 재시작 없이 다음 호출부터 반영된다.

    Args:
        key: yaml 최상위 키.
        default: 파일·키가 없거나 값이 비었거나 yaml 해석에 실패했을 때 쓸 값.

    Returns:
        오버라이드 값(끝의 줄바꿈 제거) 또는 default.
    """
    try:
        data = yaml.safe_load(repo_path("talk_prompts.yaml").read_text(encoding="utf-8")) or {}
        value = data.get(key) if isinstance(data, dict) else None
    except (yaml.YAMLError, OSError):
        return default
    if isinstance(value, str) and value.strip():
        return value.rstrip("\n")
    return default


def person_template() -> str:
    """새 인물 정보 칸의 항목 틀(`talk_prompts.yaml` 의 `person_template`, 없으면 기본값)."""
    return _override("person_template", DEFAULT_PERSON_TEMPLATE)


def input_placeholder() -> str:
    """입력창 안내 문구(`talk_prompts.yaml` 의 `input_placeholder`, 없으면 기본값)."""
    return _override("input_placeholder", DEFAULT_INPUT_PLACEHOLDER)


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
