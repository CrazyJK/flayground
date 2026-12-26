"""사진 속 얼굴 복원 — 얼굴 복원 모델(GFPGAN·GPEN)로 흐리거나 뭉개진 얼굴을 다시 그린다.

무엇을: GFPGAN·GPEN 은 얼굴 사진만 학습한 복원 모델이다. 흐린 얼굴을 넣으면 눈·코·입·피부결을 "사람
얼굴이라면 이렇게 생겼을 것"이라는 학습 지식으로 다시 그려 낸다. 일반 초해상도(Real-ESRGAN)가
얼굴을 매끈하게 뭉개는 것과 달리 이목구비가 또렷해지지만, 원본에 없던 세부를 지어내므로
아주 흐린 얼굴은 다른 사람처럼 보일 수 있다.

어떻게: InsightFace 로 얼굴과 다섯 점(두 눈·코·입꼬리)을 찾고 → 모델이 기대하는 자리(FFHQ 정렬,
모델 입력 크기)로 얼굴을 돌려 맞춰 잘라 내고 → 모델을 돌린 뒤 → 원래 자리로 되돌려 가장자리를
흐리게 섞어 붙인다.

모델: `photo.face_restore_models` 의 이름 -> ONNX 파일(onnxruntime). 실측(사진 세 장)으로 GFPGAN
1.4(512)는 피부를 매끈하게 밀고 눈매를 바꾸는 편이고, GPEN-BFR(1024)은 피부결과 원래 인상을 더
살리되 작고 흐린 얼굴은 눈을 진하게 그린다. 입력 크기는 모델 파일에서 읽는다. 얼굴 검출기는 얼굴
검색과 같은 InsightFace 인스턴스를 함께 쓴다. 쓴 모델은 첫 호출 때 올라 프로세스에 남는다.
"""

from __future__ import annotations

import logging
import threading
from typing import Any

import numpy as np

from packages.settings import load_config, repo_path

log = logging.getLogger(__name__)

# 모델이 기대하는 두 눈·코·두 입꼬리의 자리(FFHQ 정렬, 512x512 기준 — 모델 입력 크기에 맞춰 늘린다)
_TEMPLATE = np.array(
    [
        [192.98138, 239.94708],
        [318.90277, 240.19360],
        [256.63416, 314.01935],
        [201.26117, 371.41043],
        [313.08905, 371.15118],
    ],
    np.float32,
)
_MIN_SCORE = 0.5  # 이 점수 미만의 검출은 얼굴로 보지 않는다
MAX_FACES = 20  # 한 번에 복원할 얼굴 수 상한(큰 얼굴부터)

_LOCK = threading.Lock()
_SESSIONS: dict[str, Any] = {}  # 모델 이름 -> onnxruntime 세션


class FaceRestoreError(RuntimeError):
    """얼굴 복원을 할 수 없음(모델 파일 없음 등) — 메시지를 그대로 사용자에게 보여 준다."""


def face_models() -> dict[str, str]:
    """고를 수 있는 얼굴 복원 모델 — 이름 -> ONNX 파일 경로(`photo.face_restore_models`)."""
    return load_config().get("photo", {}).get("face_restore_models") or {}


def release() -> None:
    """GPU 에 올려 둔 얼굴 복원 모델을 내려놓는다 — 다음 요청 때 다시 올린다."""
    with _LOCK:
        _SESSIONS.clear()


def _session(model: str) -> Any:
    """이름으로 고른 얼굴 복원 모델의 onnxruntime 세션 — 첫 호출 때 GPU 에 올려 재사용한다."""
    if model not in _SESSIONS:
        path = repo_path(face_models().get(model) or "")
        if not path.is_file():
            raise FaceRestoreError(
                f"얼굴 복원 모델을 찾을 수 없습니다(photo.face_restore_models.{model})"
            )
        # onnxruntime-gpu 는 CUDA DLL 을 스스로 싣지 못한다 — torch 가 먼저 올려 둔 것을 쓴다
        import onnxruntime as ort
        import torch  # noqa: F401

        log.info("loading face restore model %s", path.name)
        _SESSIONS[model] = ort.InferenceSession(
            str(path), providers=["CUDAExecutionProvider", "CPUExecutionProvider"]
        )
    return _SESSIONS[model]


def _blend_mask(size: int) -> np.ndarray:
    """붙일 때 쓰는 섞는 비율 [size, size] — 가운데는 1, 가장자리로 갈수록 0."""
    import cv2

    edge = size // 13  # 가장자리 띠는 거의 섞지 않는다(잘라 낸 경계가 비치지 않게)
    mask = np.zeros((size, size), np.float32)
    mask[edge:-edge, edge:-edge] = 1
    return cv2.GaussianBlur(mask, (0, 0), edge / 2)


def restore_faces(
    rgb: np.ndarray, keep: np.ndarray | None = None, model: str = "gfpgan"
) -> tuple[np.ndarray, int]:
    """사진에서 얼굴을 찾아 복원한 사진을 돌려준다.

    Args:
        rgb: (H, W, 3) uint8 RGB.
        keep: 복원할 영역 [h, w] bool — 얼굴 한가운데(코)가 이 영역 밖이면 건너뛴다.
            크기는 rgb 와 달라도 되고(같은 범위를 덮는 것으로 보고 비율로 맞춘다), None 이면 전부.
        model: 쓸 모델의 이름(`face_models` 의 키).

    Returns:
        (복원한 (H, W, 3) uint8 RGB — 얼굴이 없으면 rgb 그대로, 복원한 얼굴 수).

    Raises:
        FaceRestoreError: 그 이름의 모델이 없거나 파일이 없을 때.
    """
    import cv2

    from packages.indexer.faces import _load_face_app

    h, w = rgb.shape[:2]
    with _LOCK:
        session = _session(model)
        size = int(session.get_inputs()[0].shape[2])  # 모델 입출력 한 변(픽셀)
        template = _TEMPLATE * (size / 512)
        boxes, kpss = _load_face_app().det_model.detect(
            np.ascontiguousarray(rgb[..., ::-1]), max_num=0, metric="default"
        )
        if kpss is None or len(kpss) == 0:
            return rgb, 0
        # 큰 얼굴부터 — 상한에 걸리면 작은 얼굴이 빠진다
        order = np.argsort(-(boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1]))
        blend = _blend_mask(size)
        out = rgb.copy()
        done = 0
        for i in order[:MAX_FACES]:
            kps = kpss[i].astype(np.float32)
            if boxes[i, 4] < _MIN_SCORE:
                continue
            if keep is not None:
                ky = min(int(kps[2, 1] * keep.shape[0] / h), keep.shape[0] - 1)
                kx = min(int(kps[2, 0] * keep.shape[1] / w), keep.shape[1] - 1)
                if ky < 0 or kx < 0 or not keep[ky, kx]:
                    continue
            # 얼굴을 모델이 기대하는 자리로 옮기는 변환(회전·크기·이동)
            matrix = cv2.estimateAffinePartial2D(kps, template, method=cv2.LMEDS)[0]
            if matrix is None:
                continue
            face = cv2.warpAffine(
                rgb, matrix, (size, size), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE
            )
            x = ((face.astype(np.float32) / 255 - 0.5) / 0.5).transpose(2, 0, 1)[None]
            y = session.run(None, {session.get_inputs()[0].name: x})[0][0]
            restored = ((np.clip(y, -1, 1) + 1) * 127.5).transpose(1, 2, 0)

            # 원래 자리로 되돌려 붙인다 — 큰 사진 전체를 다시 그리지 않도록 얼굴 둘레만 다룬다
            inverse = cv2.invertAffineTransform(matrix)
            corners = np.array([[0, 0], [size, 0], [size, size], [0, size]], np.float32)
            moved = corners @ inverse[:, :2].T + inverse[:, 2]
            x1, y1 = np.floor(moved.min(0)).astype(int)
            x2, y2 = np.ceil(moved.max(0)).astype(int)
            x1, y1, x2, y2 = max(x1, 0), max(y1, 0), min(x2, w), min(y2, h)
            if x2 <= x1 or y2 <= y1:
                continue
            inverse[:, 2] -= (x1, y1)
            area = (int(x2 - x1), int(y2 - y1))  # size(모델 한 변)를 덮어쓰면 다음 얼굴에서 틀린다
            patch = cv2.warpAffine(restored, inverse, area, flags=cv2.INTER_LINEAR)
            alpha = cv2.warpAffine(blend, inverse, area, flags=cv2.INTER_LINEAR)[..., None]
            region = out[y1:y2, x1:x2]
            out[y1:y2, x1:x2] = np.round(patch * alpha + region * (1 - alpha)).astype(np.uint8)
            done += 1
    return out, done
