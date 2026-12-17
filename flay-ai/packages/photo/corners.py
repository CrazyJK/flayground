"""사진 모서리의 흰 부분 채우기 — 기울여 놓은 사진의 흰 삼각형, 둥근 모서리의 흰 바탕(모델 없이 계산만).

찾기: 네 모서리에서 시작해 안쪽으로 이어진 흰 자리를 고른다. 이어진 흰색을 모두 고르면 맞닿은 밝은
벽이나 옷까지 번지므로, 모서리에서 멀어질수록 좁아지기만 하는 모양으로 한정한다(삼각형도 둥근 모서리도
이 모양이다).
채우기: 맞닿은 사진을 경계에서 거울처럼 뒤집어 바깥으로 이어 그린다. 경계 양쪽의 색과 무늬가 이어져 경계가
눈에 띄지 않는다. 안쪽을 깊이 비추면 얼굴이나 물건이 한 번 더 나타나므로 경계 가까이만 비추고, 바깥으로
갈수록 늘여 그린다.
"""

from __future__ import annotations

import numpy as np

_WHITE = 240  # 세 채널이 모두 이 값 이상이면 흰색으로 본다
_MAX_SHARE = (
    0.2  # 모서리 하나가 사진에서 차지할 수 있는 비율 — 넘으면 흰 배경 사진으로 보고 두어 둔다
)
_REACH = 0.03  # 채울 때 경계에서 안쪽으로 비추는 깊이의 한도(사진 긴 변 대비)
_MAP_SIZE = 1200  # 가져올 자리를 계산하는 크기(긴 변, 픽셀)


def find_white_corners(rgb: np.ndarray) -> tuple[np.ndarray, int]:
    """사진 네 모서리의 흰 부분을 찾는다.

    Args:
        rgb: 원본 이미지 [H, W, 3] uint8.

    Returns:
        (흰 모서리 영역 [H, W] bool — 사진과 맞닿아 흐려진 테두리까지 조금 넓힌 것, 찾은 모서리 수 0~4).
    """
    import cv2

    h, w = rgb.shape[:2]
    r = max(2, round(max(h, w) / 400))  # 테두리 여유
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    # 압축 잡음으로 생긴 작은 점은 메워, 흰 자리가 중간에 끊기지 않게 한다
    white = (rgb.min(2) >= _WHITE).astype(np.uint8)
    white = cv2.morphologyEx(white, cv2.MORPH_CLOSE, kernel) > 0

    found = np.zeros((h, w), bool)
    count = 0
    for fy in (1, -1):
        for fx in (1, -1):
            part = white[::fy, ::fx]  # 이 모서리가 왼쪽 위에 오도록 뒤집어 본다
            # 줄마다 가장자리에서 이어진 흰 길이 — 안쪽 줄이 앞줄보다 길어지면 번진 것이라 앞줄에 맞춘다
            rows = np.minimum.accumulate(np.logical_and.accumulate(part, axis=1).sum(1))
            cols = np.minimum.accumulate(np.logical_and.accumulate(part, axis=0).sum(0))
            area = (np.arange(w) < rows[:, None]) & (np.arange(h)[:, None] < cols)
            # 테두리 여유보다 작은 것은 모서리에 우연히 놓인 밝은 점이다
            if min(rows[0], cols[0]) > 2 * r and area.mean() <= _MAX_SHARE:
                found[::fy, ::fx] |= area
                count += 1
    return cv2.dilate(found.astype(np.uint8), kernel) > 0, count


def fill_white_corners(rgb: np.ndarray) -> tuple[np.ndarray, int]:
    """모서리의 흰 부분을 맞닿은 사진을 바깥으로 이어 그려 채운다. 나머지는 그대로 둔다.

    Args:
        rgb: 원본 이미지 [H, W, 3] uint8.

    Returns:
        (같은 크기의 [H, W, 3] uint8, 채운 모서리 수 — 0 이면 원본 그대로).
    """
    import cv2

    area, count = find_white_corners(rgb)
    if not count:
        return rgb, 0
    h, w = rgb.shape[:2]
    long = max(h, w)
    # 어디서 가져올지는 줄인 크기에서 정한다(이동량은 매끄러워 키워도 차이가 없고, 큰 사진도 금방 끝난다)
    s = min(_MAP_SIZE / long, 1)
    size = (max(round(w * s), 1), max(round(h * s), 1))
    hole = cv2.resize(area.astype(np.uint8), size, interpolation=cv2.INTER_NEAREST)
    # 채울 픽셀에서 가장 가까운 사진(경계)까지의 거리 — 거리가 줄어드는 쪽이 경계로 가는 방향이다
    dist = cv2.distanceTransform(hole, cv2.DIST_L2, cv2.DIST_MASK_PRECISE)
    toward = -np.stack(np.gradient(dist)[::-1], 2) * hole[..., None]
    # 경계의 계단이 채운 무늬에 떨림으로 옮겨 가지 않게 방향을 고른다
    toward = cv2.GaussianBlur(toward, (0, 0), max(size) / 60)
    toward /= np.maximum(np.linalg.norm(toward, axis=2, keepdims=True), 1e-6)
    # 경계를 지나 같은 거리만큼 안쪽의 픽셀을 가져온다(거울) — 깊이 들어갈수록 덜 들어가 한도에서 멈춘다
    reach = _REACH * max(size)
    move = toward * (dist + reach * (1 - np.exp(-dist / reach)))[..., None]
    source = cv2.resize(move, (w, h), interpolation=cv2.INTER_LINEAR) / s
    source += np.stack(np.meshgrid(np.arange(w), np.arange(h)), 2)
    fill = cv2.remap(
        rgb, source.astype(np.float32), None, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT_101
    )

    # 흰 자리는 모두 덮고, 맞닿은 사진 쪽으로만 조금 섞어 경계를 눅인다
    soft = cv2.GaussianBlur(area.astype(np.float32), (0, 0), max(long / 600, 1))
    mix = np.clip(soft * 2, 0, 1)[..., None]
    return np.round(rgb * (1 - mix) + fill * mix).astype(np.uint8), count
