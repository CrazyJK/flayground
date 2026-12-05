"""일기 사진 묘사(describe_images) 전처리 단위 테스트 — Ollama 호출은 가짜로 대체."""

import base64
import io

from PIL import Image

from packages.diary import vision


class _FakeClient:
    """httpx.Client 대역 — post 로 넘어온 JSON 을 기록하고 고정 응답을 돌려준다."""

    sent: dict = {}

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def post(self, url, json, timeout):
        _FakeClient.sent = json

        class _Resp:
            def raise_for_status(self):
                return None

            def json(self):
                return {"message": {"content": " 묘사 "}}

        return _Resp()


def _jpeg_b64(size: tuple[int, int]) -> str:
    buf = io.BytesIO()
    Image.new("RGB", size, (200, 30, 30)).save(buf, "JPEG")
    return base64.b64encode(buf.getvalue()).decode()


def _sent_sizes() -> list[tuple[int, int]]:
    imgs = _FakeClient.sent["messages"][0]["images"]
    return [Image.open(io.BytesIO(base64.b64decode(b))).size for b in imgs]


def test_describe_images_downscales_large_photos(monkeypatch):
    monkeypatch.setattr(vision.httpx, "Client", _FakeClient)
    out = vision.describe_images(
        ["data:image/jpeg;base64," + _jpeg_b64((1282, 1835)), _jpeg_b64((400, 300))], prompt="p"
    )
    assert out == "묘사"
    big, small = _sent_sizes()
    assert max(big) == vision._MAX_SIDE  # 큰 사진은 긴 변 기준으로 축소(비율 유지)
    assert abs(big[0] / big[1] - 1282 / 1835) < 0.01
    assert small == (400, 300)  # 작은 사진은 키우지 않는다
    assert _FakeClient.sent["options"]["num_ctx"] == vision._NUM_CTX


def test_describe_images_sends_undecodable_as_is(monkeypatch):
    monkeypatch.setattr(vision.httpx, "Client", _FakeClient)
    raw = base64.b64encode(b"not an image").decode()
    vision.describe_images([raw], prompt="p")
    assert _FakeClient.sent["messages"][0]["images"] == [raw]
