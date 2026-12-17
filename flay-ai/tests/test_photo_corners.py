"""packages.photo.corners 테스트 — 모서리의 흰 부분만 채우고 나머지는 그대로 두는지."""

from __future__ import annotations

import io

import cv2
import numpy as np
from PIL import Image

from packages.photo.corners import fill_white_corners, find_white_corners
from packages.photo.cutout import cutout

_COLOR = (60, 110, 160)


def _tilted() -> tuple[np.ndarray, np.ndarray]:
    """10도 기울여 흰 바탕에 놓은 단색 사진과, 사진이 있는 자리 [H, W] bool."""
    w, h, t = 600, 800, np.radians(10)
    size = (int(w * np.cos(t) + h * np.sin(t)), int(h * np.cos(t) + w * np.sin(t)))
    m = cv2.getRotationMatrix2D((w / 2, h / 2), 10, 1)
    m[:, 2] += [(size[0] - w) / 2, (size[1] - h) / 2]
    inside = cv2.warpAffine(np.ones((h, w), np.float32), m, size)[..., None]
    rgb = np.round(np.array(_COLOR) * inside + 255 * (1 - inside)).astype(np.uint8)
    return rgb, inside[..., 0] > 0.99


def test_fill_removes_white_triangles_of_tilted_photo() -> None:
    rgb, inside = _tilted()
    out, count = fill_white_corners(rgb)
    assert count == 4 and out.shape == rgb.shape and out.dtype == np.uint8
    # 흰색이 남지 않고, 채운 색은 사진의 색이다(사진 꼭짓점이 끝에 닿는 몇 픽셀만 조금 밝다)
    assert out.min(2).max() < 180
    assert (np.abs(out.astype(int) - _COLOR).max(2) <= 6).mean() > 0.999
    # 사진 안쪽은 그대로다
    deep = cv2.erode(inside.astype(np.uint8), np.ones((31, 31), np.uint8)) > 0
    assert (out[deep] == rgb[deep]).all()


def test_fill_continues_pattern_across_the_edge() -> None:
    # 줄무늬 사진 — 채운 자리에도 흐려지지 않은 줄무늬가 이어지고, 경계에서 밝기가 튀지 않는다
    rgb, inside = _tilted()
    stripes = np.where(np.arange(inside.shape[0])[:, None] // 20 % 2, 60, 180)
    rgb[inside] = np.broadcast_to(stripes, inside.shape)[inside][:, None]
    out, count = fill_white_corners(rgb)
    assert count == 4
    row_of_edge = 400
    edge = int(np.argmax(inside[row_of_edge]))  # 왼쪽 흰 삼각형과 사진이 만나는 열
    assert edge > 30
    column = out[300:600, edge - 25, 0].astype(int)
    assert column.max() - column.min() > 80
    near = out[300:600, edge - 12 : edge + 12, 0].astype(int)
    assert (np.abs(near[:, 0] - near[:, -1]) < 40).mean() > 0.6


def test_find_does_not_spread_into_touching_white_content() -> None:
    rgb, inside = _tilted()
    h, w = inside.shape
    # 왼쪽 위 흰 삼각형과 맞닿은 사진 안의 흰 물체
    rgb[150:400, 60:450][inside[150:400, 60:450]] = 255
    area, count = find_white_corners(rgb)
    assert count == 4
    assert area[inside].sum() < 0.02 * h * w
    assert area[~inside].mean() > 0.98


def test_photo_without_white_corners_is_untouched() -> None:
    plain = np.full((200, 300, 3), 90, np.uint8)
    plain[80:120, 100:200] = 255  # 가운데의 흰 물체는 모서리가 아니다
    out, count = fill_white_corners(plain)
    assert count == 0 and (out == plain).all()
    # 흰 배경 사진·온통 흰 사진도 두어 둔다
    backdrop = np.full((200, 300, 3), 255, np.uint8)
    assert fill_white_corners(backdrop)[1] == 0
    backdrop[60:140, 110:190] = 40
    assert fill_white_corners(backdrop)[1] == 0


def test_cutout_fills_corners_only_when_asked() -> None:
    rgb, _ = _tilted()
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, "PNG")
    off, on = cutout(buf.getvalue(), []), cutout(buf.getvalue(), [], corners=True)
    assert off["corners"] == 0 and on["corners"] == 4
    corner = np.asarray(Image.open(io.BytesIO(on["png"])).convert("RGB"))[20, 20]
    assert np.abs(corner.astype(int) - _COLOR).max() <= 6
    assert np.asarray(Image.open(io.BytesIO(off["png"])).convert("RGB"))[20, 20].min() == 255
