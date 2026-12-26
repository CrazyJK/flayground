"""JSON 파일 쓰기 — 쓰다가 끊겨도 파일이 깨지지 않게 임시 파일에 쓴 뒤 바꿔치기한다."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any


def write_json_atomic(path: Path, data: Any, *, indent: int | None = None) -> None:
    """JSON 을 임시 파일에 쓴 뒤 원자적으로 바꿔치기한다.

    읽는 쪽은 언제나 온전한 이전 내용이나 온전한 새 내용만 본다(반쯤 쓰인 파일을 보지 않는다).

    Args:
        path: 쓸 파일 경로 — 상위 폴더가 없으면 만든다.
        data: json.dumps 로 직렬화할 값.
        indent: 들여쓰기 칸 수 — None 이면 한 줄로 쓴다.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    # 들여 쓴 JSON 의 줄바꿈이 Windows 에서 CRLF 로 바뀌지 않게 LF 로 고정한다
    text = json.dumps(data, ensure_ascii=False, indent=indent)
    tmp.write_text(text, encoding="utf-8", newline="\n")
    os.replace(tmp, path)
