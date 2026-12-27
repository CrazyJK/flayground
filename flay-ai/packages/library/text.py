"""문자열 정렬·변환."""

from __future__ import annotations

import re
import unicodedata
from functools import lru_cache

_INT_PREFIX = re.compile(r"\s*([+-]?\d+)")

# 기호끼리의 순서. 여기 없는 기호는 이 뒤에 코드 순서로 온다
_SYMBOLS = {
    ch: i for i, ch in enumerate(" _-・,;:!?.…·'‘’\"“”()[]{}「」【】@*/\\&#%`^→⇒+<=>|~○●★☆♀$")
}


@lru_cache(maxsize=4096)
def _char_key(ch: str) -> tuple[int, int]:
    """문자 종류(기호 → 숫자 → 한글 → 한자 → 영문 등 → 가나)와 그 안의 순서."""
    code = ord(ch)
    if ch.isdigit():
        return 1, code
    if not ch.isalpha() or ch == "ー":
        return 0, _SYMBOLS.get(ch, len(_SYMBOLS) + code)
    if 0x1100 <= code <= 0x11FF or 0xAC00 <= code <= 0xD7A3:
        return 2, code
    if 0x4E00 <= code <= 0x9FFF or 0x3400 <= code <= 0x4DBF:
        return 3, code
    if 0x3041 <= code <= 0x30FF:
        return 5, code - 0x60 if code >= 0x30A1 else code  # 가타카나는 히라가나와 같은 자리
    return 4, code


def locale_key(value: str) -> tuple[list[tuple[int, int]], str]:
    """한국어 환경의 브라우저 `localeCompare` 와 같은 순서로 정렬하는 키.

    대소문자·전각·악센트는 먼저 무시하고, 모두 같으면 소문자가 앞선다.
    한자끼리는 음이 아니라 코드 순서다.
    """
    folded = unicodedata.normalize("NFKD", value).casefold()
    primary = [_char_key(ch) for ch in folded if not unicodedata.combining(ch)]
    # 탁점을 따로 저장한 가나처럼 표기만 다른 같은 글자는 같은 값으로 본다
    return primary, unicodedata.normalize("NFC", value).swapcase()


def parse_int(value: object) -> int | None:
    """문자열 앞부분의 정수를 읽는다(뒤에 붙은 글자는 무시). 숫자로 시작하지 않으면 None."""
    m = _INT_PREFIX.match(str(value)) if value is not None else None
    return int(m.group(1)) if m else None
