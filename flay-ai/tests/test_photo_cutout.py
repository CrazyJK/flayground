"""packages.photo.cutout 의 순수 로직 테스트 — 사람 고르기, 투명 PNG 합성, 입력 검증(모델 불필요)."""

from __future__ import annotations

import io
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from packages.photo.cutout import (
    CutoutError,
    Stroke,
    apply_margin,
    apply_strokes,
    compose_cutout,
    cut_to_part,
    cutout,
    keep_clicked_piece,
    pick_person,
    upscale,
)


def _square(x1: float, y1: float, x2: float, y2: float) -> np.ndarray:
    """축에 나란한 사각형 윤곽 [4, 2]."""
    return np.array([[x1, y1], [x2, y1], [x2, y2], [x1, y2]], np.float32)


def test_pick_person_inside_outside_and_tolerance() -> None:
    outlines = [_square(10, 10, 50, 90), _square(100, 10, 160, 90)]
    assert pick_person(outlines, 30, 50, tolerance=2) == 0
    assert pick_person(outlines, 130, 50, tolerance=2) == 1
    # 두 사람 사이 빈 곳은 아무도 아니다
    assert pick_person(outlines, 75, 50, tolerance=2) is None
    # 윤곽 바로 바깥은 여유 안이면 그 사람으로 본다
    assert pick_person(outlines, 51, 50, tolerance=2) == 0


def test_pick_person_overlap_prefers_smaller_and_skips_degenerate() -> None:
    # 큰 사람 윤곽 안에 작은 사람이 겹쳐 있으면 작은 쪽(앞에 선 사람)을 고른다
    outlines = [np.zeros((0, 2), np.float32), _square(0, 0, 200, 200), _square(150, 80, 198, 120)]
    assert pick_person(outlines, 174, 100, tolerance=2) == 2
    assert pick_person(outlines, 100, 100, tolerance=2) == 1
    # 작은 사람의 여유 범위에만 걸치고 큰 사람 안에는 들어 있으면 큰 사람이다
    assert pick_person(outlines, 149, 100, tolerance=2) == 1
    assert pick_person([], 10, 10, tolerance=2) is None


def test_keep_clicked_piece_drops_far_fragments_and_bridges_thin_gaps() -> None:
    mask = np.zeros((200, 400), bool)
    mask[50:150, 50:150] = True  # 누른 덩어리
    mask[50:150, 152:200] = True  # 2px 틈으로 끊긴 부분(팔찌 너머의 손) — 같은 덩어리로 본다
    mask[20:40, 300:330] = True  # 멀리 떨어진 조각(옆 사람)

    out = keep_clicked_piece(mask, ix=100, iy=100)

    assert out[100, 100] and out[100, 180]
    assert not out[30, 310]
    assert not out[100, 150]  # 틈 자체는 채우지 않는다
    assert int(out.sum()) == 100 * 100 + 100 * 48
    # 떨어진 조각을 누르면 그 조각만 남는다
    assert int(keep_clicked_piece(mask, ix=310, iy=30).sum()) == 20 * 30
    # 클릭 자리가 마스크 밖이면 손대지 않는다
    assert keep_clicked_piece(mask, ix=390, iy=190) is mask


def test_compose_cutout_crops_to_mask_and_keeps_alpha_inside() -> None:
    rgb = np.full((120, 200, 3), 200, np.uint8)
    rgb[40:80, 60:140] = (10, 20, 30)
    # ㄴ 자 마스크 — 잘린 결과 안에 마스크 밖 영역(오른쪽 위)이 함께 들어온다
    mask = np.zeros((120, 200), bool)
    mask[40:80, 60:100] = True
    mask[60:80, 100:140] = True

    png, box, _ = compose_cutout(rgb, mask)

    assert box == (60, 40, 80, 40)
    out = np.asarray(Image.open(io.BytesIO(png)))
    assert out.shape == (40, 80, 4)
    assert tuple(out[20, 20, :3]) == (10, 20, 30)  # 색은 원본 그대로
    assert out[20, 20, 3] == 255  # 안쪽은 불투명
    assert 0 < out[0, 20, 3] < 255  # 가장자리는 부드럽게 빠진다
    assert out[:20, 40:, 3].max() == 0  # 마스크 밖으로는 번지지 않는다


def _box(mask: np.ndarray) -> tuple[int, int, int, int]:
    ys, xs = np.where(mask)
    return int(xs.min()), int(ys.min()), int(np.ptp(xs)) + 1, int(np.ptp(ys)) + 1


def test_apply_margin_grows_and_shrinks_the_edge() -> None:
    mask = np.zeros((120, 200), bool)
    mask[40:80, 60:140] = True

    # 양수: 사방으로 10px 넓어진다
    grown = apply_margin(mask, 10)
    assert _box(grown) == (50, 30, 100, 60)
    assert grown[60, 55] and not mask[60, 55]  # 마스크 왼쪽 5px 밖
    # 음수: 사방으로 10px 깎인다
    assert _box(apply_margin(mask, -10)) == (70, 50, 60, 20)
    # 화면 끝을 넘어 넓히면 이미지 범위에서 멈춘다
    assert _box(apply_margin(mask, 500)) == (0, 0, 200, 120)
    # 0 이면 그대로, 다 깎이면 빈 마스크
    assert (apply_margin(mask, 0) == mask).all()
    assert not apply_margin(mask, -30).any()


def test_compose_cutout_empty_mask_raises() -> None:
    with pytest.raises(CutoutError):
        compose_cutout(np.zeros((10, 10, 3), np.uint8), np.zeros((10, 10), bool))


@pytest.mark.parametrize(
    ("data", "points"),
    [
        (b"", [(0.5, 0.5)]),  # 빈 파일
        (b"x", [(0.5, 0.5), (1.5, 0.5)]),  # 범위 밖 좌표
        (b"x", [(0.5, -0.1)]),
        (b"not an image", [(0.5, 0.5)]),  # 디코딩 불가
    ],
)
def test_cutout_rejects_bad_input_before_loading_models(
    data: bytes, points: list[tuple[float, float]]
) -> None:
    with pytest.raises(CutoutError):
        cutout(data, points)


def test_apply_strokes_adds_and_removes_round_brush_in_order() -> None:
    mask = np.zeros((100, 200), bool)
    mask[40:60, 20:60] = True

    # 점 하나 = 원 하나. 반지름은 긴 변(200) 기준 5% = 10px
    dot = apply_strokes(mask, [(True, 0.05, [(0.75, 0.5)])])
    assert dot[50, 150] and dot[50, 159] and dot[41, 150]
    assert not dot[50, 162] and not dot[41, 158]  # 사각형이 아니라 원
    assert dot[50, 30]  # 기존 선택은 그대로
    assert not mask[50, 150]  # 원본은 바꾸지 않는다

    # 점 둘 = 붓이 지나간 띠(끝은 둥글다)
    line = apply_strokes(mask, [(True, 0.05, [(0.6, 0.2), (0.9, 0.2)])])
    assert line[20, 150] and line[12, 150] and line[28, 150] and not line[32, 150]
    assert line[20, 188] and not line[20, 192]

    # 빼기 — 기존 선택을 깎는다
    cut = apply_strokes(mask, [(False, 0.05, [(0.2, 0.5)])])
    assert not cut[50, 40] and cut[50, 22] and cut[50, 58]

    # 순서대로 적용 — 뒤의 칠이 앞의 칠을 덮는다
    assert apply_strokes(mask, [(False, 0.05, [(0.2, 0.5)]), (True, 0.02, [(0.2, 0.5)])])[50, 40]
    assert not apply_strokes(mask, [(True, 0.05, [(0.75, 0.5)]), (False, 0.1, [(0.75, 0.5)])])[
        50, 150
    ]

    # 사진 밖에 놓인 붓도 가장자리에 걸친 만큼은 칠한다
    edge = apply_strokes(mask, [(True, 0.05, [(-0.02, 0.5)])])
    assert edge[50, 3] and not edge[50, 8]


def _png(w: int, h: int) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), (10, 200, 30)).save(buf, "PNG")
    return buf.getvalue()


def test_cutout_with_add_strokes_only_needs_no_click() -> None:
    # 클릭 없이 더하는 칠만 — 모델을 쓰지 않고 칠한 자리만 뽑는다
    res = cutout(_png(200, 100), [], 0.0, [(True, 0.1, [(0.5, 0.5)])])
    assert res["box"] == (80, 30, 41, 41)
    assert res["width"] == 200 and res["height"] == 100
    out = np.array(Image.open(io.BytesIO(res["png"])))
    assert out.shape == (41, 41, 4)
    assert out[20, 20, 3] == 255 and out[0, 0, 3] == 0
    # 경계 여유는 누른 선택에만 붙는다 — 칠한 자리는 여유를 줘도 칠한 그대로다
    assert cutout(_png(200, 100), [], 10.0, [(True, 0.1, [(0.5, 0.5)])])["box"] == res["box"]
    assert cutout(_png(200, 100), [], -5.0, [(True, 0.1, [(0.5, 0.5)])])["box"] == res["box"]


@pytest.mark.parametrize(
    "strokes",
    [
        [(True, 0.0, [(0.5, 0.5)])],  # 반지름 0
        [(True, 0.6, [(0.5, 0.5)])],  # 반지름이 너무 큼
        [(True, 0.1, [])],  # 점 없음
        [(True, 0.1, [(3.0, 0.5)])],  # 좌표가 사진에서 너무 멀다
    ],
)
def test_cutout_rejects_bad_strokes(strokes: list[Stroke]) -> None:
    with pytest.raises(CutoutError):
        cutout(_png(20, 20), [], 0.0, strokes)


def test_compose_cutout_scale_enlarges_color_and_alpha(monkeypatch: pytest.MonkeyPatch) -> None:
    # 화질 개선 모델 대신 단순 확대로 바꿔 끼워 합성만 검증한다
    seen: list[tuple[int, ...]] = []

    def fake_upscale(rgb: np.ndarray, stale: object = None) -> np.ndarray:
        seen.append(rgb.shape)
        return rgb.repeat(4, axis=0).repeat(4, axis=1)

    monkeypatch.setattr("packages.photo.cutout.upscale", fake_upscale)
    rgb = np.full((120, 200, 3), 200, np.uint8)
    rgb[40:80, 60:140] = (10, 20, 30)
    mask = np.zeros((120, 200), bool)
    mask[40:80, 60:100] = True
    mask[60:80, 100:140] = True

    png, box, _ = compose_cutout(rgb, mask, 2)

    assert box == (60, 40, 80, 40)  # 위치는 원본 좌표 그대로
    assert seen == [(40, 80, 3)]  # 잘라 낸 부분만 키운다
    out = np.asarray(Image.open(io.BytesIO(png)))
    assert out.shape == (80, 160, 4)
    assert tuple(out[40, 40, :3]) == (10, 20, 30) and out[40, 40, 3] == 255
    # 마스크 밖(오른쪽 위)은 키운 뒤에도 투명 — 오목한 모서리에 맞닿은 2px 는 흐림이 살짝 넘어온다
    assert out[:38, 82:, 3].max() == 0
    assert out[:40, 80:, 3].max() < 64


def test_compose_cutout_scale_rejects_oversized_results(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("packages.photo.cutout.upscale", lambda rgb, stale=None: pytest.fail("no"))
    rgb = np.zeros((3100, 3100, 3), np.uint8)
    with pytest.raises(CutoutError):  # 961만 화소 — 넣을 수 있는 한도(900만) 초과
        compose_cutout(rgb, np.ones((3100, 3100), bool), 1)
    mask = np.zeros((3100, 3100), bool)
    mask[:1500, :1500] = True
    with pytest.raises(CutoutError):  # 225만 화소 x16 = 3600만 — 4배 결과 한도(3200만) 초과
        compose_cutout(rgb, mask, 4)


def test_cutout_without_selection_takes_the_whole_photo() -> None:
    # 누른 곳도 더하는 칠도 없으면 사진 전체 — 모델을 쓰지 않는다
    res = cutout(_png(200, 100), [])
    assert res["box"] == (0, 0, 200, 100) and res["size"] == 0
    out = np.array(Image.open(io.BytesIO(res["png"])))
    assert out.shape == (100, 200, 4) and out[..., 3].min() == 255
    # 경계 여유는 누른 선택에만 붙으므로 전체에는 영향이 없고, 빼는 칠은 전체에서 뺀다
    assert cutout(_png(200, 100), [], -5.0)["box"] == (0, 0, 200, 100)
    carved = cutout(_png(200, 100), [], 0.0, [(False, 0.1, [(0.5, 0.5)])])
    alpha = np.array(Image.open(io.BytesIO(carved["png"])))[..., 3]
    assert carved["box"] == (0, 0, 200, 100) and alpha[50, 100] == 0 and alpha[5, 5] == 255


def test_upscale_reuses_the_last_result_for_the_same_picture(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # 화질 개선 프로그램 대신, 넣은 그림을 4배로 늘려 써 주는 가짜를 띄운다
    runs: list[list[str]] = []

    class FakeProc:
        returncode = 0

        def __init__(self, cmd: list[str], **_: object) -> None:
            runs.append(cmd)
            src, dst = cmd[cmd.index("-i") + 1], cmd[cmd.index("-o") + 1]
            big = np.asarray(Image.open(src)).repeat(4, axis=0).repeat(4, axis=1)
            Image.fromarray(big).save(dst)

        def poll(self) -> int:
            return 0

    exe = tmp_path / "upscaler.exe"
    exe.write_bytes(b"")
    cfg = {"realesrgan_bin": str(exe), "esrgan_models": {"photo": "m"}}
    monkeypatch.setattr("packages.enhancer.config.enhance_config", lambda: cfg)
    monkeypatch.setattr("packages.photo.cutout.subprocess.Popen", FakeProc)
    monkeypatch.setattr("packages.photo.cutout._UPSCALE_LAST", None)

    rgb = np.arange(6 * 8 * 3, dtype=np.uint8).reshape(6, 8, 3)
    first = upscale(rgb)
    assert first.shape == (24, 32, 3) and (first[::4, ::4] == rgb).all()
    # 같은 그림을 다시 넣으면 프로그램을 돌리지 않고 보관한 것을 돌려준다(잘라 온 조각이어도 같다)
    wide = np.zeros((6, 20, 3), np.uint8)
    wide[:, 5:13] = rgb
    assert upscale(rgb.copy()) is first and upscale(wide[:, 5:13]) is first
    assert len(runs) == 1
    # 다른 그림이면 다시 돌리고, 보관본은 그것 하나로 바뀐다
    assert upscale(rgb + 1) is not first
    upscale(rgb)
    assert len(runs) == 3


def test_compose_cutout_wipes_the_color_of_transparent_pixels() -> None:
    # 투명한 곳에 색이 남으면 파일의 투명도만 벗겨 가려 둔 배경을 볼 수 있다
    rgb = np.full((60, 80, 3), 200, np.uint8)
    mask = np.zeros((60, 80), bool)
    mask[10:50, 10:70] = True
    mask[20:40, 30:50] = False  # 안쪽에 뚫린 구멍
    png, box, _ = compose_cutout(rgb, mask)
    out = np.array(Image.open(io.BytesIO(png)))
    assert box == (10, 10, 60, 40)
    assert out[20, 30, 3] == 0 and (out[out[..., 3] == 0, :3] == 0).all()
    assert (out[out[..., 3] > 0, :3] == 200).all()


def test_cutout_keeps_the_transparency_of_the_uploaded_photo() -> None:
    # 이미 뽑아낸 PNG 를 다시 넣은 경우 — 투명했던 곳이 되살아나면 안 된다
    src = np.full((100, 200, 4), 90, np.uint8)
    src[..., 3] = 255
    src[:, :50, 3] = 0  # 왼쪽은 투명(색은 남아 있다)
    src[:, 50:60, 3] = 128  # 반투명 가장자리
    buf = io.BytesIO()
    Image.fromarray(src).save(buf, "PNG")
    data = buf.getvalue()

    # 사진 전체 — 크기와 불투명도가 넣은 그대로다
    whole = cutout(data, [])
    out = np.array(Image.open(io.BytesIO(whole["png"])))
    assert whole["box"] == (0, 0, 200, 100)
    assert (out[..., 3] == src[..., 3]).all()
    assert (out[:, :50, :3] == 0).all() and (out[:, 50:, :3] == 90).all()
    # 칠로 고른 자리도 원래보다 불투명해지지 않는다
    painted = cutout(data, [], 0.0, [(True, 0.2, [(0.25, 0.5)])])
    out = np.array(Image.open(io.BytesIO(painted["png"])))
    assert painted["box"][0] == 50  # 투명한 쪽으로 넘어간 칠은 선택에 들지 않는다
    assert out[:, :10, 3].max() <= 128 and out[out.shape[0] // 2, 20, 3] == 255
    with pytest.raises(CutoutError):  # 투명한 곳만 칠하면 고를 것이 없다
        cutout(data, [], 0.0, [(True, 0.05, [(0.1, 0.5)])])


def test_cutout_rejects_unknown_enhance_scale() -> None:
    with pytest.raises(CutoutError):
        cutout(_png(20, 20), [], 0.0, [(True, 0.1, [(0.5, 0.5)])], 3)


def test_cutout_brightens_before_composing() -> None:
    # 밝게 — 어두운 사진 전체가 밝아지고, 범위를 벗어난 단계는 거절한다
    buf = io.BytesIO()
    Image.new("RGB", (60, 40), (20, 24, 18)).save(buf, "PNG")
    plain = np.array(Image.open(io.BytesIO(cutout(buf.getvalue(), [])["png"])))
    lit = np.array(Image.open(io.BytesIO(cutout(buf.getvalue(), [], bright=2)["png"])))
    assert lit.shape == plain.shape
    assert lit[..., :3].mean() > plain[..., :3].mean() * 2
    assert (lit[..., 3] == 255).all()
    with pytest.raises(CutoutError, match="밝게"):
        cutout(buf.getvalue(), [], bright=3)


def test_cutout_rejects_unknown_face_model() -> None:
    with pytest.raises(CutoutError):
        cutout(_png(20, 20), [], face="no-such-model")


def test_compose_cutout_face_restores_within_mask(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[tuple[tuple[int, ...], tuple[int, ...], str]] = []

    def fake_restore(rgb: np.ndarray, keep: np.ndarray, model: str) -> tuple[np.ndarray, int]:
        seen.append((rgb.shape, keep.shape, model))
        return np.full_like(rgb, 7), 2

    monkeypatch.setattr("packages.photo.face.restore_faces", fake_restore)
    monkeypatch.setattr(
        "packages.photo.cutout.upscale", lambda rgb, stale=None: rgb.repeat(4, 0).repeat(4, 1)
    )
    mask = np.zeros((60, 80), bool)
    mask[10:40, 20:60] = True

    png, box, faces = compose_cutout(np.zeros((60, 80, 3), np.uint8), mask, 2, "gpen")

    assert faces == 2 and box == (20, 10, 40, 30)
    # 4배로 키운 사진과, 잘라 낸 범위의 마스크, 고른 모델
    assert seen == [((120, 160, 3), (30, 40), "gpen")]
    out = np.asarray(Image.open(io.BytesIO(png)))
    assert out.shape == (60, 80, 4)  # 복원한 뒤 결과 배율(2배)로 줄인다
    assert tuple(out[30, 40, :3]) == (7, 7, 7)


def test_compose_cutout_enhance_1_keeps_the_size(monkeypatch: pytest.MonkeyPatch) -> None:
    # 1배 — 키워서 개선한 것을 원래 크기로 줄인다
    monkeypatch.setattr(
        "packages.photo.cutout.upscale", lambda rgb, stale=None: np.full((160, 320, 3), 9, np.uint8)
    )
    rgb = np.full((120, 200, 3), 200, np.uint8)
    mask = np.zeros((120, 200), bool)
    mask[40:80, 60:140] = True

    png, box, _ = compose_cutout(rgb, mask, 1)

    assert box == (60, 40, 80, 40)
    out = np.asarray(Image.open(io.BytesIO(png)))
    assert out.shape == (40, 80, 4)
    assert tuple(out[20, 40, :3]) == (9, 9, 9) and out[20, 40, 3] == 255


def _faces(*boxes: tuple[float, float, float, float]) -> np.ndarray:
    """가짜 얼굴 상자 [N, 4] (x1, y1, x2, y2)."""
    return np.array(boxes, np.float32).reshape(-1, 4)


def _last_row(mask: np.ndarray, x: int) -> int:
    """x 열에서 마스크가 남은 마지막 행."""
    return int(np.where(mask[:, x])[0].max())


def test_cut_to_part_face_and_upper_cut_below_the_chin() -> None:
    mask = np.zeros((200, 100), bool)
    mask[10:190, 30:70] = True  # 세로로 긴 사람 덩어리
    faces = _faces((40, 15, 60, 40))  # 턱 y2 = 40, 얼굴 높이 fh = 25
    face = cut_to_part(mask, faces, "face")
    assert _last_row(face, 50) == 46  # y < 40 + 0.25 * 25 = 46.25
    assert face[10:47, 30:70].all() and not face[47:].any()
    upper = cut_to_part(mask, faces, "upper")
    assert _last_row(upper, 50) == 107  # y < 40 + 2.7 * 25 = 107.5
    assert mask[10:190, 30:70].all()  # 원본은 그대로


def test_cut_to_part_oval_keeps_only_eyes_nose_and_mouth() -> None:
    """얼굴만(oval)은 다섯 점으로 잡은 눈·코·입 둘레의 타원만 남긴다 — 이마·턱·상자 모서리는 빠진다."""
    mask = np.zeros((200, 100), bool)
    mask[10:190, 20:80] = True
    # 상자 뒤에 왼눈·오른눈·코·입 왼끝·입 오른끝 — 두 눈 사이 20, 눈~입 20 → 중심 (50, 70), 반지름 20 × 17
    face = np.array([[30, 40, 70, 90, 40, 60, 60, 60, 50, 70, 43, 80, 57, 80]], np.float32)
    out = cut_to_part(mask, face, "oval")
    assert out[70, 50] and out[60, 40] and out[60, 60] and out[80, 43] and out[80, 57]
    assert not out[45, 50] and not out[89, 50]  # 이마 · 턱
    assert not out[41, 31] and not out[89, 69]  # 상자 모서리
    assert abs(int(out.sum()) - np.pi * 20 * 17) < 0.1 * np.pi * 20 * 17

    # 같은 얼굴을 중심에서 90° 돌리면(두 눈이 세로로 놓임) 타원도 따라 돈다 — 긴 쪽이 세로
    turned = np.array([[30, 45, 70, 85, 60, 60, 60, 80, 50, 70, 40, 63, 40, 77]], np.float32)
    out = cut_to_part(mask, turned, "oval")
    assert out[70, 50] and out[88, 50] and not out[70, 69]


def test_cut_to_part_keeps_pieces_without_a_face() -> None:
    mask = np.zeros((200, 200), bool)
    mask[10:190, 20:60] = True  # 사람
    mask[100:190, 140:180] = True  # 떨어진 가방(얼굴 없음)
    out = cut_to_part(mask, _faces((30, 15, 50, 40)), "face")
    assert out[100:190, 140:180].all()
    assert out[10:47, 20:60].all() and not out[47:, 20:60].any()


def test_cut_to_part_without_any_face_raises() -> None:
    mask = np.zeros((100, 100), bool)
    mask[10:90, 30:70] = True
    with pytest.raises(CutoutError):
        cut_to_part(mask, _faces(), "upper")
    with pytest.raises(CutoutError):  # 얼굴이 고른 영역 밖에만 있다
        cut_to_part(mask, _faces((80, 5, 95, 20)), "face")


def test_cut_to_part_cuts_each_piece_at_its_own_face() -> None:
    mask = np.zeros((300, 200), bool)
    mask[10:290, 20:60] = True  # 키 큰 사람
    mask[60:290, 120:160] = True  # 얼굴이 더 아래·더 작은 사람
    faces = _faces((30, 20, 50, 45), (130, 70, 150, 85), (32, 22, 40, 30))  # 셋째는 작은 오검출
    out = cut_to_part(mask, faces, "upper")
    assert _last_row(out, 40) == 112  # y < 45 + 2.7 * 25 = 112.5 (덩어리 안의 가장 큰 얼굴 기준)
    assert _last_row(out, 140) == 125  # y < 85 + 2.7 * 15 = 125.5


def test_cutout_with_part_also_returns_the_whole_selection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """선택 범위를 주면 범위로 자르기 전의 대상 전체도 함께 돌려준다 — 범위가 없으면 None."""
    mask = np.zeros((200, 100), bool)
    mask[10:190, 20:80] = True
    monkeypatch.setattr("packages.photo.cutout._select_clicked", lambda rgb, pts: mask.copy())
    monkeypatch.setattr("packages.photo.cutout._detect_faces", lambda rgb: _faces((30, 20, 70, 60)))
    res = cutout(_png(100, 200), [(0.5, 0.5)], part="face")
    assert tuple(res["whole"]["box"]) == (20, 10, 60, 180)
    assert res["box"][3] < 180 and res["whole"]["png"][:4] == b"\x89PNG"
    assert cutout(_png(100, 200), [(0.5, 0.5)])["whole"] is None


def test_cutout_rejects_unknown_part() -> None:
    with pytest.raises(CutoutError):
        cutout(_png(20, 20), [(0.5, 0.5)], part="legs")
