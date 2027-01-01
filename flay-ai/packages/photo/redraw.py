"""다시 그리기 — 작거나 흐린 사진을 복원 모델이 없어진 세부까지 추정해 선명하게 그린다.

무엇을: SeedVR2 는 복원 확산 모델(잡음에서 시작해 그림을 다듬어 가는 생성 모델을, 흐린 그림을 선명한 그림으로
바꾸도록 학습한 것)이다. 윤곽을 또렷하게 하는 Real-ESRGAN(`cutout.upscale`)과 달리 없어진 세부를 새로 그려 넣으므로
초점이 나간 사진에도 듣지만, 그려 넣은 세부가 실제와 다를 수 있다.

어떻게: 지시 편집(packages.photo.edit)이 켜 두는 ComfyUI 로 노드 그래프를 돌린다(run_graph). 이 모델은 흐린 사진을
큰 채로 넣으면 질감이 거칠어져서, 줄여도 잃는 것이 없는 만큼 먼저 줄여 넣는다(`shrink_factor`).

입출력: `redraw(rgb, scale)` — 사진 배열을 받아 가로·세로가 scale 배인 배열을 돌려준다.

설정: config.yaml 의 photo.redraw (모델 파일). ComfyUI 위치·포트는 photo.edit 의 것을 쓴다.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import threading
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from packages.photo import edit
from packages.photo.edit import EditError
from packages.settings import load_config

MAX_OUT = 20_000_000  # 결과 크기 한도(화소) — 1,880만 화소에서 GPU 메모리를 9.3GB 쓴다
# 모델 파일 설정의 키 -> 파일이 놓이는 ComfyUI models 아래 폴더
_FOLDERS = {"unet": "diffusion_models", "vae": "vae"}
# 줄였다 되키운 것과의 차이가 이 값(밝기 0~255)보다 작으면 줄여도 잃는 것이 없는 사진으로 본다.
# 실측: 2px 흐림 0.7, 5px 흐림 + 잡음 1.6, 선명한 사진 3.4 이상(절반으로 줄였을 때)
_SHRINK_LOSS = 1.8
# 나눠서 압축하고 풀 때의 조각 크기와 겹침 — GPU 메모리가 모자라지 않게 한다
_TILES = {"tile_size": 512, "overlap": 128, "temporal_size": 64, "temporal_overlap": 8}

_LOCK = threading.Lock()  # 한 번에 하나만 — 나머지는 차례를 기다린다
# 마지막 결과 하나 — (넣은 그림과 배율의 지문, 결과). 얼굴 복원만 바꿀 때 다시 그리지 않는다(커도 60MB)
_last: tuple[bytes, np.ndarray] | None = None


def redraw_config() -> dict[str, Any]:
    """다시 그리기 설정(`photo.redraw`)."""
    return load_config()["photo"]["redraw"]


def running() -> bool:
    """다시 그리는 중인지 — 엔진을 쓰는 것이 지시 편집인지 다시 그리기인지 가리는 데 쓴다."""
    return _LOCK.locked()


def wait() -> None:
    """도는 다시 그리기가 있으면 끝날 때까지 기다린다."""
    with _LOCK:
        pass


def check_files() -> None:
    """모델 파일이 ComfyUI 모델 폴더에 모두 있는지 검사한다.

    Raises:
        EditError: 없는 파일이 있을 때.
    """
    cfg = redraw_config()
    root = Path(edit.edit_config()["comfy_dir"]) / "ComfyUI" / "models"
    paths = [root / folder / cfg[key] for key, folder in _FOLDERS.items()]
    missing = [path.name for path in paths if not path.is_file()]
    if missing:
        raise EditError(f"다시 그리기 모델 파일이 없습니다: {', '.join(missing)}")


def shrink(image: np.ndarray, k: int) -> np.ndarray:
    """그림의 가로·세로를 1/k 로 줄인다(최소 1px).

    Args:
        image: [H, W] 또는 [H, W, 3] 배열.
        k: 줄일 배율.
    """
    import cv2

    h, w = image.shape[:2]
    size = (max(1, round(w / k)), max(1, round(h / k)))
    return cv2.resize(image, size, interpolation=cv2.INTER_AREA)


def shrink_factor(rgb: np.ndarray) -> int:
    """줄여도 잃는 것이 없는 가장 큰 배율을 고른다 — 흐린 사진일수록 크다.

    줄였다 원래 크기로 되키운 것과의 차이를 32×32 칸으로 평균해, 차이가 큰 쪽 5% 자리의 값을 본다 — 사진 대부분이
    흐려도 초점이 맞은 곳이 있으면 줄이지 않는다.

    Args:
        rgb: [H, W, 3] uint8 RGB.

    Returns:
        4(1/4 로 줄인다)·2·1(그대로).
    """
    import cv2

    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    h, w = gray.shape
    for k in (4, 2):
        back = cv2.resize(shrink(gray, k), (w, h), interpolation=cv2.INTER_CUBIC)
        if np.percentile(cv2.blur(np.abs(gray - back), (32, 32)), 95) < _SHRINK_LOSS:
            return k
    return 1


def build_graph(photo: str, width: int, height: int) -> dict[str, dict[str, Any]]:
    """사진 한 장을 다시 그릴 ComfyUI 노드 그래프를 만든다.

    Args:
        photo: ComfyUI 입력 폴더에 둔 사진 파일 이름.
        width: 결과 너비.
        height: 결과 높이.

    Returns:
        그래프 {노드 id: {class_type, inputs}}.
    """
    cfg = redraw_config()
    nodes: dict[str, dict[str, Any]] = {}

    def add(class_type: str, **inputs: Any) -> list[Any]:
        """노드를 더하고 그 첫 출력을 가리키는 연결 [노드 id, 0] 을 돌려준다."""
        node_id = str(len(nodes) + 1)
        nodes[node_id] = {"class_type": class_type, "inputs": inputs}
        return [node_id, 0]

    net = add("UNETLoader", unet_name=cfg["unet"], weight_dtype="default")
    vae = add("VAELoader", vae_name=cfg["vae"])
    # 모델은 크기를 바꾸지 않는다 — 결과 크기로 늘려서 넣으면 그 크기에서 세부를 그린다
    resized = add(
        "ImageScale",
        image=add("LoadImage", image=photo),
        upscale_method="lanczos",
        width=width,
        height=height,
        crop="disabled",
    )
    latent = add(
        "VAEEncodeTiled",
        pixels=add("SeedVR2Preprocess", resized_images=resized),
        vae=vae,
        **_TILES,
    )
    positive = add("SeedVR2Conditioning", model=net, vae_conditioning=latent)
    drawn = add(
        "KSampler",
        model=net,
        positive=positive,
        negative=[positive[0], 1],
        latent_image=latent,
        seed=42,
        steps=1,  # 한 단계로 끝내도록 학습한 모델이다
        cfg=1.0,
        sampler_name="euler",
        scheduler="simple",
        denoise=1.0,
    )
    images = add(
        "SeedVR2PostProcessing",
        images=add("VAEDecodeTiled", samples=drawn, vae=vae, **_TILES),
        original_resized_images=resized,
        color_correction_method="lab",
    )
    # 켜 둔 ComfyUI 는 입력이 같은 노드를 다시 돌리지 않는다 — 이름을 매번 달리해 결과가 새로 나오게 한다
    add("SaveImage", images=images, filename_prefix=f"redraw_{uuid.uuid4().hex[:8]}")
    return nodes


async def _run(photo: Image.Image, width: int, height: int) -> bytes:
    """그래프를 끝까지 돌려 결과 PNG 내용을 돌려준다.

    Args:
        photo: 넣을 사진.
        width: 결과 너비.
        height: 결과 높이.

    Raises:
        EditError: 엔진이 뜨지 않았거나 실행에 실패했을 때.
    """
    png = b""
    async for ev in edit.run_graph(
        "SeedVR2 3B",
        build_graph("redraw.png", width, height),
        {},  # 진행 단계는 보여 주지 않는다
        {"redraw.png": photo},
        lambda data, _t0: {"png": data},
        "다시 그리는 작업",
    ):
        if ev["type"] == "done":
            png = ev["png"]
    return png


def redraw(rgb: np.ndarray, scale: int, stale: Callable[[], bool] | None = None) -> np.ndarray:
    """사진을 다시 그려 선명하게 하며 scale 배로 키운다. 이벤트 루프가 없는 스레드에서 부른다.

    한 번에 하나만 돌고 나머지는 기다린다. 시작한 뒤에는 그만두지 않는다 — 몇 초면 끝나는데, 도중에 그만두면 엔진이
    꺼져 다시 켜는 데 더 오래 걸린다. 마지막 결과 하나를 보관해 같은 그림·같은 배율이면 그것을 돌려준다.

    Args:
        rgb: (H, W, 3) uint8 RGB.
        scale: 결과 배율(1 = 크기 그대로).
        stale: 이 결과가 더는 필요 없어졌는지 알려 주는 함수 — 차례가 왔을 때 True 면 시작하지 않는다.

    Returns:
        (H*scale, W*scale, 3) uint8 RGB. 보관본과 같은 배열이라 읽기 전용이다.

    Raises:
        EditError: 모델 파일이 없거나, 엔진이 다른 일을 하고 있거나, 실행에 실패했거나, 그만뒀을 때.
    """
    global _last
    check_files()
    h, w = rgb.shape[:2]
    key = hashlib.sha1(repr((rgb.shape, scale)).encode() + rgb.tobytes()).digest()
    with _LOCK:
        if _last and _last[0] == key:
            return _last[1]
        if stale and stale():
            raise EditError("새 요청이 들어와 다시 그리기를 그만뒀습니다")
        if edit.running():
            raise EditError("지시 편집이나 영상 만들기가 돌고 있습니다 — 끝난 뒤 다시 해 보세요")
        photo = Image.fromarray(shrink(rgb, shrink_factor(rgb)))
        png = asyncio.run(_run(photo, w * scale, h * scale))
        out = np.array(Image.open(io.BytesIO(png)).convert("RGB"))
        if out.shape != (h * scale, w * scale, 3):
            raise EditError(
                f"다시 그린 결과의 크기가 다릅니다"
                f"({out.shape[1]}×{out.shape[0]}, {w * scale}×{h * scale} 이어야 합니다)"
            )
        out.flags.writeable = False
        _last = (key, out)
    return out
