"""packages.photo.tone 테스트 — 어두운 곳만 끌어올리는지, 경계에 테가 생기지 않는지."""

from __future__ import annotations

import numpy as np

from packages.photo.tone import brighten


def test_brighten_lifts_dark_areas_and_keeps_bright_ones() -> None:
    # 왼쪽 절반은 어둡고 오른쪽 절반은 밝은 사진
    rgb = np.zeros((200, 400, 3), np.uint8)
    rgb[:, :200] = 20
    rgb[:, 200:] = 235
    low, high = brighten(rgb, 1), brighten(rgb, 2)
    assert high.shape == rgb.shape and high.dtype == np.uint8
    # 어두운 쪽은 단계가 높을수록 더 밝아진다
    assert 20 < low[:, :150].mean() < high[:, :150].mean()
    # 밝은 쪽은 거의 그대로다
    assert abs(high[:, 250:].mean() - 235) < 12
    # 맞닿은 곳에 테가 없다 — 양쪽 모두 경계 바로 옆이 안쪽과 비슷한 밝기다
    assert abs(float(high[100, 195, 0]) - float(high[100, 100, 0])) < 15
    assert abs(float(high[100, 205, 0]) - float(high[100, 300, 0])) < 15


def test_brighten_keeps_hue_and_tames_color_in_lifted_areas() -> None:
    # 어두운 빨강 — 밝아지되 빨강이 가장 센 채널로 남고, 채도는 그대로 곱한 것보다 낮다
    rgb = np.full((64, 64, 3), (40, 8, 8), np.uint8)
    out = brighten(rgb, 2)[32, 32].astype(float)
    assert out[0] > 40 and out[0] > out[1] and abs(out[1] - out[2]) <= 1
    assert out[1] / out[0] > 8 / 40
    # 검정과 흰색은 그대로다
    assert brighten(np.zeros((32, 32, 3), np.uint8), 2).max() == 0
    assert brighten(np.full((32, 32, 3), 255, np.uint8), 2).min() == 255
