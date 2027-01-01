"""깊이로 사진 움직이기 — 사진 한 장과 깊이 그림으로 카메라가 움직인 장면들을 만든다.

무엇을: 카메라가 움직이면 가까운 것은 많이, 먼 것은 조금 움직인다(시차). 사진의 점마다 거리를 알면 그만큼 옮겨
그 모습을 만들 수 있다. 가까운 물체가 비켜난 자리에는 사진에 없던 뒤가 드러나므로, 사진을 두 겹 — 원본 그대로인
앞 장면과, 물체 둘레를 이웃 색으로 메운 뒤 장면 — 으로 나눠 뒤를 먼저 그리고 앞을 덮는다.

메운 자리는 얼룩져 보인다. 그래서 장면마다 "새로 그려야 할 자리"도 함께 돌려주고, 부르는 쪽(packages.photo.motion)이
그 자리만 영상 생성 모델이 다시 그린 것으로 바꾼다.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

# 깊이 그림은 가장 가까운 곳 1, 가장 먼 곳 0 으로 맞춰져 실제 거리 비가 남지 않는다 — 먼 곳을 가까운 곳의 8배로 본다
_DEPTH_RATIO = 8.0
_EDGE = 0.04  # 이웃과의 시차가 이보다 크게 벌어지면 물체의 경계로 본다


@dataclass(frozen=True)
class Move:
    """카메라 움직임 — pan 은 좌우(+1 오른쪽으로, -1 왼쪽으로), zoom 은 앞뒤(+1 다가가기, -1 물러나기).

    far·near 는 가장 먼 곳과 가장 가까운 곳이 처음부터 끝까지 움직이는 양(화면 너비에 대한 비율, zoom 은 커지는 비율).
    """

    pan: int
    zoom: int
    far: float
    near: float


def _fill_behind(
    rgb: np.ndarray, shift: np.ndarray, span: float
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """물체에 가려진 뒤를 지어낸다 — 물체의 경계에서 안쪽으로, 바로 뒤에 있는 것의 시차와 색을 번지게 한다.

    카메라가 끝까지 움직였을 때 드러날 수 있는 만큼만 번지게 한다. 비스듬히 멀어지는 바닥·식탁은 시차가 이어져 있어
    경계로 보지 않는다. 흐려도 되므로 1/4 크기에서 한다.

    Args:
        rgb: 사진 [H, W, 3] uint8.
        shift: 점마다의 시차 [H, W] — 0(가장 먼 곳) ~ 1(가장 가까운 곳).
        span: 가장 가까운 곳과 가장 먼 곳이 움직이는 양의 차이(화면 너비에 대한 비율).

    Returns:
        (뒤의 시차 [H, W], 뒤의 색 [H, W, 3], 지어낸 자리 [H, W] 0·1) — 지어내지 않은 자리의 시차와 색은 원래 값이다.
    """
    h, w = shift.shape
    size = (max(w // 4, 1), max(h // 4, 1))
    small = cv2.resize(rgb, size, interpolation=cv2.INTER_AREA)
    # 둘레에 한 줄을 덧대 이웃을 살필 때 그림 밖으로 나가지 않게 한다
    color = cv2.copyMakeBorder(small, 1, 1, 1, 1, cv2.BORDER_REPLICATE).astype(np.float32)
    own = cv2.resize(shift, size, interpolation=cv2.INTER_NEAREST)
    # 물체를 조금 넓게 잡아, 테두리에 섞인 물체 색이 아니라 그 바깥의 색부터 번지게 한다
    own = cv2.dilate(own, np.ones((3, 3)))
    own = cv2.copyMakeBorder(own, 1, 1, 1, 1, cv2.BORDER_REPLICATE)
    value, filled = own.copy(), np.zeros(own.shape, np.uint8)
    inside = np.zeros(own.shape, bool)
    inside[1:-1, 1:-1] = True
    stride = own.shape[1]
    around = [dy * stride + dx for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dy or dx]
    # 시차가 1 벌어진 두 겹 사이로 드러나는 폭(화소) — 가운데서 한쪽 끝까지이므로 절반, 커지는 배율만큼 여유를 둔다
    reach = span * size[0] / 2 * 1.4
    flat_value, flat_color = value.reshape(-1), color.reshape(-1, 3)
    for step in range(int(reach) + 3):
        low = cv2.erode(value, np.ones((3, 3)))
        gap = own - low
        take = np.flatnonzero((filled == 0) & inside & (gap > _EDGE) & (gap * reach + 2 > step))
        if not len(take):
            break
        # 이웃 가운데 뒤에 있는 것들의 색을 평균한다
        total, count = np.zeros((len(take), 3), np.float32), np.zeros((len(take), 1), np.float32)
        limit = low.reshape(-1)[take] + _EDGE
        for offset in around:
            usable = (flat_value[take + offset] <= limit)[:, None]
            total += flat_color[take + offset] * usable
            count += usable
        flat_color[take] = total / count
        flat_value[take] = low.reshape(-1)[take]
        filled.reshape(-1)[take] = 1
    hole = cv2.resize(filled[1:-1, 1:-1], (w, h), interpolation=cv2.INTER_NEAREST)
    return (
        cv2.resize(value[1:-1, 1:-1], (w, h), interpolation=cv2.INTER_LINEAR),
        cv2.resize(color[1:-1, 1:-1], (w, h), interpolation=cv2.INTER_LINEAR),
        hole,
    )


class Scene:
    """움직일 준비를 마친 사진 — 앞 장면과 뒤 장면, 점마다의 시차."""

    def __init__(self, rgb: np.ndarray, depth: np.ndarray, span: float) -> None:
        """사진을 두 겹으로 나눈다.

        Args:
            rgb: 사진 [H, W, 3] uint8.
            depth: 깊이 그림 [h, w] uint8 — 밝을수록 가깝다. 크기는 달라도 된다.
            span: 가장 가까운 곳과 가장 먼 곳이 움직이는 양의 차이(Move.near - Move.far) — 클수록 뒤가 많이 드러난다.
        """
        h, w = rgb.shape[:2]
        closeness = cv2.resize(depth, (w, h)).astype(np.float32) / 255
        far = 1 / _DEPTH_RATIO
        # 움직이는 양은 거리에 반비례한다 — 0(가장 먼 곳) ~ 1(가장 가까운 곳)
        shift: np.ndarray = 1 / (1 + (_DEPTH_RATIO - 1) * (1 - cv2.medianBlur(closeness, 5)))
        shift = (shift - far) / (1 - far)
        # 경계에 낀 중간 깊이는 앞이나 뒤 한쪽으로 몬다 — 그대로 두면 물체와 뒤 사이에 점들이 흩어진다
        for _ in range(3):
            high, low = cv2.dilate(shift, np.ones((7, 7))), cv2.erode(shift, np.ones((7, 7)))
            snapped = np.where(shift - low > (high - low) * 0.4, high, low)
            shift = np.where(high - low > _EDGE, snapped, shift)
        # 물체를 조금 넓게 잡아 테두리 색이 뒤에 실선으로 남지 않게 한다
        shift = cv2.dilate(cv2.medianBlur(shift.astype(np.float32), 5), np.ones((5, 5)))

        behind, filled, hole = _fill_behind(rgb, shift, span)
        self.front, self.front_shift = rgb, shift
        self.back = np.where(hole[..., None] > 0, filled, rgb).astype(np.uint8)
        self.back_shift = np.where(hole > 0, behind, shift).astype(np.float32)
        self.hole = hole.astype(np.float32)
        # 겹치면 가까운 것이 남도록 먼 점부터 옮긴다
        self.front_order = np.argsort(self.front_shift, axis=None, kind="stable")
        self.back_order = np.argsort(self.back_shift, axis=None, kind="stable")
        self.x, self.y = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))

    def _place(self, move: Move, t: float, shift: np.ndarray) -> tuple[np.ndarray | float, ...]:
        """때 t 에 시차가 shift 인 점이 가운데를 기준으로 커지는 배율과 가로로 밀리는 화소 수."""
        amount = move.far + (move.near - move.far) * shift
        if move.zoom:
            return 1 / (1 - (t if move.zoom > 0 else 1 - t) * amount), 0.0
        # 밀려난 가장자리가 비지 않게 처음부터 조금 키워 둔다
        scale = 1 / (1 - move.near)
        return scale, (0.5 - t) * move.pan * amount * scale * self.x.shape[1]

    def _moved_shift(
        self, move: Move, t: float, shift: np.ndarray, order: np.ndarray
    ) -> np.ndarray:
        """점들을 옮긴 뒤 화면 자리마다 보이는 점의 시차 [H, W] — 아무것도 오지 않은 자리는 -1."""
        h, w = shift.shape
        scale, slide = self._place(move, t, shift)
        x = np.floor((self.x - w / 2) * scale + w / 2 + slide).ravel().astype(np.int32)[order]
        y = np.floor((self.y - h / 2) * scale + h / 2).ravel().astype(np.int32)[order]
        value = shift.ravel()[order]
        out = np.full(h * w, -1, np.float32)
        # 커지며 벌어진 틈이 비지 않게 네 칸에 놓는다
        for dx, dy in ((0, 0), (1, 0), (0, 1), (1, 1)):
            px, py = x + dx, y + dy
            ok = (px >= 0) & (px < w) & (py >= 0) & (py < h)
            spot = np.full(h * w, -1, np.float32)
            spot[py[ok] * w + px[ok]] = value[ok]
            np.maximum(out, spot, out=out)
        out = out.reshape(h, w)
        closed = cv2.morphologyEx(out, cv2.MORPH_CLOSE, np.ones((3, 3)))
        return cv2.medianBlur(np.where(out < 0, closed, out), 5)

    def view(self, move: Move, t: float) -> tuple[np.ndarray, np.ndarray]:
        """때 t(0 = 처음, 1 = 끝)의 장면.

        Returns:
            (장면 [H, W, 3] uint8, 새로 그려야 할 정도 [H, W] float 0~1).
        """
        h, w = self.front_shift.shape

        def source(shift: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
            """화면 자리마다 사진의 어느 점을 가져올지."""
            scale, slide = self._place(move, t, np.maximum(shift, 0))
            x = (self.x - slide - w / 2) / scale + w / 2
            return x.astype(np.float32), ((self.y - h / 2) / scale + h / 2).astype(np.float32)

        at = source(self._moved_shift(move, t, self.back_shift, self.back_order))
        back = cv2.remap(self.back, *at, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        fresh = cv2.remap(self.hole, *at, cv2.INTER_LINEAR, borderValue=(1.0,))

        shift = self._moved_shift(move, t, self.front_shift, self.front_order)
        front = cv2.remap(
            self.front, *source(shift), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE
        )
        covered = (shift >= 0).astype(np.uint8)
        alpha = cv2.GaussianBlur(covered.astype(np.float32), (0, 0), 1.0)
        frame = front * alpha[..., None] + back * (1 - alpha[..., None])
        # 메운 자리 가운데 앞 장면에 가려지지 않은 곳, 그리고 그곳과 맞닿은 앞 장면의 테두리
        fresh = fresh * (1 - alpha)
        rim = covered - cv2.erode(covered, np.ones((9, 9)))
        fresh = np.maximum(fresh, rim * (cv2.dilate(fresh, np.ones((13, 13))) > 0.3))
        return frame.astype(np.uint8), fresh
