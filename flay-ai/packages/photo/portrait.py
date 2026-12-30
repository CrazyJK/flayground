"""인물 사진 뽑기 — 소스 폴더의 사진·영상에서 기준 인물의 얼굴이 잘 나온 장면을 골라 사진으로 만든다.

무엇을: 소스(아이폰 라이브 포토 = 같은 이름의 사진 + 짧은 영상, 긴 영상, 사진)를 하나씩 훑어
기준 인물과 같은 얼굴이 나온 프레임을 찾고, 얼굴 화질 점수가 높은 것을 후보로 내놓는다. 고른
후보는 밝게·선명하게·얼굴 복원을 여러 조합으로 만들어 보여 주고, 그중 고른 것만 결과 폴더에 둔다.

어떻게:
  1) 기준 얼굴 — 아무 소스의 한 장면에서 얼굴을 골라 그 얼굴의 임베딩(얼굴을 512개 숫자로 요약한
     벡터 — 같은 사람이면 방향이 비슷하다)을 보관한다. 여러 개를 둘 수 있고 가장 닮은 것으로 견준다.
  2) 훑기 — 영상을 처음부터 차례로 풀며 일정 간격의 프레임에서 얼굴을 찾고(InsightFace 검출),
     충분히 큰 얼굴만 임베딩을 구해 기준과 코사인 유사도(두 벡터 방향이 얼마나 같은지, 1 = 같음)를
     잰다. 기준과 닮은 얼굴에는 화질 점수(크기 × 선명도 × 정면을 보는 정도)를 매긴다. 이 단계는
     프레임을 저장하지 않는다.
  3) 후보 — 점수가 높고 서로 시간이 떨어진 프레임만 골라 영상을 한 번 더 풀며 PNG 로 남긴다.
     라이브 포토의 사진(영상보다 해상도가 훨씬 높다)은 기준 인물이 있으면 늘 후보에 든다.
  4) 조합 — 후보 하나를 얼굴 중심으로 자르거나 프레임 그대로 두고, 밝게(`tone.brighten`) →
     선명하게(`cutout.upscale`, Real-ESRGAN 4배 뒤 줄이기) → 얼굴 복원(`face.restore_faces`)을 고른
     값의 모든 조합으로 만든다. 순서와 방법은 사진 편집(`cutout.compose_cutout`)과 같다.
  5) 보관 — 고른 조합의 파일만 결과 폴더로 복사한다.
  6) 화질 개선 — 보관한 사진 한 장을 4)와 같은 방법으로 조합을 만들고, 고른 것만 다른 폴더에 저장한다.

모델: 얼굴 검출·임베딩은 얼굴 검색과 같은 InsightFace 인스턴스, 얼굴 복원·화질 개선은 사진 편집과
같은 모델을 함께 쓴다 — 새 모델은 없다. 설정은 `config.yaml` 의 `photo.portrait`.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import re
import shutil
import threading
import time
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from packages.jsonfile import write_json_atomic
from packages.settings import load_config, repo_path

log = logging.getLogger(__name__)

IMAGE_EXT = (".jpg", ".jpeg", ".png", ".webp")
VIDEO_EXT = (".mov", ".mp4", ".m4v", ".mkv", ".webm")
SCOPES = ("crop", "whole")  # 조합을 만들 범위 — 얼굴 중심으로 자르기 | 프레임 전체
MARGIN_RANGE = (1.2, 6.0)  # 얼굴 중심으로 자를 때 한 변 = 얼굴 크기 × 이 배수
ENHANCES = (0, 1, 2, 4)  # 선명하게 — 0 = 끔, 나머지는 결과 배율(1 = 크기 그대로)
MAX_VARIANTS = 48  # 한 번에 만들 조합 수 상한
_MIN_SCORE = 0.5  # 이 점수 미만의 검출은 얼굴로 보지 않는다
_SHARP_SIZE = 192  # 선명도를 재는 크기(픽셀) — 얼굴 크기와 무관하게 같은 눈금으로 견준다
_SHARP_HALF = 150.0  # 선명도 항이 0.5 가 되는 라플라시안 분산
_FULL_SIZE = 400.0  # 얼굴 한 변이 이 픽셀 이상이면 크기 항은 더 오르지 않는다
_THUMB = 256  # 후보·기준 얼굴 미리보기의 한 변(픽셀)
_THUMB_MARGIN = 1.8  # 미리보기를 자르는 배수
_FRAME_VIEW = 1600  # 장면 보기 JPEG 의 긴 변 상한(픽셀)
_CAND_ID = re.compile(r"^(still|f\d{8})$")
_PICK_ID = re.compile(r"^(scene|still|f\d{8})$")
_PERSON_SHARP_SIZE = 384  # 뽑은 사람의 선명도를 재는 긴 변(픽셀) — 그림 크기와 무관하게 같은 눈금으로 견준다
_PERSON_MARGIN = 0.20  # 누른 사람을 자를 때 윤곽 둘레에 두는 여유(사각형 긴 변 대비)
_KEY = re.compile(r"^[\w.]+$")

_SCAN_LOCK = threading.Lock()  # 훑기·조합 만들기는 한 번에 하나만(GPU)
# 영상 경로 -> (수정 시각, 크기, 길이(초)) — 바뀌지 않은 영상을 다시 열지 않는다(list_sources)
_durations: dict[Path, tuple[int, int, float]] = {}


class PortraitError(ValueError):
    """입력이 틀렸거나 할 수 없는 일 — 메시지를 그대로 사용자에게 보여 준다."""


# --- 설정·폴더 ----------------------------------------------------


def portrait_config() -> dict[str, Any]:
    """`photo.portrait` 설정."""
    return load_config()["photo"]["portrait"]


def source_dir() -> Path:
    """소스 파일을 모아 두는 폴더(없으면 만든다)."""
    path = repo_path(portrait_config()["source_dir"])
    path.mkdir(parents=True, exist_ok=True)
    return path


def result_dir() -> Path:
    """고른 사진을 보관하는 폴더(없으면 만든다)."""
    path = repo_path(portrait_config()["result_dir"])
    path.mkdir(parents=True, exist_ok=True)
    return path


def enhanced_dir() -> Path:
    """화질 개선한 사진을 저장하는 폴더(없으면 만든다)."""
    path = repo_path(portrait_config()["enhanced_dir"])
    path.mkdir(parents=True, exist_ok=True)
    return path


def _work_dir() -> Path:
    path = repo_path(portrait_config()["work_dir"])
    path.mkdir(parents=True, exist_ok=True)
    return path


def _source_work(name: str) -> Path:
    """소스 하나의 작업 폴더 — 이름을 파일 시스템에 안전한 꼴로 바꾸고 지문을 붙인다."""
    slug = re.sub(r"[^\w.-]", "_", name)[:40]
    return _work_dir() / f"{slug}-{hashlib.sha1(name.encode()).hexdigest()[:8]}"


# --- 순수 계산 ----------------------------------------------------


def group_sources(names: list[str]) -> list[dict[str, Any]]:
    """파일 이름들을 소스로 묶는다 — 이름(확장자 제외)이 같은 사진과 영상은 라이브 포토 하나다.

    Args:
        names: 소스 폴더의 파일 이름들.

    Returns:
        [{name, kind: "live" | "video" | "photo", image: 파일 이름 | None, video: 파일 이름 | None}]
        이름순. name 은 라이브 포토면 확장자를 뺀 이름, 아니면 파일 이름 그대로다.
    """
    images: dict[str, list[str]] = {}
    videos: dict[str, list[str]] = {}
    for name in sorted(names):
        stem, ext = Path(name).stem, Path(name).suffix.lower()
        if ext in IMAGE_EXT:
            images.setdefault(stem, []).append(name)
        elif ext in VIDEO_EXT:
            videos.setdefault(stem, []).append(name)
    out: list[dict[str, Any]] = []
    for stem in sorted(set(images) | set(videos)):
        imgs, vids = images.get(stem, []), videos.get(stem, [])
        if imgs and vids:
            out.append({"name": stem, "kind": "live", "image": imgs[0], "video": vids[0]})
            imgs, vids = imgs[1:], vids[1:]
        out += [{"name": n, "kind": "photo", "image": n, "video": None} for n in imgs]
        out += [{"name": n, "kind": "video", "image": None, "video": n} for n in vids]
    return out


def frontal_score(kps: np.ndarray) -> float:
    """얼굴이 정면을 보는 정도 — 1(정면)~0(옆얼굴).

    코가 두 눈의 가운데에서 눈을 잇는 방향으로 얼마나 벗어났는지로 잰다(고개를 돌리면 코가 한쪽
    눈 쪽으로 간다). 눈 사이 거리의 절반만큼 벗어나면 0 이다.

    Args:
        kps: 다섯 점 [5, 2] — 두 눈·코·두 입꼬리.
    """
    eye_l, eye_r, nose = (np.asarray(p, np.float32) for p in kps[:3])
    dist = float(np.linalg.norm(eye_r - eye_l))
    if dist < 1:
        return 0.0
    off = abs(float(np.dot(nose - (eye_l + eye_r) / 2, (eye_r - eye_l) / dist))) / dist
    return max(0.0, 1 - 2 * off)


def quality_score(size: float, sharp: float, frontal: float) -> float:
    """얼굴 화질 점수 0~1 — 크고, 또렷하고, 정면을 볼수록 높다.

    Args:
        size: 얼굴 상자의 짧은 변(픽셀).
        sharp: 얼굴의 선명도(`face_sharpness`).
        frontal: 정면을 보는 정도(`frontal_score`).
    """
    size_term = math.sqrt(min(size, _FULL_SIZE) / _FULL_SIZE)
    sharp_term = sharp / (sharp + _SHARP_HALF)
    return size_term * sharp_term * (0.4 + 0.6 * frontal)


def crop_box(
    box: list[float], width: int, height: int, margin: float
) -> tuple[int, int, int, int]:
    """얼굴을 가운데에 둔 정사각형 자르기 범위.

    Args:
        box: 얼굴 상자 [x1, y1, x2, y2] 픽셀.
        width, height: 사진 크기.
        margin: 한 변 = 얼굴 상자의 긴 변 × 이 배수.

    Returns:
        (x1, y1, x2, y2) — 사진 밖으로 나가면 안쪽으로 밀고, 사진보다 크면 사진의 짧은 변으로 줄인다.
    """
    side = min(round(max(box[2] - box[0], box[3] - box[1]) * margin), width, height)
    side = max(side, 1)
    x1 = round((box[0] + box[2]) / 2 - side / 2)
    y1 = round((box[1] + box[3]) / 2 - side / 2)
    x1 = min(max(x1, 0), width - side)
    y1 = min(max(y1, 0), height - side)
    return x1, y1, x1 + side, y1 + side


def variant_key(scope: str, margin: float, bright: int, enhance: int, face: str) -> str:
    """조합 하나의 이름 — 파일 이름으로 쓴다(예: crop22_b1_s2_gpen)."""
    area = f"crop{round(margin * 10)}" if scope == "crop" else "whole"
    return f"{area}_b{bright}_s{enhance}_{face or 'none'}"


def match_similarity(embedding: np.ndarray, refs: np.ndarray) -> float:
    """얼굴 임베딩이 기준 얼굴들 중 가장 닮은 것과 얼마나 같은지(코사인 유사도).

    Args:
        embedding: 길이 1 로 맞춘 얼굴 임베딩 [512].
        refs: 길이 1 로 맞춘 기준 임베딩들 [N, 512].
    """
    return float((refs @ embedding).max())


# --- 그림 읽고 쓰기 -----------------------------------------------
# cv2.imread·imwrite 는 Windows 에서 한글 경로를 다루지 못해, 바이트로 읽고 써서 Path 로 옮긴다.


def _encode(rgb: np.ndarray, ext: str) -> bytes:
    import cv2

    params = [cv2.IMWRITE_JPEG_QUALITY, 92] if ext == ".jpg" else [cv2.IMWRITE_PNG_COMPRESSION, 3]
    ok, buf = cv2.imencode(ext, rgb[..., ::-1], params)
    if not ok:
        raise PortraitError("그림을 저장하지 못했습니다")
    return buf.tobytes()


def _read_rgb(path: Path) -> np.ndarray:
    import cv2

    bgr = cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
    if bgr is None:
        raise PortraitError(f"그림을 읽지 못했습니다: {path.name}")
    return np.ascontiguousarray(bgr[..., ::-1])


def _thumb(rgb: np.ndarray, box: list[float]) -> bytes:
    """얼굴 둘레를 잘라 작게 줄인 미리보기 JPEG."""
    import cv2

    h, w = rgb.shape[:2]
    x1, y1, x2, y2 = crop_box(box, w, h, _THUMB_MARGIN)
    face = rgb[y1:y2, x1:x2]
    if face.shape[0] > _THUMB:
        face = cv2.resize(face, (_THUMB, _THUMB), interpolation=cv2.INTER_AREA)
    return _encode(face, ".jpg")


# --- 소스 ---------------------------------------------------------


def _video_info(path: Path) -> tuple[float, int]:
    """영상의 (초당 프레임 수, 전체 프레임 수). 열지 못하면 PortraitError."""
    import cv2

    cap = cv2.VideoCapture(str(path))
    try:
        if not cap.isOpened():
            raise PortraitError(f"영상을 열지 못했습니다: {path.name}")
        return float(cap.get(cv2.CAP_PROP_FPS) or 30.0), int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    finally:
        cap.release()


def _all_sources() -> list[dict[str, Any]]:
    """소스 폴더의 파일을 소스로 묶은 목록(`group_sources`)."""
    return group_sources([p.name for p in source_dir().iterdir() if p.is_file()])


def list_sources() -> list[dict[str, Any]]:
    """소스 폴더의 소스 목록 — `group_sources` 결과에 영상 길이와 훑은 결과를 붙인다.

    Returns:
        [{name, kind, image, video, duration: 영상 길이(초) | None, candidates: 후보 수 | None(안 훑음)}]
    """
    folder = source_dir()
    out = _all_sources()
    for gone in set(_durations).difference(folder / src["video"] for src in out if src["video"]):
        _durations.pop(gone, None)
    for src in out:
        src["duration"] = None
        if src["video"]:
            try:
                path = folder / src["video"]
                stat = path.stat()
                hit = _durations.get(path)
                if not hit or hit[:2] != (stat.st_mtime_ns, stat.st_size):
                    fps, total = _video_info(path)
                    hit = (stat.st_mtime_ns, stat.st_size, round(total / fps, 1))
                    _durations[path] = hit
                src["duration"] = hit[2]
            except (PortraitError, OSError):
                pass
        scan_file = _source_work(src["name"]) / "scan.json"
        src["candidates"] = (
            len(json.loads(scan_file.read_text(encoding="utf-8"))["candidates"])
            if scan_file.is_file()
            else None
        )
    return out


def _source(name: str) -> dict[str, Any]:
    """이름으로 소스를 찾는다 — 소스 폴더에 실제로 있는 것만(경로를 받지 않는다)."""
    for src in _all_sources():
        if src["name"] == name:
            return src
    raise PortraitError(f"소스를 찾을 수 없습니다: {name}")


def add_source(filename: str, data: bytes) -> str:
    """사진 하나를 소스 폴더에 받은 그대로 저장한다.

    같은 이름의 같은 파일이 이미 있으면 새로 저장하지 않는다. 확장자를 뺀 이름이 같은 다른 파일이 있으면
    그것과 라이브 포토로 묶이지 않게 뒤에 번호를 붙인다.

    Args:
        filename: 올린 파일의 이름(경로가 섞여 있으면 마지막 이름만 쓴다).
        data: 파일 내용.

    Returns:
        그 사진의 소스 이름(`group_sources` 의 name — 이미 있던 라이브 포토의 사진이면 확장자를 뺀 이름).

    Raises:
        PortraitError: 받지 않는 종류, 너무 큰 파일, 읽지 못하는 사진.
    """
    from packages.photo.cutout import MAX_BYTES, CutoutError, _load_image

    base = re.split(r"[\\/]", filename)[-1]
    ext = Path(base).suffix.lower()
    if ext not in IMAGE_EXT:
        raise PortraitError(f"사진은 {'·'.join(e[1:] for e in IMAGE_EXT)} 만 올릴 수 있습니다: {base}")
    if len(data) > MAX_BYTES:
        raise PortraitError(f"파일이 너무 큽니다(최대 {MAX_BYTES // (1024 * 1024)}MB): {base}")
    try:
        _load_image(data)
    except CutoutError as e:
        raise PortraitError(f"{base}: {e}") from e

    stem = re.sub(r'[<>:"|?*\x00-\x1f]', "_", Path(base).stem)
    same = source_dir() / f"{stem}{ext}"
    if same.is_file() and same.read_bytes() == data:
        file = same.name.lower()
        return next(s["name"] for s in _all_sources() if (s["image"] or "").lower() == file)
    taken = {p.stem.lower() for p in source_dir().iterdir()}
    name, number = stem, 2
    while name.lower() in taken:
        name, number = f"{stem}-{number}", number + 1
    (source_dir() / f"{name}{ext}").write_bytes(data)
    return f"{name}{ext}"


def delete_source(name: str) -> None:
    """소스 하나를 소스 폴더에서 지운다(되돌릴 수 없다).

    라이브 포토면 사진과 영상을 함께 지우고, 그 소스를 훑은 후보와 만든 조합도 지운다.
    보관한 사진과 기준 얼굴은 남는다.

    Raises:
        PortraitError: 소스가 없거나, 훑기·조합 만들기가 도는 중일 때.
    """
    src = _source(name)
    if not _SCAN_LOCK.acquire(blocking=False):
        raise PortraitError("훑기나 조합 만들기가 도는 동안에는 지울 수 없습니다")
    try:
        for file in (src["image"], src["video"]):
            if file:
                (source_dir() / file).unlink()
        shutil.rmtree(_source_work(name), ignore_errors=True)
    finally:
        _SCAN_LOCK.release()


def read_frame(name: str, t: float | None) -> np.ndarray:
    """소스의 한 장면 — t 가 None 이면 사진, 숫자면 영상의 그 시각(초)의 프레임.

    Returns:
        (H, W, 3) uint8 RGB.

    Raises:
        PortraitError: 그 소스에 사진(또는 영상)이 없거나 읽지 못할 때.
    """
    import cv2

    src = _source(name)
    if t is None:
        if not src["image"]:
            raise PortraitError("이 소스에는 사진이 없습니다")
        from packages.photo.cutout import CutoutError, _load_image

        try:  # EXIF 방향(아이폰 세로 사진)을 반영해 읽는다
            return _load_image((source_dir() / src["image"]).read_bytes())[0]
        except CutoutError as e:
            raise PortraitError(str(e)) from e
    if not src["video"]:
        raise PortraitError("이 소스에는 영상이 없습니다")
    cap = cv2.VideoCapture(str(source_dir() / src["video"]))
    try:
        cap.set(cv2.CAP_PROP_POS_MSEC, max(t, 0.0) * 1000)
        ok, bgr = cap.read()
    finally:
        cap.release()
    if not ok:
        raise PortraitError("그 시각의 장면을 읽지 못했습니다")
    return np.ascontiguousarray(bgr[..., ::-1])


def frame_jpeg(name: str, t: float | None) -> bytes:
    """소스의 한 장면을 화면에 보여 줄 JPEG 로(긴 변을 `_FRAME_VIEW` 까지 줄인다)."""
    import cv2

    rgb = read_frame(name, t)
    h, w = rgb.shape[:2]
    s = _FRAME_VIEW / max(h, w)
    if s < 1:
        rgb = cv2.resize(rgb, (round(w * s), round(h * s)), interpolation=cv2.INTER_AREA)
    return _encode(rgb, ".jpg")


# --- 얼굴 ---------------------------------------------------------


def detect_faces(rgb: np.ndarray, min_face: float = 0.0) -> list[dict[str, Any]]:
    """사진의 얼굴을 찾아 큰 것부터 돌려준다. 임베딩은 충분히 큰 얼굴에만 구한다.

    무엇을: InsightFace 의 검출기로 얼굴 상자와 다섯 점을 얻고, 인식 모델(ArcFace)로 얼굴마다
    임베딩을 구한다. 왜 나눠 부르나: 한꺼번에 부르는 `FaceAnalysis.get` 은 나이·성별·세부 윤곽
    모델까지 돌려, 수천 프레임을 훑기에는 느리다.

    Args:
        rgb: (H, W, 3) uint8 RGB.
        min_face: 얼굴 상자의 짧은 변이 이 픽셀 미만이면 건너뛴다.

    Returns:
        [{box: [x1, y1, x2, y2] 픽셀, kps: [5, 2], score: 검출 점수, embedding: [512] 길이 1}]
    """
    from insightface.app.common import Face

    from packages.indexer.faces import _load_face_app

    app = _load_face_app()
    bgr = np.ascontiguousarray(rgb[..., ::-1])
    boxes, kpss = app.det_model.detect(bgr, max_num=0, metric="default")
    if kpss is None or len(kpss) == 0:
        return []
    out: list[dict[str, Any]] = []
    for i in np.argsort(-(boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])):
        box, score = boxes[i, :4], float(boxes[i, 4])
        if score < _MIN_SCORE or min(box[2] - box[0], box[3] - box[1]) < min_face:
            continue
        face = Face(bbox=box, kps=kpss[i], det_score=score)
        app.models["recognition"].get(bgr, face)
        out.append(
            {
                "box": [float(v) for v in box],
                "kps": kpss[i].astype(np.float32),
                "score": score,
                "embedding": np.asarray(face.normed_embedding, np.float32),
            }
        )
    return out


def face_sharpness(rgb: np.ndarray, box: list[float]) -> float:
    """얼굴의 선명도 — 얼굴 상자를 정해진 크기로 맞춘 뒤 라플라시안 분산(윤곽이 또렷할수록 크다)."""
    import cv2

    h, w = rgb.shape[:2]
    x1, y1 = max(int(box[0]), 0), max(int(box[1]), 0)
    x2, y2 = min(int(box[2]), w), min(int(box[3]), h)
    if x2 - x1 < 2 or y2 - y1 < 2:
        return 0.0
    gray = cv2.cvtColor(rgb[y1:y2, x1:x2], cv2.COLOR_RGB2GRAY)
    shrink = max(gray.shape) > _SHARP_SIZE
    gray = cv2.resize(
        gray,
        (_SHARP_SIZE, _SHARP_SIZE),
        interpolation=cv2.INTER_AREA if shrink else cv2.INTER_LINEAR,
    )
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def person_sharpness(rgb: np.ndarray, box: tuple[float, float, float, float]) -> float:
    """사람 상자 안의 선명도 — 긴 변을 정해진 크기로 맞춘 뒤 라플라시안 분산(초점이 맞고 흔들리지 않을수록 크다).

    무엇을/왜: 뽑은 그림 중 초점이 나갔거나 흔들린 것을 가려내는 눈금. 얼굴이 작아 `face_sharpness` 로는
    갈리지 않으므로 사람 전체를 본다(둘레의 배경 여유는 재지 않는다 — 배경은 흐린 것이 보통이다).

    Args:
        rgb: (H, W, 3) uint8 RGB.
        box: 사람 상자 (x1, y1, x2, y2) 픽셀.

    Returns:
        라플라시안 분산. 상자가 너무 작으면 0.
    """
    import cv2

    h, w = rgb.shape[:2]
    x1, y1 = max(int(box[0]), 0), max(int(box[1]), 0)
    x2, y2 = min(int(box[2]), w), min(int(box[3]), h)
    if x2 - x1 < 2 or y2 - y1 < 2:
        return 0.0
    gray = cv2.cvtColor(rgb[y1:y2, x1:x2], cv2.COLOR_RGB2GRAY)
    scale = _PERSON_SHARP_SIZE / max(gray.shape)
    size = (max(round(gray.shape[1] * scale), 2), max(round(gray.shape[0] * scale), 2))
    gray = cv2.resize(gray, size, interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def _refs_file() -> Path:
    return _work_dir() / "refs.json"


def _load_refs() -> list[dict[str, Any]]:
    path = _refs_file()
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []


def list_references() -> list[dict[str, Any]]:
    """기준 얼굴 목록 [{id, source, t}] — 임베딩은 빼고 돌려준다."""
    return [{k: r[k] for k in ("id", "source", "t")} for r in _load_refs()]


def _ref_matrix() -> np.ndarray:
    """기준 임베딩들 [N, 512]. 하나도 없으면 PortraitError."""
    refs = _load_refs()
    if not refs:
        raise PortraitError("기준 얼굴이 없습니다. 먼저 장면에서 얼굴을 골라 주세요.")
    return np.array([r["embedding"] for r in refs], np.float32)


def faces_at(name: str, t: float | None) -> list[dict[str, Any]]:
    """소스의 한 장면에 있는 얼굴들 — 화면이 상자를 그려 기준 얼굴을 고르게 한다.

    Returns:
        [{box: [x, y, w, h] 0~1 정규화, score, sim: 기준과의 유사도 | None(기준 없음)}] 큰 얼굴부터.
    """
    rgb = read_frame(name, t)
    h, w = rgb.shape[:2]
    refs = _load_refs()
    matrix = np.array([r["embedding"] for r in refs], np.float32) if refs else None
    out = []
    for f in detect_faces(rgb):
        x1, y1, x2, y2 = f["box"]
        out.append(
            {
                "box": [x1 / w, y1 / h, (x2 - x1) / w, (y2 - y1) / h],
                "score": round(f["score"], 3),
                "sim": None
                if matrix is None
                else round(match_similarity(f["embedding"], matrix), 3),
            }
        )
    return out


def add_reference(name: str, t: float | None, index: int) -> list[dict[str, Any]]:
    """소스의 한 장면에서 index 번째(큰 얼굴부터, `faces_at` 과 같은 순서) 얼굴을 기준에 더한다.

    Returns:
        기준 얼굴 목록(`list_references`).
    """
    rgb = read_frame(name, t)
    faces = detect_faces(rgb)
    if not 0 <= index < len(faces):
        raise PortraitError("그 얼굴을 찾을 수 없습니다. 얼굴을 다시 찾아 주세요.")
    face = faces[index]
    refs = _load_refs()
    ref_id = f"{int(time.time() * 1000):x}"
    (_work_dir() / f"ref_{ref_id}.jpg").write_bytes(_thumb(rgb, face["box"]))
    refs.append({"id": ref_id, "source": name, "t": t, "embedding": face["embedding"].tolist()})
    write_json_atomic(_refs_file(), refs)
    return list_references()


def delete_reference(ref_id: str) -> list[dict[str, Any]]:
    """기준 얼굴 하나를 뺀다. Returns: 남은 기준 얼굴 목록."""
    refs = [r for r in _load_refs() if r["id"] != ref_id]
    write_json_atomic(_refs_file(), refs)
    thumb = reference_file(ref_id)
    if thumb.is_file():
        thumb.unlink()
    return list_references()


def reference_file(ref_id: str) -> Path:
    """기준 얼굴 미리보기 JPEG 의 경로."""
    if not _KEY.match(ref_id):
        raise PortraitError("잘못된 기준 얼굴 이름입니다")
    return _work_dir() / f"ref_{ref_id}.jpg"


# --- 훑기 ---------------------------------------------------------


def _match(rgb: np.ndarray, refs: np.ndarray, cfg: dict[str, Any]) -> dict[str, Any] | None:
    """한 장면에서 기준 인물의 얼굴을 찾아 점수를 매긴다. 없으면 None.

    Returns:
        {box, sim, size, sharp, frontal, score} — 기준과 가장 닮은 얼굴 하나.
    """
    best: dict[str, Any] | None = None
    for f in detect_faces(rgb, float(cfg["min_face"])):
        sim = match_similarity(f["embedding"], refs)
        if sim >= float(cfg["match_threshold"]) and (best is None or sim > best["sim"]):
            best = {**f, "sim": sim}
    if best is None:
        return None
    box = best["box"]
    size = min(box[2] - box[0], box[3] - box[1])
    sharp = face_sharpness(rgb, box)
    frontal = frontal_score(best["kps"])
    return {
        "box": [round(v, 1) for v in box],
        "sim": round(best["sim"], 3),
        "size": round(size),
        "sharp": round(sharp, 1),
        "frontal": round(frontal, 3),
        "score": round(quality_score(size, sharp, frontal), 4),
    }


def _each_best_frame(
    path: Path,
    refs: np.ndarray,
    cfg: dict[str, Any],
    use: Callable[[int, float, np.ndarray, dict[str, Any]], None],
    on_progress: Callable[[float, int], None] | None = None,
    stopped: Callable[[], bool] | None = None,
) -> None:
    """영상에서 기준 인물의 얼굴이 잘 나온 프레임을 골라 하나씩 use 에 넘긴다.

    영상을 두 번 푼다 — 처음에는 프레임을 저장하지 않고 번호와 점수만 모으고, 점수가 높고 서로
    떨어진 프레임을 고른 뒤, 같은 방법으로 한 번 더 풀어 고른 프레임만 넘긴다.

    Args:
        path: 영상 파일.
        refs: 기준 임베딩들 [N, 512].
        cfg: `photo.portrait` 설정.
        use: (프레임 번호, 시각(초), RGB 프레임, `_match` 결과)를 받는 함수 — 프레임 순서대로 부른다.
        on_progress: (진행 0~1, 지금까지 찾은 수) 콜백.
        stopped: True 를 돌려주면 그만둔다.

    Raises:
        PortraitError: 영상을 열지 못함, 그만둠.
    """
    import cv2

    from packages.showcase.photos import select_best

    fps, total = _video_info(path)
    short = total / fps <= float(cfg["scan_all_under_sec"])
    # 짧은 영상(라이브 포토)은 모든 프레임을, 긴 영상은 초당 scan_fps 장만 본다
    step = 1 if short else max(1, round(fps / float(cfg["scan_fps"])))
    gap_sec = float(cfg["live_min_gap_sec"] if short else cfg["min_gap_sec"])

    # 1) 점수 — 프레임을 저장하지 않고 번호와 점수만 모은다
    scored: dict[int, dict[str, Any]] = {}
    cap = cv2.VideoCapture(str(path))
    try:
        i = 0
        while cap.grab():
            if i % step == 0:
                if stopped and stopped():
                    raise PortraitError("훑기를 그만뒀습니다")
                ok, bgr = cap.retrieve()
                if ok:
                    found = _match(np.ascontiguousarray(bgr[..., ::-1]), refs, cfg)
                    if found:
                        scored[i] = found
                if on_progress and total:
                    on_progress(min(i / total, 1.0) * 0.85, len(scored))
            i += 1
    finally:
        cap.release()

    # 2) 선별 — 점수가 높고 서로 gap 이상 떨어진 프레임
    chosen = select_best(
        [(idx, f["score"], 0.0, True) for idx, f in scored.items()],
        int(cfg["candidates"]),
        round(gap_sec * fps),
    )
    wanted = {s[0] for s in chosen}

    # 3) 추출 — 같은 방법으로 한 번 더 풀어(프레임 번호가 어긋나지 않게) 고른 프레임만 쓴다
    if wanted:
        cap = cv2.VideoCapture(str(path))
        try:
            i, last = 0, max(wanted)
            while i <= last and cap.grab():
                if i in wanted:
                    ok, bgr = cap.retrieve()
                    if ok:
                        rgb = np.ascontiguousarray(bgr[..., ::-1])
                        use(i, round(i / fps, 2), rgb, scored[i])
                if i % 200 == 0:
                    if stopped and stopped():
                        raise PortraitError("훑기를 그만뒀습니다")
                    if on_progress:
                        on_progress(0.85 + 0.15 * i / (last + 1), len(scored))
                i += 1
        finally:
            cap.release()


def scan(
    name: str,
    on_progress: Callable[[float, int], None] | None = None,
    stopped: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    """소스 하나를 훑어 기준 인물의 얼굴이 잘 나온 후보 프레임을 고르고 파일로 남긴다.

    이전에 훑은 결과와 만들어 둔 조합은 지우고 새로 만든다. 후보마다 작업 폴더에
    `{id}.png`(프레임 전체)와 `{id}.jpg`(얼굴 미리보기)를 쓴다.

    Args:
        name: 소스 이름(`list_sources` 의 name).
        on_progress: (진행 0~1, 지금까지 찾은 수) 콜백.
        stopped: True 를 돌려주면 그만둔다(연결이 끊겼을 때).

    Returns:
        {scanned: 훑은 시각(초), candidates: [{id, t: 초 | None(사진), frame, box, sim, size, sharp,
        frontal, score, width, height}]} — 점수가 높은 것부터. id 는 사진이면 "still", 프레임이면
        "f" + 프레임 번호 8자리.

    Raises:
        PortraitError: 기준 얼굴이 없음, 소스 없음, 영상을 열지 못함, 그만둠.
    """
    cfg = portrait_config()
    refs = _ref_matrix()
    src = _source(name)
    work = _source_work(name)
    with _SCAN_LOCK:
        shutil.rmtree(work, ignore_errors=True)
        work.mkdir(parents=True)
        candidates: list[dict[str, Any]] = []

        def save(cand_id: str, rgb: np.ndarray, found: dict[str, Any], **extra: Any) -> None:
            (work / f"{cand_id}.png").write_bytes(_encode(rgb, ".png"))
            (work / f"{cand_id}.jpg").write_bytes(_thumb(rgb, found["box"]))
            h, w = rgb.shape[:2]
            candidates.append({"id": cand_id, **extra, **found, "width": w, "height": h})

        # 사진 — 기준 인물이 있으면 늘 후보
        if src["image"]:
            rgb = read_frame(name, None)
            found = _match(rgb, refs, cfg)
            if found:
                save("still", rgb, found, t=None, frame=None)

        if src["video"]:
            _each_best_frame(
                source_dir() / src["video"],
                refs,
                cfg,
                lambda i, sec, rgb, found: save(f"f{i:08d}", rgb, found, t=sec, frame=i),
                on_progress,
                stopped,
            )

        candidates.sort(key=lambda c: c["score"], reverse=True)
        result = {"scanned": int(time.time()), "candidates": candidates}
        write_json_atomic(work / "scan.json", result)
    return result


def load_candidates(name: str) -> dict[str, Any]:
    """소스를 훑은 결과(`scan` 의 반환과 같다). 아직 안 훑었으면 scanned 는 None, 후보는 빈 목록."""
    path = _source_work(_source(name)["name"]) / "scan.json"
    if not path.is_file():
        return {"scanned": None, "candidates": []}
    return json.loads(path.read_text(encoding="utf-8"))


def _candidate(name: str, cand_id: str) -> dict[str, Any]:
    if not _CAND_ID.match(cand_id):
        raise PortraitError("잘못된 후보 이름입니다")
    for cand in load_candidates(name)["candidates"]:
        if cand["id"] == cand_id:
            return cand
    raise PortraitError("후보를 찾을 수 없습니다. 소스를 다시 훑어 주세요.")


def candidate_file(name: str, cand_id: str, kind: str) -> Path:
    """후보의 그림 파일 — kind 가 "face" 면 얼굴 미리보기 JPEG, 아니면 프레임 전체 PNG."""
    _candidate(name, cand_id)
    return _source_work(name) / f"{cand_id}.{'jpg' if kind == 'face' else 'png'}"


# --- 누른 사람 뽑기 -----------------------------------------------


def person_box(mask: np.ndarray, margin: float = _PERSON_MARGIN) -> tuple[int, int, int, int] | None:
    """윤곽 마스크를 감싸는 사각형 — 둘레에 여유를 두고 사진 안으로 자른다.

    Args:
        mask: (H, W) bool — 고른 대상의 자리.
        margin: 둘레 여유(사각형 긴 변 대비 비율).

    Returns:
        (x1, y1, x2, y2) 픽셀. 마스크가 비었으면 None.
    """
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return None
    h, w = mask.shape
    box = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    return pad_box(box, w, h, margin)


def pad_box(
    box: tuple[float, float, float, float], width: int, height: int, margin: float = _PERSON_MARGIN
) -> tuple[int, int, int, int]:
    """상자 둘레에 여유(상자 긴 변 대비 비율)를 두고 사진 안으로 자른 (x1, y1, x2, y2) 픽셀."""
    x1, y1, x2, y2 = (round(v) for v in box)
    pad = round(max(x2 - x1, y2 - y1) * margin)
    return max(x1 - pad, 0), max(y1 - pad, 0), min(x2 + pad, width), min(y2 + pad, height)


def person_of_face(boxes: np.ndarray, face: list[float]) -> tuple[float, float, float, float] | None:
    """얼굴의 주인인 사람 상자를 고른다.

    얼굴 한가운데를 품은 사람 상자 중 위쪽 변이 얼굴 위쪽과 가장 가까운 것 — 머리는 그 사람 상자의
    맨 위에 있으므로, 뒤에 선 큰 사람의 상자에 얼굴이 겹쳐 들어가도 제 주인을 고른다.

    Args:
        boxes: 사람 상자들 [N, 4] (x1, y1, x2, y2) 픽셀.
        face: 얼굴 상자 [x1, y1, x2, y2] 픽셀.

    Returns:
        (x1, y1, x2, y2). 얼굴을 품은 상자가 없으면 None.
    """
    cx, cy = (face[0] + face[2]) / 2, (face[1] + face[3]) / 2
    owners = [b for b in boxes if b[0] <= cx <= b[2] and b[1] <= cy <= b[3]]
    if not owners:
        return None
    x1, y1, x2, y2 = min(owners, key=lambda b: abs(b[1] - face[1]))
    return float(x1), float(y1), float(x2), float(y2)


def extract_person(
    name: str,
    t: float | None,
    x: float,
    y: float,
    on_progress: Callable[[float, int], None] | None = None,
    stopped: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    """소스의 한 장면에서 누른 사람을 인물 전체가 들어오게 자르고, 같은 소스의 다른 장면에서도 그 사람을 찾아 자른다.

    무엇을/어떻게:
      1) 누른 자리의 대상 윤곽(SAM2 + YOLO — 사진 편집의 오려 내기와 같은 방법)을 감싸는 사각형으로
         장면을 자른다. 배경은 그대로 둔다(오려 내지 않는다).
      2) 얼굴 상자가 그 윤곽에 덮인 얼굴의 임베딩을 이 사람의 기준으로 삼는다. 얼굴이 안 보이면 다른 장면은
         찾지 않는다.
      3) 소스에 영상이 있으면 프레임마다 기준과 닮은 얼굴을 찾아 화질 점수를 매기고(`_each_best_frame`),
         고른 프레임마다 그 얼굴의 주인인 사람 상자(YOLO)로 자른다 — 사람 상자를 못 찾은 프레임은
         건너뛴다. 영상의 장면을 눌렀으면 라이브 포토의 사진에서도 같은 사람을 찾아 자른다.
      4) 영상에서 뽑은 그림끼리 사람의 선명도(`person_sharpness`)를 견줘, 가장 선명한 것의 `blur_ratio`
         에 못 미치면 흐린 것(초점이 나갔거나 흔들림)으로 표시한다. 사진에서 뽑은 그림은 견줄 것이 없어
         표시하지 않는다.
    이전에 이 소스에서 뽑아 둔 것은 지우고, 작업 폴더의 `picks/{id}.png` 와 `picks/picks.json` 으로 남긴다.

    Args:
        name: 소스 이름(`list_sources` 의 name).
        t: 누른 장면 — None 이면 사진, 숫자면 영상의 그 시각(초).
        x, y: 누른 자리 — 0~1 정규화 좌표, 왼쪽 위가 원점.
        on_progress: (진행 0~1, 지금까지 찾은 프레임 수) 콜백 — 영상을 볼 때만 불린다.
        stopped: True 를 돌려주면 그만둔다.

    Returns:
        {picked: 뽑은 시각(초), t, point: [x, y], note: 알릴 말(없으면 ""), items: [{id, t, frame, width,
        height, sim, score, sharp, blurry}]} — id 는 누른 장면이 "scene", 라이브 포토의 사진이 "still",
        영상 프레임이 "f" + 프레임 번호 8자리. 누른 장면이 맨 앞이고 나머지는 점수가 높은 것부터.
        sharp 는 사람의 선명도, blurry 는 흐린 것으로 본 그림.

    Raises:
        PortraitError: 좌표가 틀림, 소스 없음, 누른 자리에서 대상을 못 찾음, 영상을 열지 못함, 그만둠.
    """
    from packages.photo.cutout import _select_clicked, person_boxes

    if not (0 <= x <= 1 and 0 <= y <= 1):
        raise PortraitError("좌표는 0~1 이어야 합니다")
    cfg = portrait_config()
    src = _source(name)
    out_dir = _source_work(name) / "picks"
    with _SCAN_LOCK:
        shutil.rmtree(out_dir, ignore_errors=True)
        out_dir.mkdir(parents=True)
        items: list[dict[str, Any]] = []

        def crop(
            pick_id: str, rgb: np.ndarray, person: tuple[float, float, float, float], **extra: Any
        ) -> None:
            # 사람 상자에 여유를 두어 자르고, 선명도는 여유를 뺀 사람 상자에서 잰다
            x1, y1, x2, y2 = pad_box(person, rgb.shape[1], rgb.shape[0])
            (out_dir / f"{pick_id}.png").write_bytes(_encode(rgb[y1:y2, x1:x2], ".png"))
            sharp = round(person_sharpness(rgb, person), 1)
            items.append(
                {"id": pick_id, **extra, "width": x2 - x1, "height": y2 - y1, "sharp": sharp}
            )

        # 1) 누른 장면
        scene = read_frame(name, t)
        mask = _select_clicked(scene, [(x, y)])
        clicked = person_box(mask, 0.0)
        if clicked is None:
            raise PortraitError("누른 자리에서 대상을 찾지 못했습니다")
        crop("scene", scene, clicked, t=t, frame=None, sim=None, score=None)

        # 2) 이 사람의 얼굴 — 얼굴 상자가 윤곽에 가장 많이 덮인 얼굴(절반 넘게 덮여야 한다).
        #    코가 윤곽 안인지로 보면 옆얼굴에서 코가 윤곽 끝에 걸려 놓친다
        face, covered = None, 0.5
        for f in detect_faces(scene):
            fx1, fy1, fx2, fy2 = (max(int(v), 0) for v in f["box"])
            part = mask[fy1:fy2, fx1:fx2]
            if part.size and part.mean() > covered:
                face, covered = f, float(part.mean())

        # 3) 같은 소스의 다른 장면
        note = ""
        elsewhere = bool(src["video"]) or (bool(src["image"]) and t is not None)
        if face is None:
            if elsewhere:
                note = "누른 사람의 얼굴을 찾지 못해 다른 장면에서는 찾지 않았습니다"
        elif elsewhere:
            refs = face["embedding"][None, :]
            # 인물 전체를 뽑으므로 얼굴이 작아도 본다(영상은 사진보다 해상도가 낮다)
            cfg = {**cfg, "min_face": cfg["person_min_face"]}

            def crop_face(pick_id: str, rgb: np.ndarray, found: dict[str, Any], **extra: Any) -> None:
                # 닮은 얼굴의 주인인 사람 상자로 자른다
                if stopped and stopped():
                    raise PortraitError("뽑기를 그만뒀습니다")
                owner = person_of_face(person_boxes(rgb), found["box"])
                if owner:
                    crop(pick_id, rgb, owner, **extra, sim=found["sim"], score=found["score"])

            if src["image"] and t is not None:
                still = read_frame(name, None)
                found = _match(still, refs, cfg)
                if found:
                    crop_face("still", still, found, t=None, frame=None)
            if src["video"]:
                _each_best_frame(
                    source_dir() / src["video"],
                    refs,
                    cfg,
                    lambda i, sec, rgb, found: crop_face(f"f{i:08d}", rgb, found, t=sec, frame=i),
                    on_progress,
                    stopped,
                )
            items[1:] = sorted(items[1:], key=lambda c: c["score"], reverse=True)

        # 4) 흐린 그림 — 같은 영상에서 뽑은 것(t 가 있는 것)끼리 견준다
        best = max((c["sharp"] for c in items if c["t"] is not None), default=0.0)
        for c in items:
            c["blurry"] = c["t"] is not None and c["sharp"] < best * cfg["blur_ratio"]

        result = {"picked": int(time.time()), "t": t, "point": [x, y], "note": note, "items": items}
        write_json_atomic(out_dir / "picks.json", result)
    return result


def load_picks(name: str, src: dict[str, Any] | None = None) -> dict[str, Any]:
    """소스에서 뽑아 둔 것(`extract_person` 의 반환과 같다). 아직 없으면 picked 는 None, items 는 빈 목록.

    src 는 이미 찾아 둔 소스 — 주면 소스 폴더를 다시 훑지 않는다.
    """
    path = _source_work((src or _source(name))["name"]) / "picks" / "picks.json"
    if not path.is_file():
        return {"picked": None, "t": None, "point": None, "note": "", "items": []}
    return json.loads(path.read_text(encoding="utf-8"))


def pick_file(name: str, pick_id: str, src: dict[str, Any] | None = None) -> Path:
    """뽑아 둔 그림 하나의 PNG 경로. 없으면 PortraitError. src 는 `load_picks` 와 같다."""
    if not _PICK_ID.match(pick_id):
        raise PortraitError("잘못된 이름입니다")
    path = _source_work((src or _source(name))["name"]) / "picks" / f"{pick_id}.png"
    if not path.is_file():
        raise PortraitError("그 그림을 찾을 수 없습니다. 사람을 다시 눌러 주세요.")
    return path


def keep_picks(name: str, ids: list[str], src: dict[str, Any] | None = None) -> list[str]:
    """뽑아 둔 그림 중 고른 것을 결과 폴더에 복사한다 — 파일 이름은 소스이름-id-누른자리.png.

    누른 자리(가로·세로 각 0~99)를 이름에 넣어, 같은 소스에서 다른 사람을 뽑아 보관해도 겹치지 않는다.
    src 는 `load_picks` 와 같다.

    Returns:
        보관한 파일 이름들(같은 이름이 있으면 덮어쓴다).
    """
    src = src or _source(name)
    stem = re.sub(r"[^\w.-]", "_", Path(name).stem if src["kind"] != "live" else name)
    px, py = (min(int(v * 100), 99) for v in load_picks(name, src)["point"] or (0, 0))
    saved = []
    for pick_id in ids:
        target = result_dir() / f"{stem}-{pick_id}-{px:02d}{py:02d}.png"
        shutil.copyfile(pick_file(name, pick_id, src), target)
        # 같은 이름으로 덮어썼으면 예전 그림으로 만들어 둔 화질 개선 조합은 버린다
        shutil.rmtree(_work_dir() / "_enhance" / target.stem, ignore_errors=True)
        saved.append(target.name)
    return saved


def keep_all_picks(chosen: dict[str, list[str]]) -> list[str]:
    """모든 소스의 뽑아 둔 그림을 한 번에 결과 폴더에 보관한다.

    Args:
        chosen: {소스 이름: 보관할 그림 id 들} — 빈 목록이면 그 소스는 건너뛴다. 여기 없는 소스는
            흐리지 않은 그림을 모두 보관하고, 소스 폴더에 없는 이름은 무시한다.

    Returns:
        보관한 파일 이름들(같은 이름이 있으면 덮어쓴다).

    Raises:
        PortraitError: chosen 에 적힌 id 의 그림이 없을 때(그 앞까지 보관한 것은 남는다).
    """
    saved: list[str] = []
    for src in _all_sources():
        name = src["name"]
        items = load_picks(name, src)["items"]
        if items:
            ids = chosen.get(name, [c["id"] for c in items if not c.get("blurry")])
            saved += keep_picks(name, ids, src)
    return saved


# --- 조합 ---------------------------------------------------------


def allowed_enhances(width: int, height: int) -> list[int]:
    """이 크기의 그림에 쓸 수 있는 선명하게 값들 — 키우는 모델의 입력·출력 한도 안의 것(0 = 끔은 늘 된다).

    화면이 못 쓰는 배율을 요청에서 빼고, 조합을 만들 때도 같은 기준으로 거른다.
    """
    from packages.photo import cutout as C

    area = width * height
    if area > C.MAX_UPSCALE_IN:
        return [0]
    return [e for e in ENHANCES if area * max(e, 1) ** 2 <= C.MAX_UPSCALE_OUT]


def _check_values(
    brights: list[int], enhances: list[int], faces: list[str]
) -> tuple[list[int], list[int], list[str]]:
    """조합에 쓸 값을 검사하고 중복을 없애 정렬한다.

    Returns:
        (밝게 단계들, 선명하게 값들, 얼굴 복원 모델 이름들).

    Raises:
        PortraitError: 값이 틀렸거나 비었을 때, 조합 수가 `MAX_VARIANTS` 를 넘을 때.
    """
    from packages.photo.face import face_models
    from packages.photo.tone import GAMMAS

    if not brights or any(b and b not in GAMMAS for b in brights):
        raise PortraitError("밝게는 0·1·2 중에서 하나 이상 골라야 합니다")
    if not enhances or any(e not in ENHANCES for e in enhances):
        raise PortraitError("선명하게는 0·1·2·4 중에서 하나 이상 골라야 합니다")
    if not faces or any(f and f not in face_models() for f in faces):
        raise PortraitError("얼굴 복원 모델을 찾을 수 없습니다")
    brights, enhances, faces = sorted(set(brights)), sorted(set(enhances)), sorted(set(faces))
    if len(brights) * len(enhances) * len(faces) > MAX_VARIANTS:
        raise PortraitError(f"조합이 너무 많습니다(최대 {MAX_VARIANTS}개)")
    return brights, enhances, faces


def _build_variants(
    base: np.ndarray,
    own: np.ndarray | None,
    out_dir: Path,
    name_of: Callable[[int, int, str], str],
    brights: list[int],
    enhances: list[int],
    faces: list[str],
    emit: Callable[[dict[str, Any]], None],
    stopped: Callable[[], bool] | None,
) -> None:
    """기준 그림 하나를 밝게 × 선명하게 × 얼굴 복원의 모든 조합으로 만들어 PNG 로 남긴다.

    조합 하나가 끝날 때마다 emit 으로 알린다. 이미 만들어 둔 조합은 다시 만들지 않는다.
    비싼 일은 한 번씩만 한다 — 4배 키우기는 밝기 단계마다 한 번, 얼굴 복원은 (밝기, 복원 모델)마다
    키운 것과 안 키운 것에 한 번씩이고, 선명하게의 배율(1·2·4)은 키운 것을 줄여서 만든다.

    Args:
        base: 기준 그림 (H, W, 3) uint8 RGB.
        own: 얼굴을 복원할 영역 (H, W) bool — None 이면 그림의 모든 얼굴.
        out_dir: PNG 를 쓸 폴더(있어야 한다).
        name_of: (밝게, 선명하게, 얼굴 복원)을 받아 조합 이름을 돌려주는 함수.
        brights, enhances, faces: `_check_values` 를 거친 값들.
        emit: 이벤트 콜백(`make_variants` 와 같다).
        stopped: True 를 돌려주면 그만둔다.
    """
    import cv2

    from packages.photo import cutout as C
    from packages.photo.face import FaceRestoreError, restore_faces
    from packages.photo.tone import brighten

    h, w = base.shape[:2]
    allowed = allowed_enhances(w, h)
    for bright in brights:
        lit: np.ndarray | None = None  # 밝게 한 것(필요할 때 만든다)
        big: np.ndarray | None = None  # 그것을 4배 키운 것
        for face in faces:
            plain: np.ndarray | None = None  # 안 키우고 얼굴만 복원한 것
            fine: np.ndarray | None = None  # 4배 키운 뒤 얼굴을 복원한 것
            for enhance in enhances:
                if stopped and stopped():
                    return
                key = name_of(bright, enhance, face)
                path = out_dir / f"{key}.png"
                info = {"key": key, "bright": bright, "enhance": enhance, "face": face}
                scale = max(enhance, 1)
                if path.is_file():
                    emit({"type": "variant", **info, "width": w * scale, "height": h * scale})
                    continue
                try:
                    if lit is None:
                        lit = brighten(base, bright) if bright else base
                    if not enhance:
                        if plain is None:
                            plain = restore_faces(lit, own, face)[0] if face else lit
                        img = plain
                    else:
                        if enhance not in allowed:
                            raise PortraitError("사진이 커서 이 배율로 선명하게 할 수 없습니다")
                        if fine is None:
                            if big is None:
                                big = C.upscale(lit, stopped)
                            fine = restore_faces(big, own, face)[0] if face else big
                        img = fine
                        if scale != 4:
                            size = (w * scale, h * scale)
                            img = cv2.resize(fine, size, interpolation=cv2.INTER_AREA)
                    path.write_bytes(_encode(img, ".png"))
                except (PortraitError, C.CutoutError, FaceRestoreError) as e:
                    emit({"type": "variant_error", **info, "message": str(e)})
                    continue
                emit({"type": "variant", **info, "width": w * scale, "height": h * scale})


def make_variants(
    name: str,
    cand_id: str,
    scope: str,
    margin: float,
    brights: list[int],
    enhances: list[int],
    faces: list[str],
    emit: Callable[[dict[str, Any]], None],
    stopped: Callable[[], bool] | None = None,
) -> None:
    """후보 하나를 밝게 × 선명하게 × 얼굴 복원의 모든 조합으로 만들어 PNG 로 남긴다.

    조합 하나가 끝날 때마다 emit 으로 알린다. 이미 만들어 둔 조합은 다시 만들지 않는다.
    얼굴 복원은 프레임에 다른 사람이 있어도 기준 인물의 얼굴에만 한다.

    Args:
        name, cand_id: 소스 이름과 후보 id.
        scope: "crop"(얼굴 중심 정사각형) | "whole"(프레임 전체).
        margin: 자를 때 한 변 = 얼굴 크기 × 이 배수(scope 가 "crop" 일 때만 쓴다).
        brights: 밝게 단계들 — 0(끔)·1·2.
        enhances: 선명하게 값들 — 0(끔)·1·2·4.
        faces: 얼굴 복원 모델 이름들 — ""(끔) 또는 `photo.face_restore_models` 의 키.
        emit: 이벤트 콜백 — {type: "variant", key, bright, enhance, face, width, height} 또는
            {type: "variant_error", key, message}(그 조합만 실패).
        stopped: True 를 돌려주면 그만둔다.

    Raises:
        PortraitError: 값이 틀렸을 때.
    """
    if scope not in SCOPES:
        raise PortraitError("범위는 crop·whole 중 하나여야 합니다")
    if not MARGIN_RANGE[0] <= margin <= MARGIN_RANGE[1]:
        raise PortraitError(f"여백은 {MARGIN_RANGE[0]}~{MARGIN_RANGE[1]} 이어야 합니다")
    brights, enhances, faces = _check_values(brights, enhances, faces)

    cand = _candidate(name, cand_id)
    out_dir = _source_work(name) / "variants" / cand_id
    out_dir.mkdir(parents=True, exist_ok=True)
    with _SCAN_LOCK:
        frame = _read_rgb(_source_work(name) / f"{cand_id}.png")
        fh, fw = frame.shape[:2]
        x1, y1, x2, y2 = crop_box(cand["box"], fw, fh, margin) if scope == "crop" else (0, 0, fw, fh)
        base = frame[y1:y2, x1:x2]
        h, w = base.shape[:2]
        # 기준 인물의 얼굴 자리만 복원한다 — restore_faces 는 코가 이 영역 안에 든 얼굴만 다룬다
        own = np.zeros((h, w), bool)
        bx1, by1, bx2, by2 = (round(v) for v in cand["box"])
        own[max(by1 - y1, 0) : max(by2 - y1, 0), max(bx1 - x1, 0) : max(bx2 - x1, 0)] = True

        _build_variants(
            base,
            own,
            out_dir,
            lambda bright, enhance, face: variant_key(scope, margin, bright, enhance, face),
            brights,
            enhances,
            faces,
            emit,
            stopped,
        )


def variant_file(
    name: str, cand_id: str, key: str, src: dict[str, Any] | None = None
) -> Path:
    """만들어 둔 조합의 PNG 경로. 없으면 PortraitError. src 는 `load_picks` 와 같다."""
    if not _CAND_ID.match(cand_id) or not _KEY.match(key):
        raise PortraitError("잘못된 이름입니다")
    path = _source_work((src or _source(name))["name"]) / "variants" / cand_id / f"{key}.png"
    if not path.is_file():
        raise PortraitError("그 조합을 찾을 수 없습니다. 다시 만들어 주세요.")
    return path


# --- 보관 ---------------------------------------------------------


def keep_variants(name: str, cand_id: str, keys: list[str]) -> list[str]:
    """고른 조합들을 결과 폴더에 복사한다 — 파일 이름은 소스이름-후보id-조합이름.png.

    Returns:
        보관한 파일 이름들(같은 이름이 있으면 덮어쓴다).
    """
    src = _source(name)
    stem = re.sub(r"[^\w.-]", "_", Path(name).stem if src["kind"] != "live" else name)
    saved = []
    for key in keys:
        target = result_dir() / f"{stem}-{cand_id}-{key}.png"
        shutil.copyfile(variant_file(name, cand_id, key, src), target)
        shutil.rmtree(_work_dir() / "_enhance" / target.stem, ignore_errors=True)
        saved.append(target.name)
    return saved


def list_results() -> list[dict[str, Any]]:
    """보관한 사진 목록 — 이름순.

    Returns:
        [{file, size: 바이트, created: 고친 시각(초), enhances: 그 크기에 쓸 수 있는 선명하게 값들,
          saved: 개선 폴더에 저장해 둔 그 사진의 조합 수}].
    """
    from PIL import Image

    # 개선 폴더의 파일 이름은 보관한사진이름-whole_….png (`keep_enhanced`) — 앞부분으로 사진별 장수를 센다
    saved = Counter(p.stem.rpartition("-whole_")[0] for p in enhanced_dir().glob("*.png"))
    out = []
    for p in sorted(result_dir().glob("*.png"), key=lambda p: p.name.lower()):
        try:
            with Image.open(p) as im:  # 머리 부분만 읽는다 — 그림을 풀지 않는다
                enhances = allowed_enhances(*im.size)
        except OSError:  # 깨진 파일 하나 때문에 목록 전체가 막히지 않게 — 선명하게는 못 쓴다
            enhances = [0]
        stat = p.stat()
        out.append(
            {
                "file": p.name,
                "size": stat.st_size,
                "created": int(stat.st_mtime),
                "enhances": enhances,
                "saved": saved[p.stem],
            }
        )
    return out


def result_file(file: str) -> Path:
    """보관한 사진의 경로. 결과 폴더에 없는 이름이면 PortraitError."""
    path = result_dir() / file
    if Path(file).name != file or path.suffix != ".png" or not path.is_file():
        raise PortraitError("보관한 사진을 찾을 수 없습니다")
    return path


def delete_result(file: str) -> None:
    """보관한 사진 하나와 그것으로 만든 조합을 지운다(되돌릴 수 없다). `enhanced_dir` 에 저장한 것은 남는다."""
    work = _enhance_dir(file)
    result_file(file).unlink()
    shutil.rmtree(work, ignore_errors=True)


# --- 보관한 사진의 화질 개선 --------------------------------------


def _enhance_dir(file: str) -> Path:
    """보관한 사진 하나로 만든 조합을 두는 작업 폴더. 결과 폴더에 없는 이름이면 PortraitError."""
    return _work_dir() / "_enhance" / result_file(file).stem


def enhance_result(
    file: str,
    brights: list[int],
    enhances: list[int],
    faces: list[str],
    emit: Callable[[dict[str, Any]], None],
    stopped: Callable[[], bool] | None = None,
) -> None:
    """보관한 사진 한 장 전체를 밝게 × 선명하게 × 얼굴 복원의 모든 조합으로 만들어 작업 폴더에 남긴다.

    얼굴 복원은 사진의 모든 얼굴에 한다. 이미 만들어 둔 조합은 다시 만들지 않는다.

    Args:
        file: 보관한 사진의 파일 이름(`list_results` 의 file).
        brights, enhances, faces, emit, stopped: `make_variants` 와 같다.

    Raises:
        PortraitError: 값이 틀렸거나 보관한 사진이 없을 때.
    """
    brights, enhances, faces = _check_values(brights, enhances, faces)
    out_dir = _enhance_dir(file)
    with _SCAN_LOCK:
        base = _read_rgb(result_file(file))
        out_dir.mkdir(parents=True, exist_ok=True)
        _build_variants(
            base,
            None,
            out_dir,
            lambda bright, enhance, face: variant_key("whole", 0, bright, enhance, face),
            brights,
            enhances,
            faces,
            emit,
            stopped,
        )


def enhanced_variant_file(file: str, key: str) -> Path:
    """보관한 사진으로 만들어 둔 조합의 PNG 경로. 없으면 PortraitError."""
    if not _KEY.match(key):
        raise PortraitError("잘못된 이름입니다")
    path = _enhance_dir(file) / f"{key}.png"
    if not path.is_file():
        raise PortraitError("그 조합을 찾을 수 없습니다. 다시 만들어 주세요.")
    return path


def keep_enhanced(file: str, keys: list[str]) -> list[str]:
    """보관한 사진으로 만든 조합 중 고른 것을 `enhanced_dir` 에 복사한다 — 이름은 보관한사진이름-조합이름.png.

    Returns:
        저장한 파일 이름들(같은 이름이 있으면 덮어쓴다).
    """
    saved = []
    for key in keys:
        target = enhanced_dir() / f"{Path(file).stem}-{key}.png"
        shutil.copyfile(enhanced_variant_file(file, key), target)
        saved.append(target.name)
    return saved
