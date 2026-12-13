"""packages.photo.face 단위 테스트 — 얼굴 복원의 맞춰 자르기·되돌려 붙이기(모델은 바꿔 끼운다)."""

from __future__ import annotations

from typing import Any

import numpy as np
import pytest

from packages.photo import face as F


class _Detector:
    """정해 둔 얼굴 하나를 돌려주는 가짜 검출기 — 모델이 기대하는 자리를 절반으로 줄여 옮긴 얼굴."""

    def __init__(self, score: float = 0.9) -> None:
        self.score = score

    def detect(self, img: np.ndarray, **_: Any) -> tuple[np.ndarray, np.ndarray]:
        kps = F._TEMPLATE * 0.5 + (100, 40)  # 사진에서 (100, 40)~(356, 296) 을 차지하는 얼굴
        return np.array([[100, 40, 356, 296, self.score]], np.float32), kps[None]


class _App:
    def __init__(self, det: _Detector) -> None:
        self.det_model = det


class _Session:
    """무엇을 넣어도 흰 얼굴을 돌려주는 가짜 모델 — size 는 입출력 한 변."""

    def __init__(self, size: int = 512) -> None:
        self.shape = [1, 3, size, size]

    def get_inputs(self) -> list[Any]:
        return [type("I", (), {"name": "input", "shape": self.shape})()]

    def run(self, _: Any, feed: dict[str, np.ndarray]) -> list[np.ndarray]:
        assert list(feed["input"].shape) == self.shape
        return [np.ones(self.shape, np.float32)]


@pytest.fixture
def fake_models(monkeypatch: pytest.MonkeyPatch) -> _Detector:
    det = _Detector()
    # 이름으로 모델을 고른다 — "big" 은 입력이 1024 인 모델
    monkeypatch.setattr(F, "_session", lambda model: _Session(1024 if model == "big" else 512))
    monkeypatch.setattr("packages.indexer.faces._load_face_app", lambda: _App(det))
    return det


@pytest.mark.parametrize("model", ["gfpgan", "big"])  # 모델 입력 크기가 달라도 붙는 자리는 같다
def test_restore_faces_pastes_back_at_the_face_position(fake_models: _Detector, model: str) -> None:
    rgb = np.zeros((400, 500, 3), np.uint8)

    out, count = F.restore_faces(rgb, model=model)

    assert count == 1
    assert rgb.max() == 0  # 넣은 사진은 그대로
    assert tuple(out[168, 228]) == (255, 255, 255)  # 얼굴 한가운데는 복원한 것으로 바뀐다
    assert out[:, :100].max() == 0 and out[:40].max() == 0  # 얼굴 영역 밖은 그대로
    assert out[:, 357:].max() == 0 and out[297:].max() == 0
    assert out[45, 105].max() < 8  # 잘라 낸 사각형의 가장자리는 거의 섞지 않는다


def test_restore_faces_skips_faces_outside_keep(fake_models: _Detector) -> None:
    rgb = np.zeros((400, 500, 3), np.uint8)
    keep = np.zeros((200, 250), bool)  # 사진의 절반 크기 — 비율로 맞춰 본다
    keep[150:, :] = True  # 아래쪽만 — 얼굴의 코(228, 197)는 밖

    out, count = F.restore_faces(rgb, keep)
    assert count == 0 and out.max() == 0

    keep[:, :] = True
    assert F.restore_faces(rgb, keep)[1] == 1


def test_restore_faces_ignores_weak_detections(fake_models: _Detector) -> None:
    fake_models.score = 0.3
    out, count = F.restore_faces(np.zeros((400, 500, 3), np.uint8))
    assert count == 0 and out.max() == 0
