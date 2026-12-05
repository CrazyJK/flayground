"""포스터 캡션 — 오른쪽 절반 자르기와 노출 관문(2회 호출) 검증. 비전 모델은 가짜 클라이언트로 대체."""

from __future__ import annotations

import base64
import io
from pathlib import Path

from PIL import Image

from packages.indexer import caption_posters as cp


class _Resp:
    """httpx 응답 흉내 — message.content 만 돌려준다."""

    def __init__(self, content: str) -> None:
        self._content = content

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict:
        return {"message": {"content": self._content}}


class _Client:
    """post 호출을 기록하고 준비된 답을 순서대로 돌려주는 가짜 httpx.Client."""

    def __init__(self, answers: list[str]) -> None:
        self.answers = answers
        self.calls: list[dict] = []

    def post(self, url: str, json: dict, timeout: float) -> _Resp:
        self.calls.append(json)
        return _Resp(self.answers[len(self.calls) - 1])


def _cover(tmp_path: Path) -> str:
    """왼쪽 절반 빨강 · 오른쪽 절반 파랑인 800x536 커버 파일."""
    im = Image.new("RGB", (800, 536), (255, 0, 0))
    im.paste((0, 0, 255), (400, 0, 800, 536))
    p = tmp_path / "cover.jpg"
    im.save(p, "JPEG", quality=95)
    return str(p)


def test_sends_right_half_and_exposure_line_only_when_gate_says_yes(tmp_path: Path) -> None:
    client = _Client(["예", "장소: 침실"])
    out = cp._caption_one(client, "http://x", "m", _cover(tmp_path))  # type: ignore[arg-type]

    assert out == "장소: 침실"
    gate, main = client.calls
    assert gate["messages"][0]["content"] == cp.GATE_PROMPT
    assert "노출:" in main["messages"][0]["content"]
    # 두 호출 모두 같은 오른쪽 절반(파랑)만 받는다
    assert gate["messages"][0]["images"] == main["messages"][0]["images"]
    sent = Image.open(io.BytesIO(base64.b64decode(main["messages"][0]["images"][0])))
    assert sent.size == (400, 536)
    r, _g, b = sent.getpixel((10, 268))
    assert b > 200 and r < 60


def test_no_exposure_line_when_gate_says_no(tmp_path: Path) -> None:
    client = _Client(["아니오", "장소: 야외"])
    cp._caption_one(client, "http://x", "m", _cover(tmp_path))  # type: ignore[arg-type]

    assert "노출:" not in client.calls[1]["messages"][0]["content"]
    assert "자세:" in client.calls[1]["messages"][0]["content"]


def test_retries_once_when_answer_loops(tmp_path: Path) -> None:
    looped = "장소: 침실\n자세: " + "다리를 올리고 있거나 " * 60
    client = _Client(["예", looped, "장소: 침실\n자세: 의자에 앉아 있음"])
    out = cp._caption_one(client, "http://x", "m", _cover(tmp_path))  # type: ignore[arg-type]

    assert len(client.calls) == 3
    assert out == "장소: 침실\n자세: 의자에 앉아 있음"


def test_clean_caption_strips_brackets_and_drops_empty_or_looped_lines() -> None:
    raw = "\n".join(
        [
            "장소: <불명>",
            "의상: <교복>",
            "노출: 가슴과鎖骨",
            "자세: " + "다리를 올리고 있거나 " * 60,
            "인원: 여성 1명",
            "특징: 없음",
        ]
    )

    assert cp._clean_caption(raw) == "의상: 교복\n노출: 가슴과쇄골\n인원: 여성 1명"
