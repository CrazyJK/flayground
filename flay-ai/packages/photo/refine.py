"""얼굴 개선 — 고른 사진의 얼굴을 같은 인물의 다른 사진들을 참고해 외부 편집 모델로 다시 그린다.

무엇을: 얼굴 복원 모델(GFPGAN·GPEN)은 "사람 얼굴이라면 이렇게 생겼을 것"이라는 지식만으로 흐린
얼굴을 채워 본인과 달라지기 쉽다. 여기서는 생성형 편집 모델(사진과 지시문을 받아 새 사진을 그리는
모델)에 고칠 사진과 함께 같은 인물이 또렷하게 찍힌 참조 사진들을 넘겨, 그 사람의 실제 생김새를
근거로 얼굴을 다시 그리게 한다.

어떻게:
  1) 고칠 사진과 참조 사진마다 얼굴을 찾고(기준 얼굴이 있으면 그와 가장 닮은 얼굴, 없으면 가장 큰
     얼굴) 얼굴 둘레만 정사각형으로 자른다 — 사진 전체는 보내지 않는다.
  2) 자른 그림들(첫 장 = 고칠 얼굴, 나머지 = 참조)과 지시문을 OpenRouter 의 이미지 API 로 보낸다.
  3) 돌아온 그림을 그대로 한 장(`face`), 원래 사진의 제자리에 가장자리를 흐리게 섞어 붙인 것을
     한 장(`whole`) 남긴다. 붙일 때는 두 그림의 눈·코·입 다섯 점을 맞춰 어긋남을 줄인다.
  4) 돌아온 얼굴이 참조 얼굴들과 얼마나 닮았는지(임베딩 코사인 유사도)를 보내기 전 값과 함께
     남긴다 — 다시 그린 얼굴이 본인에게서 멀어졌는지 숫자로 본다.

주의: 이 저장소에서 사진이 인터넷으로 나가는 유일한 기능이다. `run` 을 부를 때만 보내고, 보낸 그림은
모델을 돌리는 제공사의 보관 정책을 따른다(`photo.portrait.refine.models` 의 `zdr` 을 켠 모델은 보관하지
않는 제공사로만 보낸다). API 키는 환경 변수나 gitignore 된 파일에서 읽는다. 설정은 `config.yaml` 의
`photo.portrait.refine`.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import re
import shutil
import time
from pathlib import Path
from typing import Any

import numpy as np

from packages.photo import portrait as P
from packages.photo.portrait import PortraitError
from packages.settings import repo_path

log = logging.getLogger(__name__)

KINDS = ("result", "source")  # 사진이 있는 곳 — 보관한 사진 | 소스 폴더의 사진
FILES = ("in", "face", "whole")  # 한 번 돌린 결과의 그림 — 보낸 얼굴 | 돌아온 얼굴 | 원본에 붙인 것
KEEPABLE = ("face", "whole")  # 보관할 수 있는 그림
MAX_PROMPT = 2000
_SEND_MIN = 1024  # 고칠 얼굴은 한 변을 이 픽셀 이상으로 키워 보낸다
_SEND_MAX = 2048  # 그리고 이 픽셀 이하로 줄여 보낸다
_REF_MAX = 1024  # 참조 얼굴은 한 변을 이 픽셀 이하로 줄여 보낸다(요청 크기를 줄인다)


# --- 설정·폴더 ----------------------------------------------------


def refine_config() -> dict[str, Any]:
    """`photo.portrait.refine` 설정."""
    return P.portrait_config()["refine"]


def _find_model(model_id: str) -> dict[str, Any]:
    """설정의 모델 하나 {id, label, short, zdr, max_refs, resolutions}. 없으면 PortraitError."""
    for model in refine_config()["models"]:
        if model["id"] == model_id:
            return model
    raise PortraitError(f"설정에 없는 모델입니다: {model_id}")


def api_key() -> str:
    """OpenRouter API 키 — 환경 변수(`key_env`)가 먼저, 없으면 키 파일(`key_file`)의 내용. 없으면 ""."""
    cfg = refine_config()
    key = os.environ.get(cfg["key_env"], "").strip()
    path = repo_path(cfg["key_file"])
    if not key and path.is_file():
        key = path.read_text(encoding="utf-8").strip()
    return key


def result_dir() -> Path:
    """고른 결과를 보관하는 폴더(없으면 만든다)."""
    path = repo_path(refine_config()["result_dir"])
    path.mkdir(parents=True, exist_ok=True)
    return path


def _runs_dir() -> Path:
    path = P._work_dir() / "refine"
    path.mkdir(parents=True, exist_ok=True)
    return path


# --- 사진 ---------------------------------------------------------


def list_images() -> list[dict[str, str]]:
    """고칠 사진·참조 사진으로 고를 수 있는 사진들 [{kind, name}] — 보관한 사진(최근 것부터), 소스의 사진."""
    out = [{"kind": "result", "name": r["file"]} for r in P.list_results()]
    names = [p.name for p in P.source_dir().iterdir() if p.is_file()]
    out += [{"kind": "source", "name": s["name"]} for s in P.group_sources(names) if s["image"]]
    return out


def _load(kind: str, name: str) -> np.ndarray:
    """사진 하나를 (H, W, 3) uint8 RGB 로 — 결과 폴더와 소스 폴더에 실제로 있는 것만."""
    if kind == "result":
        return P._read_rgb(P.result_file(name))
    if kind == "source":
        return P.read_frame(name, None)
    raise PortraitError("사진의 종류는 result·source 중 하나여야 합니다")


def _pick_face(rgb: np.ndarray, person: np.ndarray | None, name: str) -> dict[str, Any]:
    """사진에서 대상 인물의 얼굴 하나 — 기준 얼굴이 있으면 그와 가장 닮은 얼굴, 없으면 가장 큰 얼굴."""
    faces = P.detect_faces(rgb)
    if not faces:
        raise PortraitError(f"얼굴을 찾지 못했습니다: {name}")
    if person is None:
        return faces[0]
    return max(faces, key=lambda f: P.match_similarity(f["embedding"], person))


def _fit(rgb: np.ndarray, low: int, high: int) -> np.ndarray:
    """정사각형 그림의 한 변을 low~high 픽셀 안으로 맞춘다(범위 안이면 그대로)."""
    import cv2

    side = rgb.shape[0]
    want = min(max(side, low), high)
    if want == side:
        return rgb
    how = cv2.INTER_AREA if want < side else cv2.INTER_CUBIC
    return cv2.resize(rgb, (want, want), interpolation=how)


def paste_back(
    photo: np.ndarray,
    box: tuple[int, int, int, int],
    drawn: np.ndarray,
    kps: np.ndarray,
    drawn_kps: np.ndarray | None,
) -> np.ndarray:
    """다시 그린 얼굴 둘레를 원래 사진의 제자리에 붙인 사진을 돌려준다.

    모델은 구도를 조금 옮겨 그릴 수 있어, 두 그림의 눈·코·입 다섯 점이 겹치도록 돌리고 옮겨 붙인다.
    가장자리는 흐리게 섞어 경계가 보이지 않게 한다.

    Args:
        photo: 원래 사진 (H, W, 3) uint8 RGB.
        box: 보낸 범위 (x1, y1, x2, y2) — 정사각형.
        drawn: 모델이 돌려준 그림(크기는 달라도 된다).
        kps: 원래 사진에서 그 얼굴의 다섯 점 [5, 2](사진 전체 좌표).
        drawn_kps: 돌려준 그림에서 찾은 다섯 점 [5, 2]. None 이면 크기만 맞춰 붙인다.

    Returns:
        photo 와 같은 크기의 사진.
    """
    import cv2

    from packages.photo.face import _blend_mask

    x1, y1, x2, y2 = box
    side = x2 - x1
    scale = np.array([side / drawn.shape[1], side / drawn.shape[0]], np.float32)
    how = cv2.INTER_AREA if drawn.shape[0] > side else cv2.INTER_CUBIC
    patch = cv2.resize(drawn, (side, side), interpolation=how)
    alpha = _blend_mask(side)
    if drawn_kps is not None:
        src = np.asarray(drawn_kps, np.float32) * scale
        dst = np.asarray(kps, np.float32) - np.array([x1, y1], np.float32)
        matrix = cv2.estimateAffinePartial2D(src, dst, method=cv2.LMEDS)[0]
        if matrix is not None:
            patch = cv2.warpAffine(patch, matrix, (side, side), flags=cv2.INTER_LINEAR)
            alpha = cv2.warpAffine(alpha, matrix, (side, side), flags=cv2.INTER_LINEAR)
    out = photo.copy()
    region = out[y1:y2, x1:x2].astype(np.float32)
    mixed = patch.astype(np.float32) * alpha[..., None] + region * (1 - alpha[..., None])
    out[y1:y2, x1:x2] = np.round(mixed).astype(np.uint8)
    return out


# --- 모델 호출 ----------------------------------------------------


def build_request(
    model: dict[str, Any], prompt: str, resolution: str, images: list[bytes]
) -> dict[str, Any]:
    """OpenRouter 이미지 API(POST /api/v1/images)에 보낼 본문.

    Args:
        model: 설정의 모델 하나.
        prompt: 지시문.
        resolution: 결과 크기(그 모델의 `resolutions` 중 하나).
        images: 보낼 JPEG 들 — 첫 장이 고칠 얼굴, 나머지가 참조.
    """
    return {
        "model": model["id"],
        "prompt": prompt,
        "n": 1,
        "response_format": "b64_json",
        "resolution": resolution,
        "aspect_ratio": "1:1",
        "output_format": "png",
        "input_references": [
            {
                "type": "image_url",
                "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(jpeg).decode()},
            }
            for jpeg in images
        ],
        # 보낸 사진을 학습에 쓰는 제공사는 늘 빼고, zdr 을 켜면 보관하지 않는 제공사로만 보낸다
        "provider": {"data_collection": "deny", "zdr": bool(model["zdr"])},
    }


def _call_model(body: dict[str, Any]) -> tuple[np.ndarray, float | None, str | None]:
    """모델을 불러 (돌아온 그림 RGB, 든 돈(달러) | None, 처리한 제공사 이름 | None)을 돌려준다.

    Raises:
        PortraitError: 연결 실패, OpenRouter 가 거절, 그림을 읽지 못함.
    """
    import cv2
    import httpx

    cfg = refine_config()
    try:
        r = httpx.post(
            cfg["api_url"],
            json=body,
            headers={"Authorization": f"Bearer {api_key()}"},
            timeout=float(cfg["timeout_sec"]),
        )
        if r.status_code != 200:
            try:
                message = r.json()["error"]["message"]
            except (ValueError, KeyError, TypeError):
                message = r.text[:200]
            hint = ""
            if r.status_code == 404 and body["provider"]["zdr"]:
                hint = " — 보관하지 않는 제공사가 없을 수 있습니다(photo.portrait.refine.models 의 zdr)"
            raise PortraitError(f"OpenRouter 오류 {r.status_code}: {message}{hint}")
        got = r.json()
        item = got["data"][0]
        if item.get("b64_json"):
            raw = base64.b64decode(item["b64_json"])
        else:
            raw = httpx.get(item["url"], timeout=60).content
    except httpx.HTTPError as e:
        raise PortraitError(f"OpenRouter 에 연결하지 못했습니다: {e}") from e
    bgr = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if bgr is None:
        raise PortraitError("돌아온 그림을 읽지 못했습니다")
    cost = (got.get("usage") or {}).get("cost")
    return np.ascontiguousarray(bgr[..., ::-1]), cost, r.headers.get("X-Provider-Name")


# --- 돌리기 -------------------------------------------------------


def run(
    target: dict[str, str],
    refs: list[dict[str, str]],
    margin: float,
    resolution: str,
    prompt: str,
    model_id: str,
) -> dict[str, Any]:
    """고칠 사진의 얼굴 둘레와 참조 얼굴들을 모델에 보내 다시 그리고, 결과를 작업 폴더에 남긴다.

    Args:
        target: 고칠 사진 {kind, name}.
        refs: 참조 사진들 [{kind, name}] — 같은 인물이 또렷하게 찍힌 것. 비워도 된다.
        margin: 자를 때 한 변 = 얼굴 크기 × 이 배수.
        resolution: 결과 크기(그 모델의 `resolutions` 중 하나).
        prompt: 지시문.
        model_id: 쓸 모델(설정 `models` 의 id).

    Returns:
        {id, created, target, refs, margin, resolution, prompt, model, provider, cost: 달러 | None,
        side: 보낸 범위의 한 변(원본 픽셀), width, height: 돌아온 그림 크기,
        sim_before, sim_after: 참조 얼굴들과 닮은 정도(보내기 전 | 돌아온 뒤 — 참조가 없으면
        sim_before 는 None 이고 sim_after 는 원래 얼굴과 닮은 정도, 돌아온 그림에서 얼굴을 못 찾으면
        sim_after 는 None)}

    Raises:
        PortraitError: 값이 틀림, 키 없음, 얼굴 없음, 모델 호출 실패.
    """
    cfg = refine_config()
    model = _find_model(model_id)
    prompt = prompt.strip()
    if not P.MARGIN_RANGE[0] <= margin <= P.MARGIN_RANGE[1]:
        raise PortraitError(f"여백은 {P.MARGIN_RANGE[0]}~{P.MARGIN_RANGE[1]} 이어야 합니다")
    if resolution not in model["resolutions"]:
        raise PortraitError(f"결과 크기는 {'·'.join(model['resolutions'])} 중 하나여야 합니다")
    if not prompt or len(prompt) > MAX_PROMPT:
        raise PortraitError(f"지시문은 1~{MAX_PROMPT}자여야 합니다")
    if len(refs) > int(model["max_refs"]):
        raise PortraitError(f"참조 사진은 {model['max_refs']}장까지입니다")
    if not api_key():
        raise PortraitError(
            f"OpenRouter API 키가 없습니다 — 환경 변수 {cfg['key_env']} 나 {cfg['key_file']} 파일에 넣어 주세요"
        )

    saved = P._load_refs()
    person = np.array([r["embedding"] for r in saved], np.float32) if saved else None

    # 고칠 얼굴
    photo = _load(target["kind"], target["name"])
    face = _pick_face(photo, person, target["name"])
    h, w = photo.shape[:2]
    box = P.crop_box(face["box"], w, h, margin)
    sent = _fit(photo[box[1] : box[3], box[0] : box[2]], _SEND_MIN, _SEND_MAX)
    images = [P._encode(sent, ".jpg")]

    # 참조 얼굴들
    ref_embeddings = []
    for ref in refs:
        rgb = _load(ref["kind"], ref["name"])
        found = _pick_face(rgb, person, ref["name"])
        rx1, ry1, rx2, ry2 = P.crop_box(found["box"], rgb.shape[1], rgb.shape[0], margin)
        images.append(P._encode(_fit(rgb[ry1:ry2, rx1:rx2], 1, _REF_MAX), ".jpg"))
        ref_embeddings.append(found["embedding"])

    drawn, cost, provider = _call_model(build_request(model, prompt, resolution, images))

    # 다시 그린 얼굴 — 참조와 닮은 정도를 재고, 원래 사진에 붙인다
    drawn_faces = P.detect_faces(drawn)
    drawn_face = drawn_faces[0] if drawn_faces else None
    compare = np.array(ref_embeddings or [face["embedding"]], np.float32)
    sim_before = P.match_similarity(face["embedding"], compare) if ref_embeddings else None
    sim_after = P.match_similarity(drawn_face["embedding"], compare) if drawn_face else None
    whole = paste_back(photo, box, drawn, face["kps"], drawn_face["kps"] if drawn_face else None)

    run_id = f"{int(time.time() * 1000):x}"
    folder = _runs_dir() / run_id
    folder.mkdir()
    (folder / "in.png").write_bytes(P._encode(sent, ".png"))
    (folder / "face.png").write_bytes(P._encode(drawn, ".png"))
    (folder / "whole.png").write_bytes(P._encode(whole, ".png"))
    meta = {
        "id": run_id,
        "created": int(time.time()),
        "target": target,
        "refs": refs,
        "margin": margin,
        "resolution": resolution,
        "prompt": prompt,
        "model": model_id,
        "provider": provider,
        "cost": cost,
        "side": box[2] - box[0],
        "width": drawn.shape[1],
        "height": drawn.shape[0],
        "sim_before": None if sim_before is None else round(sim_before, 3),
        "sim_after": None if sim_after is None else round(sim_after, 3),
    }
    (folder / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    return meta


def list_runs() -> list[dict[str, Any]]:
    """지금까지 돌린 결과들(`run` 의 반환과 같다) — 최근 것부터."""
    metas = [
        json.loads(p.read_text(encoding="utf-8")) for p in _runs_dir().glob("*/meta.json")
    ]
    return sorted(metas, key=lambda m: m["id"], reverse=True)


def run_file(run_id: str, file: str) -> Path:
    """돌린 결과의 그림 PNG 경로 — file 은 `FILES` 중 하나. 없으면 PortraitError."""
    if not P._KEY.match(run_id) or file not in FILES:
        raise PortraitError("잘못된 이름입니다")
    path = _runs_dir() / run_id / f"{file}.png"
    if not path.is_file():
        raise PortraitError("그 결과를 찾을 수 없습니다")
    return path


def keep(run_id: str, files: list[str]) -> list[str]:
    """돌린 결과의 그림을 보관 폴더에 복사한다 — 파일 이름은 고칠사진이름-refine-id-그림-모델.png.

    Args:
        run_id: 결과 id.
        files: 보관할 그림들(`KEEPABLE`).

    Returns:
        보관한 파일 이름들.
    """
    if any(f not in KEEPABLE for f in files):
        raise PortraitError("보관할 수 있는 그림은 face·whole 입니다")
    meta = json.loads(run_file(run_id, "in").with_name("meta.json").read_text(encoding="utf-8"))
    stem = re.sub(r"[^\w.-]", "_", Path(meta["target"]["name"]).stem)
    short = _find_model(meta["model"])["short"]
    saved = []
    for file in files:
        target = result_dir() / f"{stem}-refine-{run_id}-{file}-{short}.png"
        shutil.copyfile(run_file(run_id, file), target)
        saved.append(target.name)
    return saved


def delete_run(run_id: str) -> None:
    """돌린 결과 하나를 작업 폴더에서 지운다(보관한 사진은 그대로)."""
    shutil.rmtree(run_file(run_id, "in").parent)
