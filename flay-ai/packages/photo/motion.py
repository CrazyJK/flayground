"""사진 → 영상 — 사진 한 장으로 카메라만 조금 움직이는 2~5초짜리 영상을 만든다.

무엇을: 영상 생성 모델(LTX-2.3)은 확산 모델(잡음에서 시작해 여러 단계에 걸쳐 다듬어 가는 생성 모델)로,
정해 준 첫 장면과 끝 장면 사이의 프레임을 그린다. 두 장면은 사진에서 자리와 크기를 달리해 잘라 낸 것이라
카메라가 그만큼 움직인 영상이 된다 — 이 모델은 지시문의 카메라 방향은 따르지 않는다. 장면은 그대로 두고 카메라만
움직이게 하는 것이 목적이라, 자를 자리와 지시문은 설정에 적어 둔 카메라 움직임 중에서 고르기만 한다.

어떻게: 지시 편집(packages.photo.edit)이 켜 두는 ComfyUI 로 노드 그래프를 돌린다(run_graph) — 한 번에 하나만
돌고, 끝나도 엔진은 켜 둔다. 이 모델은 영상과 소리를 함께 그리므로 빈 소리도 넣어 주지만 결과에는 붙이지 않는다.

결과는 저장 폴더(photo.motion.save_dir)에 `원본이름_움직임_s시드.mp4` 로 저장하고, 만든 정보는 그 아래 info 의
같은 이름 .json 에 적는다. 원본 사진은 보관하지 않는다.

설정: config.yaml 의 photo.motion (모델 파일, 저장 폴더, 크기·길이, 지시문). ComfyUI 위치·포트는 photo.edit 의 것을 쓴다.
"""

from __future__ import annotations

import io
import json
import logging
import math
import random
import re
import time
import uuid
from collections.abc import AsyncGenerator
from contextlib import aclosing
from datetime import datetime
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

from packages.jsonfile import write_json_atomic
from packages.photo import edit
from packages.photo.edit import _DRAW, _FINISH, _LOAD, _READ, EditError, info_path
from packages.settings import load_config, repo_path

log = logging.getLogger(__name__)

# 모델 파일 설정의 키 -> 파일이 놓이는 ComfyUI models 아래 폴더
_FOLDERS = {
    "unet": "unet",
    "clip": "text_encoders",
    "connectors": "text_encoders",
    "vae": "vae",
    "audio_vae": "vae",
}
_SIDE_STEP = 32  # 모델이 다루는 압축 표현 한 칸의 화소 수 — 가로·세로가 이 배수여야 한다
_FRAME_STEP = 8  # 압축 표현 한 칸의 프레임 수 — 프레임 수는 이 배수 + 1(첫 장면)
# 그리는 단계마다 남길 잡음의 양 — 단계 수를 줄여 학습한 이 모델(distilled)의 공식 값(8단계)
_SIGMAS = "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0"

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


def ready() -> bool:
    """모델 파일이 ComfyUI 모델 폴더에 모두 있는지."""
    cfg = motion_config()
    root = Path(edit.edit_config()["comfy_dir"]) / "ComfyUI" / "models"
    return all((root / folder / cfg[key]).is_file() for key, folder in _FOLDERS.items())


def check_request(move: str, seconds: int) -> dict[str, Any]:
    """고른 움직임과 길이를 검사한다.

    Args:
        move: 움직임 이름(photo.motion.moves 의 name).
        seconds: 영상 길이(초).

    Returns:
        그 움직임의 설정 {name, label, start, end, prompt}.

    Raises:
        EditError: 없는 움직임이거나 길이가 범위를 벗어났을 때.
    """
    cfg = motion_config()
    moves = {m["name"]: m for m in cfg["moves"]}
    if move not in moves:
        raise EditError(f"움직임은 {'·'.join(moves)} 중 하나여야 합니다")
    low, high = cfg["seconds"]["min"], cfg["seconds"]["max"]
    if not low <= seconds <= high:
        raise EditError(f"영상 길이는 {low}~{high}초여야 합니다")
    return moves[move]


def video_size(width: int, height: int, megapixels: float) -> tuple[int, int]:
    """사진 비율을 지키며 넓이가 megapixels 에 가까운 영상 크기 — 가로·세로 모두 32 의 배수.

    배수로 맞추며 생기는 비율 차이는 crop_view 가 사진을 가운데 기준으로 잘라 맞춘다.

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


def crop_view(
    photo: Image.Image, width: int, height: int, view: dict[str, float]
) -> Image.Image:
    """사진에서 한 장면을 잘라 영상 크기로 맞춘다.

    Args:
        photo: 사진.
        width: 영상 너비.
        height: 영상 높이.
        view: {size: 영상 비율로 자를 수 있는 가장 큰 범위에 대한 크기(1 = 전부), x: 가로 자리(0 = 왼쪽 끝,
            1 = 오른쪽 끝)} — 세로는 늘 가운데.
    """
    scale = min(photo.width / width, photo.height / height)
    full_w, full_h = width * scale, height * scale
    w, h = full_w * view["size"], full_h * view["size"]
    left = (photo.width - full_w) / 2 + (full_w - w) * view["x"]
    top = (photo.height - h) / 2
    return photo.resize(
        (width, height), Image.Resampling.LANCZOS, box=(left, top, left + w, top + h)
    )


def frame_count(seconds: int, fps: int) -> int:
    """영상 길이에 맞는 프레임 수 — 8 의 배수 + 1.

    Args:
        seconds: 영상 길이(초).
        fps: 초당 프레임 수.
    """
    return round(seconds * fps / _FRAME_STEP) * _FRAME_STEP + 1


def build_graph(
    start: str, end: str, prompt: str, seed: int, width: int, height: int, frames: int
) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    """영상 하나를 만들 ComfyUI 노드 그래프를 만든다 — 공식 "First-Last-Frame to Video (LTX-2.3)" 구성의 첫 단계를 따른다.

    Args:
        start: ComfyUI 입력 폴더에 둔 첫 장면 파일 이름.
        end: 끝 장면 파일 이름.
        prompt: 지시문.
        seed: 잡음 시드 — 같은 시드면 같은 결과가 나온다.
        width: 영상 너비(32 의 배수).
        height: 영상 높이(32 의 배수).
        frames: 프레임 수(8 의 배수 + 1).

    Returns:
        (그래프 {노드 id: {class_type, inputs}}, {노드 id: 진행 단계 이름}).
    """
    cfg = motion_config()
    fps = int(cfg["fps"])
    nodes: dict[str, dict[str, Any]] = {}
    stages: dict[str, str] = {}

    def add(class_type: str, stage: str, **inputs: Any) -> list[Any]:
        """노드를 더하고 그 첫 출력을 가리키는 연결 [노드 id, 0] 을 돌려준다."""
        node_id = str(len(nodes) + 1)
        nodes[node_id] = {"class_type": class_type, "inputs": inputs}
        stages[node_id] = stage
        return [node_id, 0]

    # 모델 적재
    net = add("UnetLoaderGGUF", _LOAD, unet_name=cfg["unet"])
    vae = add("VAELoader", _LOAD, vae_name=cfg["vae"])
    audio_vae = add("VAELoader", _LOAD, vae_name=cfg["audio_vae"])
    clip = add(
        "DualCLIPLoader",
        _LOAD,
        clip_name1=cfg["clip"],
        clip_name2=cfg["connectors"],
        type="ltxv",
    )

    # 지시문
    text = add(
        "LTXVConditioning",
        _READ,
        positive=add("CLIPTextEncode", _READ, text=prompt, clip=clip),
        negative=add("CLIPTextEncode", _READ, text=cfg["negative_prompt"], clip=clip),
        frame_rate=float(fps),
    )

    # 빈 영상에 첫 장면을 넣고 끝 장면을 안내 그림으로 더한 뒤, 빈 소리와 묶는다
    first, last = (
        add("LTXVPreprocess", _READ, image=add("LoadImage", _LOAD, image=name), img_compression=18)
        for name in (start, end)
    )
    video = add(
        "LTXVImgToVideoInplace",
        _READ,
        vae=vae,
        image=first,
        latent=add(
            "EmptyLTXVLatentVideo", _READ, width=width, height=height, length=frames, batch_size=1
        ),
        strength=1.0,
        bypass=False,
    )
    guide = add(
        "LTXVAddGuide",
        _READ,
        positive=text,
        negative=[text[0], 1],
        vae=vae,
        latent=video,
        image=last,
        frame_idx=-1,  # 마지막 프레임
        strength=1.0,
    )
    positive, negative, guided = ([guide[0], out] for out in range(3))
    audio = add(
        "LTXVEmptyLatentAudio",
        _READ,
        audio_vae=audio_vae,
        frames_number=frames,
        frame_rate=fps,
        batch_size=1,
    )

    # 그리기
    drawn = add(
        "SamplerCustomAdvanced",
        _DRAW,
        noise=add("RandomNoise", _READ, noise_seed=seed),
        guider=add("CFGGuider", _READ, model=net, positive=positive, negative=negative, cfg=1.0),
        sampler=add("KSamplerSelect", _READ, sampler_name="euler_ancestral_cfg_pp"),
        sigmas=add("ManualSigmas", _READ, sigmas=_SIGMAS),
        latent_image=add("LTXVConcatAVLatent", _READ, video_latent=guided, audio_latent=audio),
    )

    # 영상만 꺼내 뒤에 붙은 안내 그림을 떼고 풀어 저장한다 — GPU 메모리가 모자라지 않게 나눠서 푼다
    cropped = add(
        "LTXVCropGuides",
        _FINISH,
        positive=positive,
        negative=negative,
        latent=add("LTXVSeparateAVLatent", _FINISH, av_latent=drawn),
    )
    images = add(
        "VAEDecodeTiled",
        _FINISH,
        samples=[cropped[0], 2],
        vae=vae,
        tile_size=512,
        overlap=64,
        temporal_size=64,
        temporal_overlap=8,
    )
    add(
        "SaveVideo",
        _FINISH,
        video=add("CreateVideo", _FINISH, images=images, fps=float(fps)),
        # 켜 둔 ComfyUI 는 입력이 같은 노드를 다시 돌리지 않는다 — 이름을 매번 달리해 결과가 새로 나오게 한다
        filename_prefix=f"motion_{uuid.uuid4().hex[:8]}",
        format="mp4",
        codec="h264",
    )
    return nodes, stages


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
        [{file, created, bytes, move, label(움직임 이름), seconds(영상 길이), seed, width, height, source_name,
        elapsed(만드는 데 걸린 초)}] — 정보 파일이 없는 것은 file·created·bytes 만.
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


async def make(
    data: bytes, move: str, seconds: int, seed: int | None = None, source_name: str = "photo"
) -> AsyncGenerator[dict[str, Any], None]:
    """사진으로 영상을 만들며 진행 이벤트를 차례로 낸다. 도중에 닫히면(요청 취소) 엔진을 꺼 그만둔다.

    Args:
        data: 사진 파일 내용(브라우저가 올린 그대로).
        move: 움직임 이름(photo.motion.moves 의 name).
        seconds: 영상 길이(초).
        seed: 잡음 시드. None 이면 무작위.
        source_name: 사진 파일 이름 — 저장할 파일 이름의 앞부분이 된다.

    Yields:
        stage·progress·preview·ping — edit.edit() 와 같다.
        {"type": "done", ...저장한 결과(list_results 의 항목)} — 끝났을 때(마지막 이벤트)

    Raises:
        EditError: 입력이 잘못됐거나, 엔진이 이미 다른 일을 하고 있거나, 만들다 실패했을 때.
    """
    global _running
    chosen, cfg = check_request(move, seconds), motion_config()
    try:
        photo = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
    except Exception as e:  # noqa: BLE001 — PIL 은 형식마다 다른 예외를 낸다
        raise EditError("사진을 읽지 못했습니다") from e
    if edit.running():
        raise EditError("다른 편집이나 영상 만들기가 돌고 있습니다 — 끝난 뒤 다시 해 보세요")
    seed = random.randrange(2**48) if seed is None else seed
    width, height = video_size(photo.width, photo.height, float(cfg["megapixels"]))
    prompt = f"{chosen['prompt']} {cfg['prompt']}"
    graph, stages = build_graph(
        "start.png", "end.png", prompt, seed, width, height, frame_count(seconds, int(cfg["fps"]))
    )

    photos = {f"{k}.png": crop_view(photo, width, height, chosen[k]) for k in ("start", "end")}

    def save(mp4: bytes, t0: float) -> dict[str, Any]:
        """영상을 만든 정보와 함께 저장하고 그 결과 항목을 돌려준다."""
        info = {
            "move": move,
            "label": chosen["label"],
            "seconds": seconds,
            "seed": seed,
            "width": width,
            "height": height,
            "source_name": source_name,
            "elapsed": round(time.perf_counter() - t0, 1),
        }
        return {"item": _result_item(save_dir() / save_result(mp4, source_name, info))}

    _running = True
    try:
        async with aclosing(
            edit.run_graph(cfg["label"], graph, stages, photos, save, "영상 생성")
        ) as events:
            async for ev in events:
                yield {"type": "done", **ev["item"]} if ev["type"] == "done" else ev
    finally:
        _running = False
