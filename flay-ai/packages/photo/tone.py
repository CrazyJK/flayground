"""사진 밝게 하기 — 어두운 곳을 끌어올린다(모델 없이 계산만).

밝기를 "조명(큰 덩어리의 밝기) × 세부"로 나눠 조명에만 감마를 건다. 픽셀마다 감마를 걸면 어두운
곳의 대비가 함께 눌려 뿌옇게 되는데, 조명만 올리면 그 안의 세부 대비가 그대로 남는다. 조명은
경계를 지키는 흐림(guided filter)으로 구해, 밝은 것과 어두운 것이 맞닿은 곳에 테가 생기지 않게 한다.
"""

from __future__ import annotations

import numpy as np

# 단계별 감마 — 조명에 건다. 작을수록 어두운 곳을 많이 올린다(1 = 조금, 2 = 많이).
GAMMAS = {1: 0.7, 2: 0.5}
_MAX_GAIN = 4.0  # 가장 어두운 곳을 올리는 배율의 한도 — 더 올리면 잡음만 커진다
_SATURATION = 0.6  # 한도까지 올린 곳에 남기는 채도 — 어두운 곳의 색 잡음·색조가 같이 커지지 않게
_GUIDE_SIZE = 320  # 조명을 추정하는 크기(긴 변, 픽셀) — 사진 크기와 무관하게 같은 범위를 본다
_GUIDE_BOX = (17, 17)  # 조명으로 치는 덩어리의 크기(추정 크기 기준 픽셀)
_GUIDE_EPS = 0.004  # 이보다 큰 밝기 차이(분산)는 경계로 보고 지킨다


def brighten(rgb: np.ndarray, level: int) -> np.ndarray:
    """어두운 곳을 끌어올린 사진을 돌려준다. 밝은 곳은 거의 그대로 둔다.

    Args:
        rgb: 원본 이미지 [H, W, 3] uint8.
        level: 단계 — `GAMMAS` 의 키(1 = 조금, 2 = 많이).

    Returns:
        같은 크기의 [H, W, 3] uint8.
    """
    import cv2

    h, w = rgb.shape[:2]
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    # 조명 추정 — 어두운 곳의 경계도 살도록 제곱근 눈금에서, 계수(a, b)는 작은 크기에서 구해 키운다
    s = min(_GUIDE_SIZE / max(h, w), 1)
    small = cv2.resize(
        gray, (max(round(w * s), 1), max(round(h * s), 1)), interpolation=cv2.INTER_AREA
    )
    guide = np.sqrt(small.astype(np.float32) / 255)
    mean = cv2.blur(guide, _GUIDE_BOX)
    var = cv2.blur(guide * guide, _GUIDE_BOX) - mean * mean
    a = var / (var + _GUIDE_EPS)
    b = mean - a * mean
    a = cv2.resize(cv2.blur(a, _GUIDE_BOX), (w, h), interpolation=cv2.INTER_LINEAR)
    b = cv2.resize(cv2.blur(b, _GUIDE_BOX), (w, h), interpolation=cv2.INTER_LINEAR)
    light = np.clip(a * np.sqrt(gray.astype(np.float32) / 255) + b, 0.02, 1) ** 2

    gain = np.minimum(light ** (GAMMAS[level] - 1), _MAX_GAIN)
    # 많이 올린 곳일수록 채도를 던다
    keep = 1 - (1 - _SATURATION) * (gain - 1) / (_MAX_GAIN - 1)
    luma = gray.astype(np.float32)[..., None]
    src = luma + (rgb.astype(np.float32) - luma) * keep[..., None]
    # 넘치는 곳은 색조를 지키며 멈춘다(채널마다 따로 자르면 색이 틀어진다)
    gain = np.minimum(gain, 255 / np.maximum(src.max(2), 1))
    return np.round(src * gain[..., None]).astype(np.uint8)
