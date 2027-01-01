"""사진 → 영상 — 사진 한 장으로 2~5초짜리 영상을 만든다.

무엇을: 만드는 방법이 둘이다 — 정해 둔 카메라 움직임(사진은 그대로 두고 카메라만 움직인다)과 직접 지시(FREE).

카메라 움직임은 세 단계로 만든다.
  1. 깊이 추정 모델(사진에서 점마다 멀고 가까움을 알아내는 모델, Depth Anything 3)로 깊이 그림을 구한다.
  2. 가까운 것일수록 많이 움직이게 사진을 직접 옮겨 장면들을 만든다(packages.photo.parallax). 카메라 방향과 움직이는
     양은 여기서 정해진다 — 영상 생성 모델은 지시문의 카메라 방향을 따르지 않는다.
  3. 물체가 비켜나며 새로 드러난 자리는 사진에 없다. 영상 생성 모델(LTX)로 2의 영상을 살짝 다시 그려, 그 자리만
     다시 그린 것으로 바꾼다. 나머지는 원본 사진의 화소 그대로다.

직접 지시는 첫 사진(과 있으면 끝 사진)·지시문을 영상 생성 모델에 넣어 처음부터 그린다. 사진 속 대상이 움직이므로
실제 사람이 찍힌 사진은 받지 않는다(packages.photo.motion_check).

LTX 는 확산 모델(잡음에서 시작해 여러 단계에 걸쳐 다듬어 가는 생성 모델)이라, 잡음을 조금만 섞어 마지막 몇 단계만
돌리면 장면과 움직임은 그대로 두고 어색한 곳을 고친다. 영상과 소리를 함께 그리는 모델이라 빈 소리도 넣어 주지만
결과에는 붙이지 않는다.

어떻게: 깊이 재기와 그리기는 지시 편집(packages.photo.edit)이 켜 두는 ComfyUI 로 돌린다(run_graph) — 한 번에 하나만 돌고, 끝나도
엔진은 켜 둔다.

결과는 저장 폴더(photo.motion.save_dir)에 `원본이름_움직임_s시드.mp4`(직접 지시의 움직임 이름은 free)로 저장하고, 만든 정보는 그 아래 info 의
같은 이름 .json 에 적는다. 원본 사진은 보관하지 않는다.

설정: config.yaml 의 photo.motion (고를 수 있는 모델과 파일, 저장 폴더, 크기·길이, 움직임). ComfyUI 위치·포트는 photo.edit 의 것을 쓴다.
"""

from __future__ import annotations

import asyncio
import io
import json
import logging
import math
import random
import re
import subprocess
import tempfile
import time
import uuid
from collections.abc import AsyncGenerator, Callable, Iterable
from concurrent.futures import ThreadPoolExecutor
from contextlib import aclosing
from datetime import datetime
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageOps

from packages.indexer.ollama_vram import unload_all_models
from packages.jsonfile import write_json_atomic
from packages.photo import edit, motion_check
from packages.photo.edit import _DRAW, _FINISH, _LOAD, _READ, EditError, info_path
from packages.photo.parallax import Move, Scene
from packages.settings import load_config, repo_path

log = logging.getLogger(__name__)

FREE = "free"  # 직접 지시의 움직임 이름
MAX_PROMPT = 2000  # 직접 지시에 쓰는 지시문의 최대 글자 수
# 영상 생성 모델 설정의 키 -> 파일이 놓이는 ComfyUI models 아래 폴더
_FOLDERS = {
    "unet": "unet",
    "clip": "text_encoders",
    "connectors": "text_encoders",
    "vae": "vae",
    "audio_vae": "vae",
}
_SIDE_STEP = 32  # 모델이 다루는 압축 표현 한 칸의 화소 수 — 가로·세로가 이 배수여야 한다
_FRAME_STEP = 8  # 압축 표현 한 칸의 프레임 수 — 프레임 수는 이 배수 + 1(첫 장면)
# 그리는 단계마다 남길 잡음의 양 — 단계 수를 줄여 학습한 이 모델(distilled)의 공식 값 8단계 가운데 마지막 2단계.
# 메운 자리의 얼룩은 없어지고 장면과 움직임은 그대로 남는 만큼이다(1단계만 돌리면 얼룩이 남는다)
_SIGMAS = "0.725, 0.421875, 0.0"
_ALL_SIGMAS = f"1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, {_SIGMAS}"  # 처음부터 그릴 때
# 진행 단계 이름(나머지는 edit 의 것)
_CHECK, _DEPTH, _MOVE = "사진 확인하는 중", "깊이 재는 중", "사진 움직이는 중"
_OVERSAMPLE = 2  # 사진을 영상의 몇 배 크기로 옮길지 — 줄이면서 물체 경계의 계단이 부드러워진다
_WORKERS = 8  # 장면을 동시에 만드는 스레드 수

_running = False  # 영상을 만드는 중인지


def motion_config() -> dict[str, Any]:
    """사진 → 영상 설정(`photo.motion`)."""
    return load_config()["photo"]["motion"]


def running() -> bool:
    """영상을 만드는 중인지 — GPU 를 기다리는 다른 요청에 무엇이 도는지 알려 주는 데 쓴다."""
    return _running


def save_dir() -> Path:
    """결과를 자동 저장하는 폴더(`photo.motion.save_dir`)의 절대 경로."""
    return repo_path(motion_config()["save_dir"])


def list_models() -> list[dict[str, Any]]:
    """고를 수 있는 영상 생성 모델 — 설정 순서대로 [{name, label, ready(파일이 ComfyUI 모델 폴더에 모두 있는지)}]."""
    cfg = motion_config()
    root = Path(edit.edit_config()["comfy_dir"]) / "ComfyUI" / "models"
    depth = (root / "geometry_estimation" / cfg["depth"]).is_file()
    return [
        {
            "name": m["name"],
            "label": m["label"],
            "ready": depth
            and all(
                (root / folder / m[key]).is_file() for key, folder in _FOLDERS.items() if key in m
            ),
        }
        for m in cfg["models"]
    ]


def find_model(name: str | None) -> dict[str, Any]:
    """영상 생성 모델의 설정 {name, label, unet, clip, connectors?, vae, audio_vae}.

    Args:
        name: 모델 이름(photo.motion.models 의 name). None 이면 첫 모델.

    Raises:
        EditError: 없는 모델일 때.
    """
    models = {m["name"]: m for m in motion_config()["models"]}
    if name is None:
        return next(iter(models.values()))
    if name not in models:
        raise EditError(f"모델은 {'·'.join(models)} 중 하나여야 합니다")
    return models[name]


def check_request(
    move: str, seconds: int, model: str | None = None, prompt: str = "", last: bool = False
) -> dict[str, Any]:
    """고른 움직임·길이·모델과 지시문을 검사한다.

    Args:
        move: 움직임 이름(photo.motion.moves 의 name).
        seconds: 영상 길이(초).
        model: 모델 이름. None 이면 첫 모델.
        prompt: 지시문 — 직접 지시(FREE)에만 쓴다.
        last: 끝 사진이 있는지 — 직접 지시에만 쓴다.

    Returns:
        그 움직임의 설정 {name, label, pan 또는 zoom(방향 1·-1, 직접 지시에는 없다)}.

    Raises:
        EditError: 없는 움직임·모델이거나, 길이가 범위를 벗어났거나, 지시문·끝 사진이 움직임과 맞지 않을 때.
    """
    cfg = motion_config()
    find_model(model)
    moves = {m["name"]: m for m in cfg["moves"]}
    if move not in moves:
        raise EditError(f"움직임은 {'·'.join(moves)} 중 하나여야 합니다")
    low, high = cfg["seconds"]["min"], cfg["seconds"]["max"]
    if not low <= seconds <= high:
        raise EditError(f"영상 길이는 {low}~{high}초여야 합니다")
    if move == FREE:
        if not prompt.strip():
            raise EditError("지시문을 적어 주세요")
        if len(prompt) > MAX_PROMPT:
            raise EditError(f"지시문은 {MAX_PROMPT}자까지 쓸 수 있습니다")
    elif prompt.strip() or last:
        raise EditError("지시문과 끝 사진은 직접 지시에서만 쓸 수 있습니다")
    return moves[move]


def video_size(width: int, height: int, megapixels: float) -> tuple[int, int]:
    """사진 비율을 지키며 넓이가 megapixels 에 가까운 영상 크기 — 가로·세로 모두 32 의 배수.

    배수로 맞추며 생기는 비율 차이는 사진을 가운데 기준으로 잘라 맞춘다.

    Args:
        width: 사진 너비.
        height: 사진 높이.
        megapixels: 맞출 넓이(백만 화소).

    Returns:
        (영상 너비, 높이).
    """
    scale = math.sqrt(megapixels * 1_000_000 / (width * height))
    # 64 는 모델이 받는 가장 작은 변
    w, h = (max(64, round(side * scale / _SIDE_STEP) * _SIDE_STEP) for side in (width, height))
    return w, h


def frame_count(seconds: int, fps: int) -> int:
    """영상 길이에 맞는 프레임 수 — 8 의 배수 + 1.

    Args:
        seconds: 영상 길이(초).
        fps: 초당 프레임 수.
    """
    return round(seconds * fps / _FRAME_STEP) * _FRAME_STEP + 1


Graph = tuple[dict[str, dict[str, Any]], dict[str, str]]  # (노드 id: 노드, 노드 id: 진행 단계 이름)


def _builder() -> tuple[Graph, Callable[..., list[Any]]]:
    """빈 그래프와, 거기에 노드를 더하고 그 첫 출력을 가리키는 연결 [노드 id, 0] 을 돌려주는 함수를 만든다."""
    nodes: dict[str, dict[str, Any]] = {}
    stages: dict[str, str] = {}

    def add(class_type: str, stage: str, **inputs: Any) -> list[Any]:
        node_id = str(len(nodes) + 1)
        nodes[node_id] = {"class_type": class_type, "inputs": inputs}
        stages[node_id] = stage
        return [node_id, 0]

    return (nodes, stages), add


def _output_name() -> str:
    """저장할 파일 이름의 앞부분 — 켜 둔 ComfyUI 는 입력이 같은 노드를 다시 돌리지 않으므로 매번 달리한다."""
    return f"motion_{uuid.uuid4().hex[:8]}"


def depth_graph(image: str) -> Graph:
    """사진의 깊이 그림(가까울수록 밝고 하늘은 검다)을 만드는 ComfyUI 노드 그래프.

    Args:
        image: ComfyUI 입력 폴더에 둔 사진 파일 이름.

    Returns:
        (그래프 {노드 id: {class_type, inputs}}, {노드 id: 진행 단계 이름}).
    """
    graph, add = _builder()
    model = add("LoadDA3Model", _DEPTH, model_name=motion_config()["depth"], weight_dtype="default")
    geometry = add(
        "DA3Inference",
        _DEPTH,
        da3_model=model,
        image=add("LoadImage", _DEPTH, image=image),
        resolution=1008,  # 긴 변 — 클수록 물체 경계가 또렷하다(14의 배수)
        resize_method="upper_bound_resize",
        mode="mono",
    )
    depth = add(
        "DA3Render",
        _DEPTH,
        da3_geometry=geometry,
        output="depth",
        **{"output.normalization": "v2_style", "output.apply_sky_clip": True},
    )
    add("SaveImage", _DEPTH, images=depth, filename_prefix=_output_name())
    return graph


def video_graph(
    model: dict[str, Any],
    prompt: str,
    seed: int,
    width: int,
    height: int,
    frames: int,
    *,
    video: str | None = None,
    first: str | None = None,
    last: str | None = None,
) -> Graph:
    """영상을 그리는 ComfyUI 노드 그래프 — video 를 주면 그 영상을 장면과 움직임은 그대로 두고 살짝 다시 그리고,
    first 를 주면 그 사진에서 시작하는 영상을 지시문대로 처음부터 그린다.

    Args:
        model: 모델 설정(find_model).
        prompt: 영문 지시문.
        seed: 잡음 시드 — 같은 시드면 같은 결과가 나온다.
        width: 영상 너비(32 의 배수).
        height: 영상 높이(32 의 배수).
        frames: 영상의 프레임 수(8 의 배수 + 1).
        video: 다시 그릴 영상 — ComfyUI 입력 폴더에 둔 파일 이름(아래 둘도 같다).
        first: 첫 장면이 될 사진(영상 크기).
        last: 끝 장면이 될 사진(영상 크기). first 와 함께만 쓴다.

    Returns:
        (그래프 {노드 id: {class_type, inputs}}, {노드 id: 진행 단계 이름}).
    """
    cfg = motion_config()
    fps = int(cfg["fps"])
    graph, add = _builder()
    # GPU 메모리가 모자라지 않게 영상을 나눠서 읽고 푼다
    tiles = {"tile_size": 512, "overlap": 64, "temporal_size": 64, "temporal_overlap": 8}

    # 모델 적재
    net = add("UnetLoaderGGUF", _LOAD, unet_name=model["unet"])
    vae = add("VAELoader", _LOAD, vae_name=model["vae"])
    audio_vae = add("VAELoader", _LOAD, vae_name=model["audio_vae"])
    if "connectors" in model:  # 지시문 모델과 영상 모델을 잇는 층이 따로 있는 판
        clip = add(
            "DualCLIPLoader",
            _LOAD,
            clip_name1=model["clip"],
            clip_name2=model["connectors"],
            type="ltxv",
        )
    else:
        clip = add("CLIPLoader", _LOAD, clip_name=model["clip"], type="ltxv", device="default")

    # 지시문
    text = add(
        "LTXVConditioning",
        _READ,
        positive=add("CLIPTextEncode", _READ, text=prompt, clip=clip),
        negative=add("CLIPTextEncode", _READ, text=cfg["negative_prompt"], clip=clip),
        frame_rate=float(fps),
    )
    positive, negative = text, [text[0], 1]

    # 그리기의 출발점 — 모델이 다루는 압축 표현으로 바꿔 빈 소리와 묶는다
    if video:
        source = add("GetVideoComponents", _READ, video=add("LoadVideo", _READ, file=video))
        start = add("VAEEncodeTiled", _READ, pixels=source, vae=vae, **tiles)
    else:
        start = add(
            "LTXVImgToVideoInplace",
            _READ,
            vae=vae,
            image=add("LoadImage", _READ, image=first),
            latent=add(
                "EmptyLTXVLatentVideo",
                _READ,
                width=width,
                height=height,
                length=frames,
                batch_size=1,
            ),
            strength=1.0,
            bypass=False,
        )
    if last:
        guide = add(
            "LTXVAddGuide",
            _READ,
            positive=positive,
            negative=negative,
            vae=vae,
            latent=start,
            image=add("LoadImage", _READ, image=last),
            frame_idx=-1,  # 마지막 프레임
            strength=1.0,
        )
        positive, negative, start = ([guide[0], out] for out in range(3))
    audio = add(
        "LTXVEmptyLatentAudio",
        _READ,
        audio_vae=audio_vae,
        frames_number=frames,
        frame_rate=fps,
        batch_size=1,
    )
    latent = add(
        "LTXVConcatAVLatent",
        _READ,
        video_latent=start,
        audio_latent=audio,
    )

    # 그리기
    drawn = add(
        "SamplerCustomAdvanced",
        _DRAW,
        noise=add("RandomNoise", _READ, noise_seed=seed),
        guider=add("CFGGuider", _READ, model=net, positive=positive, negative=negative, cfg=1.0),
        sampler=add("KSamplerSelect", _READ, sampler_name="euler_ancestral_cfg_pp"),
        sigmas=add("ManualSigmas", _READ, sigmas=_SIGMAS if video else _ALL_SIGMAS),
        latent_image=latent,
    )

    # 영상만 풀어 저장한다
    samples = add("LTXVSeparateAVLatent", _FINISH, av_latent=drawn)
    if last:  # 끝 사진은 영상 뒤에 덧붙어 있다 — 떼어 낸다
        cropped = add(
            "LTXVCropGuides", _FINISH, positive=positive, negative=negative, latent=samples
        )
        samples = [cropped[0], 2]
    images = add(
        "VAEDecodeTiled",
        _FINISH,
        samples=samples,
        vae=vae,
        **tiles,
    )
    add(
        "SaveVideo",
        _FINISH,
        video=add("CreateVideo", _FINISH, images=images, fps=float(fps)),
        filename_prefix=_output_name(),
        format="mp4",
        codec="h264",
    )
    return graph


def encode(frames: Iterable[np.ndarray], width: int, height: int, fps: int) -> bytes:
    """장면들을 mp4(H.264) 파일 내용으로 만든다.

    Args:
        frames: 장면 [height, width, 3] uint8 RGB 들.
        width: 영상 너비.
        height: 영상 높이.
        fps: 초당 프레임 수.

    Raises:
        EditError: ffmpeg 가 실패했을 때.
    """
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "out.mp4"
        # 색 기준을 bt709 로 맞추고 파일에 적어 둔다 — 적지 않으면 재생기마다 색이 조금씩 달라진다
        cmd = ["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24"]
        cmd += ["-s", f"{width}x{height}", "-r", str(fps), "-i", "-"]
        cmd += ["-vf", "scale=out_color_matrix=bt709:out_range=tv", "-pix_fmt", "yuv420p"]
        cmd += ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]
        cmd += ["-c:v", "libx264", "-crf", "16", "-movflags", "+faststart", str(out)]
        done = subprocess.run(
            cmd, input=b"".join(f.tobytes() for f in frames), capture_output=True, check=False
        )
        if done.returncode != 0:
            log.error("motion encode failed: %s", done.stderr.decode(errors="replace")[-400:])
            raise EditError("영상 파일을 만들지 못했습니다")
        return out.read_bytes()


def decode(mp4: bytes, width: int, height: int) -> list[np.ndarray]:
    """mp4 파일 내용 -> 장면 [height, width, 3] uint8 RGB 들.

    Args:
        mp4: 영상 파일 내용.
        width: 영상 너비.
        height: 영상 높이.

    Raises:
        EditError: 읽지 못했거나 크기가 다를 때.
    """
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "in.mp4"
        path.write_bytes(mp4)
        cmd = ["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
        done = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, check=False)
    if done.returncode != 0 or not done.stdout or len(done.stdout) % (width * height * 3):
        log.error("motion decode failed: %s", done.stderr.decode(errors="replace")[-400:])
        raise EditError("다시 그린 영상을 읽지 못했습니다")
    return list(np.frombuffer(done.stdout, np.uint8).reshape(-1, height, width, 3))


def blend(
    moved: list[np.ndarray], fresh: list[np.ndarray], painted: list[np.ndarray]
) -> list[np.ndarray]:
    """새로 드러난 자리만 다시 그린 것으로 바꾼다.

    Args:
        moved: 사진을 옮겨 만든 장면들.
        fresh: 장면마다 새로 그려야 할 정도 [H, W] float 0~1.
        painted: 모델이 다시 그린 장면들.

    Raises:
        EditError: 다시 그린 장면의 수가 다를 때.
    """
    if len(painted) != len(moved):
        raise EditError("다시 그린 영상의 길이가 다릅니다")
    out = []
    for before, need, after in zip(moved, fresh, painted, strict=True):
        # 모델은 그림 전체의 색조도 조금 바꾼다 — 바꾸지 않을 둘레에서 잰 차이만큼 되돌린다
        keep = (need < 0.05).astype(np.float32)[..., None]
        quarter = (before.shape[1] // 4, before.shape[0] // 4)
        gap = cv2.resize(
            (before.astype(np.float32) - after) * keep, quarter, None, 0, 0, cv2.INTER_AREA
        )
        share = cv2.resize(keep, quarter, None, 0, 0, cv2.INTER_AREA)
        tone = cv2.GaussianBlur(gap, (0, 0), 4) / (
            cv2.GaussianBlur(share, (0, 0), 4)[..., None] + 0.02
        )
        after = np.clip(after + cv2.resize(tone, before.shape[1::-1]), 0, 255)
        # 이음매가 보이지 않게 조금 넓혀 부드럽게 섞는다
        mask = cv2.GaussianBlur(cv2.dilate(need, np.ones((5, 5))), (0, 0), 1.5)[..., None]
        out.append(np.round(before * (1 - mask) + after * mask).astype(np.uint8))
    return out


def save_result(mp4: bytes, source: str, info: dict[str, Any]) -> str:
    """영상과 만든 정보를 저장 폴더에 쓴다.

    파일 이름은 `원본이름_움직임_s시드.mp4`. 이름이 겹치면 끝에 `-2`, `-3` … 을 붙여 덮어쓰지 않는다.

    Args:
        mp4: 영상 파일 내용.
        source: 원본 사진 파일 이름.
        info: 만든 정보 — move 와 seed 가 있어야 한다.

    Returns:
        저장한 파일 이름(폴더 없이).
    """
    folder = save_dir()
    folder.mkdir(parents=True, exist_ok=True)
    base = f"{edit.source_stem(source)}_{info['move']}_s{info['seed']}"
    name, n = f"{base}.mp4", 1
    while (folder / name).exists():
        n += 1
        name = f"{base}-{n}.mp4"
    (folder / name).write_bytes(mp4)
    write_json_atomic(info_path(folder / name), info, indent=2)
    return name


def result_path(name: str) -> Path:
    """저장 폴더의 영상 파일 경로.

    Args:
        name: 파일 이름 — 폴더 없이 `.mp4` 로 끝나는 이름만 받는다.

    Raises:
        EditError: 이름이 파일 이름 꼴이 아니거나 그런 파일이 없을 때.
    """
    if not re.fullmatch(r'[^\\/:*?"<>|\x00-\x1f]+\.mp4', name):
        raise EditError("결과 파일 이름이 아닙니다")
    path = save_dir() / name
    if not path.is_file():
        raise EditError("그런 결과 파일이 없습니다")
    return path


def _result_item(path: Path) -> dict[str, Any]:
    """결과 하나 — {file, created(만든 때, ISO), bytes, ...만든 정보}. 정보 파일이 없거나 깨졌으면 앞의 셋만 든다."""
    info: dict[str, Any] = {}
    try:
        info = json.loads(info_path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        pass
    except (OSError, ValueError) as e:
        log.warning("영상 정보 파일을 읽지 못했습니다(%s): %s", path.name, e)
    stat = path.stat()
    created = datetime.fromtimestamp(stat.st_mtime).isoformat(timespec="seconds")
    return {**info, "file": path.name, "created": created, "bytes": stat.st_size}


def list_results() -> list[dict[str, Any]]:
    """저장 폴더의 영상 전부 — 최근에 만든 것부터.

    Returns:
        [{file, created, bytes, move, label(움직임 이름), model(모델 이름), seconds(영상 길이), seed, width, height,
        source_name, elapsed(만드는 데 걸린 초), prompt?(직접 지시의 지시문), prompt_en?(모델에 넣은 영문),
        last_name?(끝 사진 파일 이름)}] — 정보 파일이 없는 것은 file·created·bytes 만.
    """
    paths = sorted(save_dir().glob("*.mp4"), key=lambda p: p.stat().st_mtime, reverse=True)
    return [_result_item(p) for p in paths]


def delete_result(name: str) -> None:
    """저장 폴더의 영상 하나와 그 정보 파일을 지운다(되돌릴 수 없다).

    Args:
        name: 지울 파일 이름 — 폴더 없이 `.mp4` 로 끝나는 이름만 받는다.

    Raises:
        EditError: 이름이 파일 이름 꼴이 아니거나 그런 파일이 없을 때.
    """
    path = result_path(name)
    path.unlink()
    info_path(path).unlink(missing_ok=True)


def _open(data: bytes) -> Image.Image:
    """사진 파일 내용 -> 바로 세운 RGB 그림. 읽지 못하면 EditError."""
    try:
        return ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
    except Exception as e:  # noqa: BLE001 — PIL 은 형식마다 다른 예외를 낸다
        raise EditError("사진을 읽지 못했습니다") from e


def _prepare_free(prompt: str, photos: list[Image.Image]) -> str:
    """직접 지시의 사진에 실제 사람이 없는지 보고, 영문 지시문을 돌려준다. 쓴 모델은 GPU 에서 내린다.

    Raises:
        EditError: 실제 사람이 찍힌 사진이거나, 확인하는 모델을 부르지 못했을 때.
    """
    try:
        if any(motion_check.has_real_person(p) for p in photos):
            raise EditError(
                "실제 사람이 찍힌 사진은 직접 지시로 움직일 수 없습니다 — 카메라 움직임을 골라 주세요"
            )
        return motion_check.to_english(prompt.strip())
    finally:
        unload_all_models()


async def make(
    data: bytes,
    move: str,
    seconds: int,
    seed: int | None = None,
    source_name: str = "photo",
    *,
    model: str | None = None,
    prompt: str = "",
    last: bytes | None = None,
    last_name: str = "",
) -> AsyncGenerator[dict[str, Any], None]:
    """사진으로 영상을 만들며 진행 이벤트를 차례로 낸다. 도중에 닫히면(요청 취소) 엔진을 꺼 그만둔다.

    Args:
        data: 사진 파일 내용(브라우저가 올린 그대로).
        move: 움직임 이름(photo.motion.moves 의 name).
        seconds: 영상 길이(초).
        seed: 잡음 시드. None 이면 무작위.
        source_name: 사진 파일 이름 — 저장할 파일 이름의 앞부분이 된다.
        model: 모델 이름(photo.motion.models 의 name). None 이면 첫 모델.
        prompt: 직접 지시(FREE)의 지시문 — 한글이 섞여 있으면 영문으로 옮겨 쓴다.
        last: 직접 지시에서 끝 장면이 될 사진 파일 내용. 없으면 None. 첫 사진과 비율이 다르면 가운데를 잘라 맞춘다.
        last_name: 끝 사진 파일 이름.

    Yields:
        stage·progress·preview·ping — edit.edit() 와 같다.
        {"type": "done", ...저장한 결과(list_results 의 항목)} — 끝났을 때(마지막 이벤트)

    Raises:
        EditError: 입력이 잘못됐거나, 엔진이 이미 다른 일을 하고 있거나, 만들다 실패했을 때.
    """
    global _running
    chosen = check_request(move, seconds, model, prompt, last is not None)
    cfg, engine_model = motion_config(), find_model(model)
    photo = _open(data)
    last_photo = _open(last) if last is not None else None
    if edit.running():
        raise EditError("다른 편집이나 영상 만들기가 돌고 있습니다 — 끝난 뒤 다시 해 보세요")
    t0 = time.perf_counter()
    seed = random.randrange(2**48) if seed is None else seed
    width, height = video_size(photo.width, photo.height, float(cfg["megapixels"]))
    fps = int(cfg["fps"])
    count = frame_count(seconds, fps)
    extra: dict[str, Any] = {}  # 직접 지시에서만 남기는 정보

    def finish(mp4: bytes) -> dict[str, Any]:
        """영상을 만든 정보와 함께 저장하고 그 결과 항목을 돌려준다."""
        info = {
            "move": move,
            "label": chosen["label"],
            "model": engine_model["label"],
            "seconds": seconds,
            "seed": seed,
            "width": width,
            "height": height,
            "source_name": source_name,
            "elapsed": round(time.perf_counter() - t0, 1),
            **extra,
        }
        return _result_item(save_dir() / save_result(mp4, source_name, info))

    if move == FREE:
        photos = {"first.png": photo}
        if last_photo is not None:
            photos["last.png"] = last_photo
        _running = True
        try:
            with edit.hold():
                yield {"type": "stage", "label": _CHECK}
                english = await asyncio.to_thread(_prepare_free, prompt, list(photos.values()))
                extra = {"prompt": prompt.strip(), "prompt_en": english}
                if last_photo is not None:
                    extra["last_name"] = last_name
                size = (width, height)
                graph = video_graph(
                    engine_model,
                    english,
                    seed,
                    width,
                    height,
                    count,
                    first="first.png",
                    last="last.png" if last_photo is not None else None,
                )
                async with aclosing(
                    edit.run_graph(
                        engine_model["label"],
                        *graph,
                        {
                            name: ImageOps.fit(p, size, Image.Resampling.LANCZOS)
                            for name, p in photos.items()
                        },
                        lambda mp4, _: {"item": finish(mp4)},
                        "영상 생성",
                    )
                ) as events:
                    async for ev in events:
                        yield {"type": "done", **ev["item"]} if ev["type"] == "done" else ev
        finally:
            _running = False
        return

    kind = "zoom" if "zoom" in chosen else "pan"
    camera = Move(pan=chosen.get("pan", 0), zoom=chosen.get("zoom", 0), **cfg[kind])
    large = (width * _OVERSAMPLE, height * _OVERSAMPLE)
    photo = ImageOps.fit(photo, large, Image.Resampling.LANCZOS)

    def view(scene: Scene, index: int) -> tuple[np.ndarray, np.ndarray]:
        """index 째 장면과 새로 그려야 할 자리 — 영상 크기로 줄여서."""
        frame, need = scene.view(camera, index / (count - 1))
        size = (width, height)
        return (
            cv2.resize(frame, size, interpolation=cv2.INTER_AREA),
            cv2.resize(need, size, interpolation=cv2.INTER_AREA),
        )

    _running = True
    try:
        with edit.hold(), ThreadPoolExecutor(_WORKERS) as pool:
            output = b""
            # 깊이
            async with aclosing(
                edit.run_graph(
                    engine_model["label"],
                    *depth_graph("photo.png"),
                    {"photo.png": photo},
                    lambda png, _: {"output": png},
                    "깊이 재기",
                )
            ) as events:
                async for ev in events:
                    if ev["type"] == "done":
                        output = ev["output"]
                    else:
                        yield ev
            depth = np.asarray(Image.open(io.BytesIO(output)).convert("L"))

            # 사진 움직이기
            yield {"type": "stage", "label": _MOVE}
            scene = await asyncio.to_thread(
                Scene, np.asarray(photo), depth, camera.near - camera.far
            )
            moved: list[np.ndarray] = []
            fresh: list[np.ndarray] = []
            for start in range(0, count, _WORKERS):
                jobs = [
                    asyncio.wrap_future(pool.submit(view, scene, i))
                    for i in range(start, min(start + _WORKERS, count))
                ]
                for frame, need in await asyncio.gather(*jobs):
                    moved.append(frame)
                    fresh.append(need)
                yield {"type": "progress", "value": len(moved), "max": count}
            video = await asyncio.to_thread(encode, moved, width, height, fps)

            # 드러난 자리 그리기
            async with aclosing(
                edit.run_graph(
                    engine_model["label"],
                    *video_graph(
                        engine_model, cfg["prompt"], seed, width, height, count, video="moved.mp4"
                    ),
                    {"moved.mp4": video},
                    lambda mp4, _: {"output": mp4},
                    "영상 생성",
                )
            ) as events:
                async for ev in events:
                    if ev["type"] == "done":
                        output = ev["output"]
                    else:
                        yield ev

            def compose() -> dict[str, Any]:
                """드러난 자리를 바꿔 넣은 영상을 저장하고 그 결과 항목을 돌려준다."""
                frames = blend(moved, fresh, decode(output, width, height))
                return finish(encode(frames, width, height, fps))

            item = await asyncio.to_thread(compose)
        yield {"type": "done", **item}
    finally:
        _running = False
