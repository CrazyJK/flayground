"""사진에서 누른 사람(또는 물체)만 뽑아내기 — 사진 + 클릭 좌표 -> 배경이 투명한 PNG.

무엇을: 클릭한 위치의 대상 윤곽(마스크)을 구해 그 바깥을 투명하게 만든다. 픽셀마다 "이 대상에
속하는가"를 판정하는 일을 분할(segmentation)이라고 한다.

왜 모델이 둘인가: SAM2(점을 찍으면 그 물체의 윤곽을 돌려주는 분할 모델)는 옷을 누르면 '옷'만
고른다 — 상의·치마·다리를 한 번씩 눌러 본 실측에서 모두 부분 마스크가 최고 점수였다. 그래서
YOLO11-seg(사람 검출)로 클릭이 놓인 사람을 먼저 찾아 그 상자를 SAM2 에 함께 준다. 이러면 어느
부위를 눌러도 사람 전체가 잡힌다. 클릭 자리에 사람이 없으면 SAM2 점 프롬프트만으로 물체를 고른다.

입출력: `cutout(data, points)` — data 는 이미지 파일 바이트, points 는 클릭 위치 (x, y) 목록
(0~1 정규화 좌표). 반환은 마스크 경계로 자른 RGBA PNG 와 그 위치. 클릭 하나가 대상 하나이고
(누른 자리와 이어진 덩어리만 남긴다), 여러 번 누르면 각각 따로 고른 뒤 합친다(사람 + 가방).
여러 점을 한 프롬프트에 넣어 영역을 넓히거나 덜어내는 방식은 이 모델(SAM2 tiny)에서 효과가
없거나 선택이 무너져 쓰지 않는다. 모델이 놓치거나 잘못 넣은 자리는 브러시 칠(`strokes`)로 손본다 —
클릭으로 고른 영역 위에 순서대로 더하거나 뺀다(모델을 거치지 않는 단순 덧칠). 경계 여유는 클릭으로
고른 영역에만 적용하고 칠은 그 뒤에 입힌다 — 칠한 자리는 칠한 그대로가 경계다.

선택 범위(`part`): 클릭으로 고른 사람을 전체("") 대신 상반신("upper")이나 얼굴("face" — 머리카락을
포함한 머리 부분)만 남긴다. 왜 얼굴 검출인가: 부위를 나누는 모델(포즈·인체 부위 분할)을 새로 들이지
않고, 이미 쓰는 InsightFace 얼굴 검출기(얼굴 상자를 찾는 모델, 얼굴 검색과 같은 인스턴스)의 얼굴
상자 하나로 인체 비례에 따라 가로 절단선을 정한다 — 고른 영역의 이어진 덩어리마다 그 안의 가장 큰
얼굴을 기준으로 선 아래를 잘라 낸다(`cut_to_part`). 얼굴이 없는 덩어리(가방 등)는 그대로 둔다.
얼굴만("oval")은 이마·턱·목·머리카락을 빼고 눈·코·입을 두르는 타원 안만 남긴다 — 얼굴 검출기가 함께
주는 다섯 점(두 눈·코·입 양 끝)으로 타원의 자리·크기·기울기를 정한다.
얼굴 검출은 원본 사진 전체에 한 번 돌리고, 경계 여유·브러시 칠보다 먼저 적용한다.
"""

from __future__ import annotations

import hashlib
import io
import logging
import math
import subprocess
import tempfile
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from packages.photo import redraw
from packages.photo.corners import fill_white_corners
from packages.photo.edit import EditError
from packages.photo.tone import GAMMAS, brighten
from packages.settings import repo_path
from packages.stabilizer.config import stabilize_config

log = logging.getLogger(__name__)

MAX_BYTES = 30 * 1024 * 1024  # 업로드 파일 크기 상한
MAX_PIXELS = 50_000_000  # 디코딩 후 픽셀 수 상한(압축폭탄 방지)
# 사람 윤곽 판정 여유 — 긴 변의 이 비율만큼 윤곽 밖이어도 그 사람으로 본다(검출 윤곽이 거칠어서)
_PERSON_TOLERANCE = 0.01
MAX_STROKES = 500  # 브러시 칠 개수 상한
# 화질 개선 한도(화소) — 모델은 늘 4배로 키우므로 중간 결과가 넣은 것의 16배이고,
# 최종 결과는 PNG 로 브라우저에 보내야 한다
MAX_UPSCALE_IN = 9_000_000  # 4K 사진 한 장(830만 화소)까지 — 이 크기면 30초쯤 걸린다
MAX_UPSCALE_OUT = 34_000_000  # 4K 사진의 2배(3320만 화소)까지
_UPSCALE_LOCK = threading.Lock()  # 화질 개선은 한 번에 하나만(VRAM)
# 마지막으로 키운 것 하나 — (넣은 그림의 지문, 4배 결과). 같은 대상에서 배율·얼굴 복원만 바꿀 때
# 수 초 걸리는 일을 되풀이하지 않는다. 결과가 크므로(4K 사진 전체면 약 400MB) 하나만 둔다.
_UPSCALE_LAST: tuple[bytes, np.ndarray] | None = None
MAX_STROKE_POINTS = 5000  # 칠 하나의 점 개수 상한
# 화질 개선 방식 — esrgan = 4배로 키운 뒤 줄인다(`upscale`), redraw = 결과 크기로 다시 그린다(`redraw.redraw`)
SHARPENS = ("esrgan", "redraw")

# 선택 범위의 가로 절단선 — 얼굴 상자 아래 끝(턱, y2)에서 얼굴 상자 높이(fh)의 이 배수만큼 아래까지
# 남긴다. 얼굴 검출 상자는 이마~턱을 덮어 머리 높이 H(정수리~턱)의 약 3/4 이다(fh ≈ 0.75H).
_FACE_CUT = 0.25  # 얼굴: 턱 아래 목 조금까지
# 상반신: 허리(배꼽)까지 — 배꼽은 정수리에서 약 3H, 즉 턱에서 2H ≈ 2 / 0.75 fh ≈ 2.7fh 아래다
_UPPER_CUT = 2.7
PARTS = {"upper": _UPPER_CUT, "face": _FACE_CUT}  # 선택 범위 이름 -> 절단선 배수("" = 전체)
# 얼굴만: 눈·코·입을 두르는 타원 안만 남긴다(이마·턱·목·머리카락 제외). 얼굴 검출기가 주는 다섯 점으로
# 정한다 — 중심은 두 눈의 가운데와 입의 가운데 사이, 기울기는 두 눈을 잇는 선, 가로 반지름은 두 눈 사이
# 거리의 _OVAL_W 배(눈꼬리까지), 세로 반지름은 눈~입 거리의 _OVAL_H 배(눈썹 아래~아랫입술 아래)
OVAL = "oval"
_OVAL_W = 1.0
_OVAL_H = 0.85

# 브러시 칠 하나 — (더하기 여부, 반지름(사진 긴 변 대비 비율), 지나간 점 (x, y) 목록(0~1 정규화))
Stroke = tuple[bool, float, list[tuple[float, float]]]

_LOCK = threading.Lock()  # SAM2 예측기는 set_image 상태를 가지므로 요청을 하나씩 처리한다
_SAM: Any = None
_YOLO: Any = None


def release() -> None:
    """GPU 에 올려 둔 모델과 보관한 4배 결과를 내려놓는다 — GPU·일반 메모리를 다른 작업에 내줄 때.

    다음 요청 때 모델을 다시 올린다.
    """
    global _SAM, _YOLO, _UPSCALE_LAST
    with _LOCK, _UPSCALE_LOCK:
        loaded = _SAM is not None
        _SAM = _YOLO = _UPSCALE_LAST = None
    if loaded:
        import gc

        import torch

        gc.collect()
        torch.cuda.empty_cache()


class CutoutError(ValueError):
    """입력 검증 실패나 선택 영역 없음 — 사용자에게 그대로 보여 줄 메시지를 담는다."""


def pick_person(outlines: list[np.ndarray], px: float, py: float, tolerance: float) -> int | None:
    """클릭 위치에 있는 사람을 고른다.

    Args:
        outlines: 사람별 윤곽 다각형(각 [N, 2] 픽셀 좌표).
        px, py: 클릭 픽셀 좌표.
        tolerance: 윤곽 밖으로 이 픽셀만큼 벗어나도 그 사람으로 본다.

    Returns:
        클릭을 품은 사람의 인덱스. 윤곽이 겹치면 윤곽 안에 든 쪽, 그중 면적이 작은 쪽(큰 사람 앞에
        선 작은 사람)을 고른다. 해당하는 사람이 없으면 None.
    """
    import cv2

    best: int | None = None
    best_key: tuple[bool, float] | None = None
    for i, poly in enumerate(outlines):
        if len(poly) < 3:
            continue
        contour = np.asarray(poly, np.float32)
        depth = cv2.pointPolygonTest(contour, (float(px), float(py)), True)
        if depth < -tolerance:
            continue
        key = (depth < 0, float(cv2.contourArea(contour)))
        if best_key is None or key < best_key:
            best, best_key = i, key
    return best


def keep_clicked_piece(mask: np.ndarray, ix: int, iy: int) -> np.ndarray:
    """마스크에서 클릭 자리와 이어진 덩어리만 남긴다.

    SAM2 는 픽셀마다 따로 판정하므로, 범위 안에 있는 비슷한 색(옆 사람의 피부 등)이 떨어진 조각으로
    함께 뽑힐 수 있다. 팔찌·시계 줄처럼 가는 틈으로 끊긴 부분은 한 덩어리로 보도록 긴 변의 1/400
    (최소 2px) 이내의 틈은 이어진 것으로 친다. 떨어진 부분이 필요하면 그 자리를 따로 누르면 된다.

    Args:
        mask: 대상 영역 [H, W] bool.
        ix, iy: 클릭 픽셀 좌표.

    Returns:
        클릭 자리와 이어진 영역만 남긴 마스크. 클릭 자리가 마스크 밖이면 그대로 돌려준다.
    """
    import cv2

    if not mask[iy, ix]:
        return mask
    r = max(2, max(mask.shape) // 400)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    _, labels = cv2.connectedComponents(cv2.dilate(mask.astype(np.uint8), kernel))
    return mask & (labels == labels[iy, ix])


def cut_to_part(mask: np.ndarray, faces: np.ndarray, part: str) -> np.ndarray:
    """고른 영역을 덩어리마다 그 안의 가장 큰 얼굴을 기준으로 잘라 낸다 — 가로로 잘라 위쪽만 남기거나
    (상반신·얼굴), 눈·코·입을 두르는 타원 안만 남긴다(얼굴만).

    덩어리는 `keep_clicked_piece` 와 같이 가는 틈(긴 변의 1/400, 최소 2px)은 이어진 것으로 본다.
    얼굴 상자 한가운데가 덩어리 안에 들면 그 덩어리의 얼굴이다. 절단선은 얼굴 상자의 아래 끝 y2 와
    높이 fh 로 `y < y2 + 배수 * fh`(배수는 `PARTS`) 인 행만 남긴다. `OVAL` 이면 그 얼굴의 다섯 점(두 눈·코·
    입 양 끝)으로 잡은 타원 안만 남긴다 — 얼굴을 옆으로 돌리거나 숙여 두 눈 사이나 눈~입 거리가 짧게 찍혀도
    타원이 가늘어지지 않게 반지름은 다른 쪽 거리의 절반 남짓을 밑돌지 않는다. 얼굴이 없는 덩어리는 그대로 둔다.

    Args:
        mask: 고른 영역 [H, W] bool. 원본은 바꾸지 않는다.
        faces: 얼굴 [N, 4] 이상 픽셀 (x1, y1, x2, y2, ...) — 사진 전체에서 찾은 것(없으면 0행). `OVAL` 은
            상자 뒤에 다섯 점 (왼눈 x, y, 오른눈 x, y, 코 x, y, 입 왼끝 x, y, 입 오른끝 x, y)이 붙은 [N, 14].
        part: 선택 범위 — `PARTS` 의 키("upper"·"face") 또는 `OVAL`("oval").

    Returns:
        잘라 낸 [H, W] bool 마스크.

    Raises:
        CutoutError: 어느 덩어리에서도 얼굴을 찾지 못했을 때.
    """
    import cv2

    h, w = mask.shape
    r = max(2, max(h, w) // 400)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    _, labels = cv2.connectedComponents(cv2.dilate(mask.astype(np.uint8), kernel))
    labels[~mask] = 0  # 덩어리 번호는 고른 픽셀에만 남긴다
    # 덩어리 번호 -> 그 안의 가장 큰 얼굴 (넓이, faces 의 그 행)
    best: dict[int, tuple[float, np.ndarray]] = {}
    for face in faces:
        x1, y1, x2, y2 = face[:4]
        cx, cy = int((x1 + x2) / 2), int((y1 + y2) / 2)
        if not (0 <= cx < w and 0 <= cy < h) or not labels[cy, cx]:
            continue
        lab = int(labels[cy, cx])
        area = float((x2 - x1) * (y2 - y1))
        if lab not in best or area > best[lab][0]:
            best[lab] = (area, face)
    if not best:
        raise CutoutError("고른 대상에서 얼굴을 찾지 못했습니다. 범위를 '인물 전체'로 골라 주세요.")
    out = mask.copy()
    rows = np.arange(h)[:, None]
    for lab, (_, face) in best.items():
        if part == OVAL:
            left, right, _nose, mouth_l, mouth_r = face[4:14].reshape(5, 2).astype(float)
            eyes, mouth = (left + right) / 2, (mouth_l + mouth_r) / 2
            wide, tall = float(np.hypot(*(right - left))), float(np.hypot(*(mouth - eyes)))
            center = (eyes + mouth) / 2
            axes = (2 * max(_OVAL_W * wide, 0.6 * tall), 2 * max(_OVAL_H * tall, 0.5 * wide))
            angle = float(np.degrees(np.arctan2(right[1] - left[1], right[0] - left[0])))
            oval = np.zeros((h, w), np.uint8)
            cv2.ellipse(oval, ((float(center[0]), float(center[1])), axes, angle), 1, -1)
            out &= ~((labels == lab) & (oval == 0))
        else:
            y1, y2 = float(face[1]), float(face[3])
            out &= ~((labels == lab) & (rows >= y2 + PARTS[part] * (y2 - y1)))
    return out


def apply_margin(mask: np.ndarray, margin: int) -> np.ndarray:
    """마스크의 경계를 margin 픽셀만큼 넓히거나 깎는다.

    Args:
        mask: (H, W) bool 마스크.
        margin: 경계 여유(픽셀). 양수면 경계를 그만큼 바깥으로 넓혀 배경을 조금 남기고,
            음수면 안쪽으로 깎아 테두리에 묻은 배경을 덜어낸다. 0 이면 그대로 돌려준다.

    Returns:
        (H, W) bool 마스크.
    """
    import cv2

    # 경계에서의 거리로 넓히고 깎는다 — 여유가 커도 처리 시간이 같다
    if margin > 0:
        return cv2.distanceTransform((~mask).astype(np.uint8), cv2.DIST_L2, 5) <= margin
    if margin < 0:
        return cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 5) > -margin
    return mask


def upscale(rgb: np.ndarray, stale: Callable[[], bool] | None = None) -> np.ndarray:
    """Real-ESRGAN 으로 화질을 개선하며 4배로 키운다.

    무엇을: Real-ESRGAN 은 저해상도 사진에서 고해상도 사진을 추정해 그려 내는 초해상도
    (super-resolution) 모델이다. 픽셀을 늘리기만 하는 단순 확대와 달리 윤곽을 또렷하게 하고 압축
    잡음을 줄인다. 왜 외부 프로그램인가: 영상 화질 개선과 같은 ncnn-vulkan 실행 파일을 그대로 써서
    모델·의존성을 늘리지 않는다. 모델 배율은 4배 고정이라 더 작은 결과는 부르는 쪽이 줄여서 만든다.
    마지막으로 키운 결과 하나를 보관해, 같은 그림을 다시 넣으면 프로그램을 돌리지 않고 그것을 돌려준다.

    Args:
        rgb: (H, W, 3) uint8 RGB.
        stale: 이 결과가 더는 필요 없어졌는지 알려 주는 함수 — 수 초 걸리는 일이라, 차례를 기다리거나
            돌리는 도중에 True 가 되면 그만둔다(설정을 연달아 바꿀 때 옛 요청이 쌓이지 않게).

    Returns:
        (H*4, W*4, 3) uint8 RGB. 보관본과 같은 배열이라 읽기 전용이다.

    Raises:
        CutoutError: 실행 파일이 없거나 실행에 실패했을 때(GPU 메모리 부족 포함), 그만뒀을 때.
    """
    import cv2

    from packages.enhancer.config import enhance_config

    cfg = enhance_config()
    bin_ = Path(cfg["realesrgan_bin"])
    if not bin_.is_file():
        raise CutoutError("화질 개선 프로그램을 찾을 수 없습니다(enhance.realesrgan_bin)")
    global _UPSCALE_LAST
    key = hashlib.sha1(repr(rgb.shape).encode() + rgb.tobytes()).digest()
    with _UPSCALE_LOCK, tempfile.TemporaryDirectory() as tmp:
        if _UPSCALE_LAST and _UPSCALE_LAST[0] == key:
            return _UPSCALE_LAST[1]
        src, dst = Path(tmp) / "in.png", Path(tmp) / "out.png"
        src.write_bytes(cv2.imencode(".png", rgb[..., ::-1])[1].tobytes())
        cmd = [bin_, "-i", src, "-o", dst, "-n", cfg["esrgan_models"]["photo"], "-s", "4"]
        cmd = [str(c) for c in cmd + ["-f", "png", "-m", bin_.parent / "models"]]
        log_file = Path(tmp) / "log.txt"
        with log_file.open("wb") as lf:
            # 차례를 기다리는 사이에 필요 없어졌으면 프로그램을 띄우지 않는다
            proc = None if stale and stale() else subprocess.Popen(cmd, stdout=lf, stderr=lf)
            while proc and proc.poll() is None:
                if stale and stale():
                    proc.kill()
                    proc.wait()
                    proc = None
                time.sleep(0.05)
        if proc is None:
            raise CutoutError("새 요청이 들어와 화질 개선을 그만뒀습니다")
        log_text = log_file.read_text(encoding="utf-8", errors="replace")
        # ncnn 은 VRAM 이 모자라면 오류로 끝나지 않고 검은 그림을 쓴다 — 로그로 판별한다
        failed = proc.returncode != 0 or not dst.is_file() or "failed" in log_text
        if failed:
            log.error("photo upscale failed(rc=%s): %s", proc.returncode, log_text[-400:])
            raise CutoutError(
                "화질 개선에 실패했습니다. GPU 를 쓰는 다른 작업을 줄이고 다시 해 보세요."
            )
        out = cv2.imdecode(np.frombuffer(dst.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
        out = np.ascontiguousarray(out[..., ::-1])
        out.flags.writeable = False
        _UPSCALE_LAST = (key, out)
    return out


def compose_cutout(
    rgb: np.ndarray,
    mask: np.ndarray,
    enhance: int = 0,
    face: str = "",
    stale: Callable[[], bool] | None = None,
    opacity: np.ndarray | None = None,
    sharpen: str = "esrgan",
) -> tuple[bytes, tuple[int, int, int, int], int]:
    """마스크 바깥을 투명하게 만들고 마스크 경계로 잘라 PNG 로 인코딩한다.

    가장자리는 계단 현상이 없도록 부드럽게 하되 마스크 안쪽으로만 흐리게 한다 — 바깥으로 번지면
    배경색이 테두리에 묻어 나온다. 완전히 투명한 곳은 색도 지운다 — 색을 남겨 두면 파일의 투명도만
    벗겨 가려 둔 배경을 볼 수 있다.

    Args:
        rgb: 원본 이미지 [H, W, 3] uint8.
        mask: 대상 영역 [H, W] bool.
        enhance: 화질 개선 — 0 이면 하지 않고, 1·2·4 면 잘라 낸 부분을 `upscale` 로 4배 키운 뒤 그
            배율로 줄인다. 1 은 크기를 그대로 두고 또렷하게만 한다(키웠다 줄이면 윤곽이 선명해지고
            잡음이 준다).
        face: 마스크 안의 얼굴을 복원할 모델의 이름(`restore_faces`), 빈 문자열이면 하지 않는다 —
            화질 개선을 함께 하면 4배로 키운(sharpen 이 redraw 면 다시 그린) 크기에서 복원한 뒤 줄인다.
        stale: 화질 개선을 도중에 그만둘지 알려 주는 함수(`upscale` 참고).
        opacity: 원본이 갖고 있던 불투명도 [H, W] uint8(없으면 None) — 결과는 이보다 불투명해지지
            않는다(이미 뽑아낸 PNG 를 다시 넣었을 때 투명했던 곳이 되살아나지 않게).
        sharpen: 화질 개선 방식(`SHARPENS`) — redraw 면 4배로 키우지 않고 결과 배율로 바로 다시 그린다.
            enhance 가 0 이면 쓰지 않는다.

    Returns:
        (RGBA PNG 바이트 — 크기는 위치의 w·h 에 결과 배율(enhance, 0 이면 1)을 곱한 값,
         원본에서의 위치 (x, y, w, h) 픽셀,
         복원한 얼굴 수).

    Raises:
        CutoutError: 마스크가 비어 있을 때, 화질 개선하기에 결과가 너무 클 때, 화질 개선에 실패했을 때,
            얼굴 복원 모델이 없을 때.
    """
    import cv2

    ys, xs = np.where(mask)
    if len(xs) == 0:
        raise CutoutError("선택된 영역이 없습니다. 다른 곳을 눌러 보세요.")
    h, w = mask.shape
    x1, x2 = int(xs.min()), int(xs.max()) + 1
    y1, y2 = int(ys.min()), int(ys.max()) + 1
    color = rgb[y1:y2, x1:x2]
    scale = max(enhance, 1)  # 결과 배율
    redrawn = enhance > 0 and sharpen == "redraw"
    if redrawn:
        area, limit = (x2 - x1) * (y2 - y1), redraw.MAX_OUT // (scale * scale)
        if area > limit:
            raise CutoutError(
                f"결과가 커서 {scale}배로 다시 그릴 수 없습니다"
                f"(지금 {area // 10_000}만 화소, 최대 {limit // 10_000}만 화소). "
                + ("배율을 낮추거나, " if scale > 1 else "")
                + "결과의 테두리를 끌어 잘라 내거나, '빠르게' 방식으로 바꿔 주세요."
            )
        try:
            color = redraw.redraw(color, scale, stale)
        except EditError as e:
            raise CutoutError(str(e)) from e
    elif enhance:
        area = (x2 - x1) * (y2 - y1)
        if area > MAX_UPSCALE_IN or area * scale * scale > MAX_UPSCALE_OUT:
            limit = min(MAX_UPSCALE_IN, MAX_UPSCALE_OUT // (scale * scale)) // 10_000
            raise CutoutError(
                f"결과가 커서 {scale}배 화질 개선을 할 수 없습니다"
                f"(지금 {area // 10_000}만 화소, 최대 {limit}만 화소). "
                + ("배율을 낮추거나 꺼 주세요." if scale > 1 else "화질 개선을 꺼 주세요.")
            )
        color = upscale(color, stale)
    faces = 0
    if face:
        from packages.photo.face import FaceRestoreError, restore_faces

        try:
            color, faces = restore_faces(color, mask[y1:y2, x1:x2], face)
        except FaceRestoreError as e:
            raise CutoutError(str(e)) from e
    if enhance and not redrawn and scale != 4:  # 4배로 키운 것을 결과 배율로 줄인다
        size = ((x2 - x1) * scale, (y2 - y1) * scale)
        color = cv2.resize(color, size, interpolation=cv2.INTER_AREA)

    # 가장자리 처리는 경계 둘레만 있으면 된다 — 흐림 반경만큼 여유를 두고 잘라서 계산한다
    sigma = max(max(h, w) / 2000, 0.6)
    pad = math.ceil(sigma * 4) + 1
    px1, py1 = max(x1 - pad, 0), max(y1 - pad, 0)
    soft = mask[py1 : min(y2 + pad, h), px1 : min(x2 + pad, w)].astype(np.float32)
    if scale > 1:  # 키운 크기에서 경계가 계단지지 않게 마스크도 부드럽게 키운다
        soft = cv2.resize(soft, None, fx=scale, fy=scale, interpolation=cv2.INTER_LINEAR)
    soft = cv2.GaussianBlur(soft, (0, 0), sigma * scale)
    # 흐린 값은 원래 경계에서 0.5 — 0.5 이하를 버려 경계 바깥은 0, 안쪽으로 갈수록 1 이 되게 한다
    alpha = np.clip((soft - 0.5) * 2, 0, 1)
    ax, ay = (x1 - px1) * scale, (y1 - py1) * scale
    alpha = np.round(alpha[ay : ay + (y2 - y1) * scale, ax : ax + (x2 - x1) * scale] * 255)
    alpha = alpha.astype(np.uint8)
    if opacity is not None:
        was = opacity[y1:y2, x1:x2]
        if scale > 1:
            was = cv2.resize(was, None, fx=scale, fy=scale, interpolation=cv2.INTER_LINEAR)
        alpha = np.minimum(alpha, was)
    rgba = np.dstack([np.where(alpha[..., None] > 0, color, 0).astype(np.uint8), alpha])
    ok, buf = cv2.imencode(
        ".png", cv2.cvtColor(rgba, cv2.COLOR_RGBA2BGRA), [cv2.IMWRITE_PNG_COMPRESSION, 3]
    )
    if not ok:
        raise CutoutError("PNG 인코딩에 실패했습니다")
    return buf.tobytes(), (x1, y1, x2 - x1, y2 - y1), faces


def _load_image(data: bytes) -> tuple[np.ndarray, np.ndarray | None]:
    """이미지 바이트 -> EXIF 방향을 반영한 (RGB 배열 [H, W, 3], 불투명도 [H, W] uint8).

    불투명도는 투명한 곳이 있는 사진(뽑아낸 PNG 등)에서만 돌려주고, 전부 불투명하면 None 이다.
    실패 시 CutoutError.
    """
    from PIL import Image, ImageOps

    try:
        src = Image.open(io.BytesIO(data))
        if src.size[0] * src.size[1] > MAX_PIXELS:  # 헤더 기준 — 완전 디코딩 전에 차단
            raise CutoutError("이미지 해상도가 너무 큽니다")
        src = ImageOps.exif_transpose(src) or src
        if src.mode not in ("RGBA", "LA", "PA") and "transparency" not in src.info:
            return np.ascontiguousarray(np.asarray(src.convert("RGB"))), None
        rgba = np.asarray(src.convert("RGBA"))
        opacity = np.ascontiguousarray(rgba[..., 3])
        return np.ascontiguousarray(rgba[..., :3]), None if opacity.min() == 255 else opacity
    except CutoutError:
        raise
    except Exception as e:  # noqa: BLE001 — 디코딩 불가 통합 처리
        raise CutoutError(f"이미지를 디코딩할 수 없습니다: {e}") from e


def _models() -> tuple[Any, Any, int]:
    """(SAM2 이미지 예측기, YOLO 사람 검출기, YOLO 입력 크기) — 첫 호출 때 GPU 에 올려 재사용한다."""
    global _SAM, _YOLO
    cfg = stabilize_config()
    if _SAM is None:
        from sam2.build_sam import build_sam2
        from sam2.sam2_image_predictor import SAM2ImagePredictor
        from ultralytics import YOLO

        log.info("loading SAM2 + YOLO for cutout")
        _SAM = SAM2ImagePredictor(
            build_sam2(cfg["sam2_config"], str(repo_path(cfg["sam2_checkpoint"])), device="cuda")
        )
        _YOLO = YOLO(str(repo_path(cfg["segment_model"])))
    return _SAM, _YOLO, int(cfg["segment_imgsz"])


def apply_strokes(mask: np.ndarray, strokes: list[Stroke]) -> np.ndarray:
    """브러시 칠을 순서대로 마스크에 더하거나 뺀다.

    칠 하나는 원형 붓이 점들을 따라 지나간 자국이다(점이 하나면 원 하나).

    Args:
        mask: (H, W) bool 마스크. 원본은 바꾸지 않는다.
        strokes: 칠 목록 — 앞에서부터 차례로 적용하므로 뒤의 칠이 앞의 칠을 덮는다.

    Returns:
        칠을 반영한 (H, W) bool 마스크.
    """
    import cv2

    h, w = mask.shape
    out = mask.copy()
    for add, r, pts in strokes:
        radius = max(1, round(r * max(h, w)))
        xy = np.array([[round(x * w), round(y * h)] for x, y in pts], np.int32)
        layer = np.zeros((h, w), np.uint8)
        cv2.circle(layer, (int(xy[0][0]), int(xy[0][1])), radius, 255, -1)
        if len(xy) > 1:  # 굵은 선은 끝이 둥글게 그려진다 = 원형 붓이 지나간 자국
            cv2.polylines(layer, [xy], False, 255, thickness=radius * 2)
        if add:
            out |= layer > 0
        else:
            out &= layer == 0
    return out


def cutout(
    data: bytes,
    points: list[tuple[float, float]],
    margin: float = 0.0,
    strokes: list[Stroke] | None = None,
    enhance: int = 0,
    face: str = "",
    stale: Callable[[], bool] | None = None,
    bright: int = 0,
    corners: bool = False,
    part: str = "",
    sharpen: str = "esrgan",
    crop: tuple[int, int, int, int] | None = None,
) -> dict[str, Any]:
    """사진에서 클릭한 대상들을 함께 뽑아낸다.

    Args:
        data: 이미지 파일 바이트.
        points: 클릭 위치 (x, y) 목록 — 0~1 정규화 좌표, 왼쪽 위가 원점. 점마다 대상 하나를 따로
            고르고 그 합집합을 뽑는다(사람 + 가방처럼).
        margin: 경계 여유(대상 크기 대비 %). 양수 = 바깥으로 넓힘, 음수 = 안쪽으로 깎음.
            클릭으로 고른 영역에만 적용한다(브러시 칠은 칠한 그대로).
            대상 크기는 고른 영역 넓이의 제곱근이다 — 사진 해상도나 대상이 사진에서 차지하는
            비중과 무관하게 같은 값이면 같은 두께로 보이고, 팔을 벌린 자세에도 흔들리지 않는다.
        strokes: 브러시 칠 목록 — 클릭으로 고른 영역(경계 여유 적용 뒤) 위에 순서대로 더하거나
            뺀다. 칠한 자리는 여유 없이 칠한 그대로다. 좌표는 사진
            밖(-1~2)까지 받는다(붓이 가장자리에 걸칠 수 있다). 더하는 칠이 있으면 points 는
            비어도 되고, 그때는 모델을 쓰지 않는다. points 도 더하는 칠도 없으면 사진 전체가
            대상이고(뽑지 않고 화질 개선만 할 때), 빼는 칠은 전체에서 뺀다.
        enhance: 화질 개선 — 0(끔)·1·2·4. 결과 PNG 가 box 크기의 그 배수다(1 은 크기 그대로).
        face: 뽑아낸 대상의 얼굴을 복원할 모델의 이름(`photo.face_restore_models` 의 키),
            빈 문자열이면 하지 않는다.
        stale: 화질 개선을 도중에 그만둘지 알려 주는 함수(`upscale` 참고).
        bright: 밝게 — 0(끔)·1(조금)·2(많이). 어두운 곳을 끌어올린다(`tone.brighten`). 대상을 고르는
            데는 원래 사진을 쓰고, 화질 개선·얼굴 복원은 밝게 한 사진으로 한다(밝게 한 뒤에 키워야
            어두운 곳이 뭉개지지 않는다).
        corners: 사진 네 모서리의 흰 부분을 맞닿은 사진을 이어 그려 채울지(`corners.fill_white_corners`).
            대상을 고르는 데는 원래 사진을 쓰고, 밝게·화질 개선·얼굴 복원은 채운 사진으로 한다.
        part: 선택 범위 — ""(고른 대상 전체)·"upper"(상반신)·"face"(얼굴, 머리카락 포함)·
            "oval"(얼굴만 — 눈·코·입 둘레, 이마·턱·목·머리카락 제외).
            클릭으로 고른 영역에만, 경계 여유·브러시 칠보다 먼저 적용한다(`cut_to_part`).
            points 가 없으면 무시한다.
        sharpen: 화질 개선 방식 — "esrgan"(윤곽을 또렷하게)·"redraw"(없어진 세부까지 추정해 다시 그리기,
            `packages.photo.redraw`). enhance 가 0 이면 무시한다.
        crop: 결과로 남길 범위 — 원본 픽셀 (왼쪽, 위, 오른쪽, 아래), 없으면 자르지 않는다. 화질 개선·얼굴 복원은
            이 안쪽만 한다(크기 한도도 이 범위로 잰다). 대상 고르기·흰 모서리 채우기·밝게는 사진 전체로 한다.

    Returns:
        {"png": RGBA PNG 바이트, "box": 원본에서의 위치 (x, y, w, h) 픽셀,
         "width"·"height": 원본 크기,
         "size": 대상 크기(픽셀) — 클릭으로 고른 영역 넓이의 제곱근(범위 적용 뒤, 여유·칠 적용 전),
         "faces": 복원한 얼굴 수, "corners": 채운 모서리 수,
         "whole": 선택 범위로 자르기 전의 대상 전체 {"png", "box"} — part 를 주지 않았으면 None. 화면이
            경계를 늘여 잘렸던 부분을 되살릴 때 다시 오려 내지 않고 쓴다(경계 여유·칠은 같게 입힌다)}.

    Raises:
        CutoutError: 입력 검증 실패, 디코딩 실패, 선택 영역 없음, 상반신·얼굴인데 얼굴을 못 찾음.
    """
    if not data:
        raise CutoutError("빈 파일입니다")
    if part and part not in PARTS and part != OVAL:
        raise CutoutError(
            "선택 범위는 전체·upper(상반신)·face(얼굴)·oval(얼굴만) 중 하나여야 합니다"
        )
    if len(data) > MAX_BYTES:
        raise CutoutError(f"파일이 너무 큽니다(최대 {MAX_BYTES // (1024 * 1024)}MB)")
    strokes = strokes or []
    if enhance not in (0, 1, 2, 4):
        raise CutoutError("화질 개선은 0(끔)·1·2·4 중 하나여야 합니다")
    if sharpen not in SHARPENS:
        raise CutoutError(f"화질 개선 방식은 {'·'.join(SHARPENS)} 중 하나여야 합니다")
    if bright and bright not in GAMMAS:
        raise CutoutError("밝게는 0(끔)·1·2 중 하나여야 합니다")
    if face:
        from packages.photo.face import face_models

        if face not in face_models():
            raise CutoutError(f"얼굴 복원 모델은 {'·'.join(face_models())} 중 하나여야 합니다")
    if any(not (0 <= x <= 1 and 0 <= y <= 1) for x, y in points):
        raise CutoutError("좌표는 0~1 이어야 합니다")
    if crop and not (0 <= crop[0] < crop[2] and 0 <= crop[1] < crop[3]):
        raise CutoutError("자를 범위가 올바르지 않습니다")
    if len(strokes) > MAX_STROKES:
        raise CutoutError(f"브러시 칠이 너무 많습니다(최대 {MAX_STROKES}개)")
    for _, r, pts in strokes:
        if not (0 < r <= 0.5) or not (0 < len(pts) <= MAX_STROKE_POINTS):
            raise CutoutError("브러시 칠의 크기나 점 개수가 범위를 벗어났습니다")
        if any(not (-1 <= x <= 2 and -1 <= y <= 2) for x, y in pts):
            raise CutoutError("브러시 좌표가 범위를 벗어났습니다")

    rgb, opacity = _load_image(data)
    h, w = rgb.shape[:2]
    # 누른 곳도 더하는 칠도 없으면 사진 전체가 대상이다(뽑지 않고 화질 개선만 할 때)
    whole = not points and not any(add for add, _, _ in strokes)
    selected = np.ones((h, w), bool) if whole else np.zeros((h, w), bool)
    size = 0.0
    uncut: np.ndarray | None = None  # 선택 범위로 자르기 전의 대상 전체 — part 를 줬을 때만
    if points:
        selected = _select_clicked(rgb, points)
        if part:
            uncut = selected
            selected = cut_to_part(selected, _detect_faces(rgb), part)
        # 경계 여유는 모델이 고른 영역에만 — 칠은 그 뒤에 입혀 칠한 그대로 남긴다
        size = math.sqrt(int(selected.sum()))
        grow = math.floor(margin / 100 * size + 0.5)
        selected = apply_margin(selected, grow)
        if uncut is not None:
            uncut = apply_margin(uncut, grow)
    selected = apply_strokes(selected, strokes)
    if uncut is not None:
        uncut = apply_strokes(uncut, strokes)
    if opacity is not None and not whole:  # 투명한 곳에는 고를 것이 없다
        selected &= opacity > 0
        if uncut is not None:
            uncut &= opacity > 0
    filled = 0
    if corners:
        rgb, filled = fill_white_corners(rgb)
    if bright:
        rgb = brighten(rgb, bright)
    left, top, right, bottom = crop or (0, 0, w, h)
    kept = np.s_[top:bottom, left:right]

    def compose(mask: np.ndarray) -> tuple[bytes, tuple[int, int, int, int], int]:
        """남길 범위만 만들고, 위치는 사진 전체 기준으로 되돌린다."""
        clear = None if opacity is None else opacity[kept]
        png, (x, y, bw, bh), faces = compose_cutout(
            rgb[kept], mask[kept], enhance, face, stale, clear, sharpen
        )
        return png, (x + left, y + top, bw, bh), faces

    png, out_box, faces = compose(selected)
    entire = None
    if uncut is not None:
        entire_png, entire_box, _ = compose(uncut)
        entire = {"png": entire_png, "box": entire_box}
    return {
        "png": png,
        "box": out_box,
        "width": w,
        "height": h,
        "size": size,
        "faces": faces,
        "corners": filled,
        "whole": entire,
    }


def _detect_faces(rgb: np.ndarray) -> np.ndarray:
    """사진 전체에서 얼굴 상자와 다섯 점(두 눈·코·입 양 끝)을 찾는다 — 선택 범위(`cut_to_part`)의 기준.

    얼굴 검색·얼굴 복원과 같은 InsightFace 인스턴스(API 기동 때 미리 올려 프로세스에 남는다)의
    검출기만 쓴다. 점수가 얼굴 복원과 같은 기준 미만인 검출은 버린다.

    Args:
        rgb: (H, W, 3) uint8 RGB.

    Returns:
        얼굴 [N, 14] float 픽셀 — 상자 (x1, y1, x2, y2) 뒤에 다섯 점 (왼눈, 오른눈, 코, 입 왼끝, 입 오른끝)의
        x, y 가 차례로 붙는다. 없으면 [0, 14].
    """
    from packages.indexer.faces import _load_face_app
    from packages.photo.face import _MIN_SCORE

    boxes, points = _load_face_app().det_model.detect(
        np.ascontiguousarray(rgb[..., ::-1]), max_num=0, metric="default"
    )
    if boxes is None or len(boxes) == 0:
        return np.zeros((0, 14), np.float32)
    keep = boxes[:, 4] >= _MIN_SCORE
    return np.hstack([boxes[keep, :4], points[keep].reshape(-1, 10)])


def person_boxes(rgb: np.ndarray) -> np.ndarray:
    """사진에서 사람들의 상자를 찾는다 — 오려 내기가 누른 사람을 고를 때 쓰는 검출기(YOLO)만 돌린다.

    Args:
        rgb: (H, W, 3) uint8 RGB.

    Returns:
        [N, 4] float 픽셀 (x1, y1, x2, y2). 없으면 [0, 4].
    """
    with _LOCK:
        _, yolo, imgsz = _models()
        det = yolo.predict(
            source=np.ascontiguousarray(rgb[..., ::-1]), classes=[0], imgsz=imgsz, verbose=False
        )[0]
    return det.boxes.xyxy.cpu().numpy().reshape(-1, 4)


def _select_clicked(rgb: np.ndarray, points: list[tuple[float, float]]) -> np.ndarray:
    """클릭마다 대상 하나를 모델로 골라 합친 (H, W) bool 마스크를 돌려준다.

    Args:
        rgb: (H, W, 3) uint8 RGB.
        points: 클릭 위치 (x, y) 목록 — 0~1 정규화 좌표.
    """
    import torch

    h, w = rgb.shape[:2]
    with _LOCK:
        sam, yolo, imgsz = _models()
        det = yolo.predict(
            source=np.ascontiguousarray(rgb[..., ::-1]), classes=[0], imgsz=imgsz, verbose=False
        )[0]
        outlines = list(det.masks.xy) if det.masks is not None else []
        selected = np.zeros((h, w), bool)
        with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
            sam.set_image(rgb)
            for x, y in points:
                px, py = x * w, y * h
                iy, ix = min(int(py), h - 1), min(int(px), w - 1)
                if selected[iy, ix]:  # 앞선 클릭이 이미 뽑은 자리
                    continue
                prompt = {
                    "point_coords": np.array([[px, py]], np.float32),
                    "point_labels": np.array([1], np.int32),
                }
                mask = None
                # 1) 클릭이 놓인 사람이 있으면 그 사람의 상자를 범위로 윤곽을 딴다
                idx = pick_person(outlines, px, py, _PERSON_TOLERANCE * max(h, w))
                if idx is not None:
                    box = det.boxes.xyxy[idx].cpu().numpy()
                    masks, _, _ = sam.predict(**prompt, box=box, multimask_output=False)
                    mask = masks[0] > 0
                    # 사람 윤곽이 클릭 자리를 품지 않으면 사람 옆에 붙은 물건(가방 등)을 누른 것이다
                    if not mask[iy, ix]:
                        mask = None
                # 2) 사람이 아니면 점만으로 — SAM2 가 내는 후보 3개 중 점수가 가장 높은 것
                if mask is None:
                    masks, scores, _ = sam.predict(**prompt, multimask_output=True)
                    mask = masks[int(np.argmax(scores))] > 0
                selected |= keep_clicked_piece(mask, ix, iy)
    return selected
