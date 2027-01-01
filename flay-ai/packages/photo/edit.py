"""지시형 사진 편집 — 사진과 지시문을 받아 편집 모델이 그 지시대로 새 사진을 그린다.

무엇을: 지시형 편집 모델은 확산 모델(잡음에서 시작해 여러 단계에 걸쳐 그림을 다듬어 가는 생성
모델)의 한 갈래로, 원본 사진을 참고 그림으로 함께 넣어 "배경을 바다로 바꿔 줘" 같은 지시를 따른다.
모델은 세 조각이다 — 그림을 그리는 본체, 지시문을 숫자로 바꾸는 텍스트 인코더, 그림과 본체가
다루는 압축 표현(latent) 사이를 오가는 VAE.

어떻게: 모델은 ComfyUI(이런 모델을 노드 그래프로 실행하는 별도 프로그램)가 돌린다. 여기서는
모델 계열마다 노드 그래프를 만들어 넘기고 진행 상황을 받아 온다. 편집 모델 하나가 GPU 메모리를
거의 다 쓴다. ComfyUI 는 첫 편집 때 띄우고 편집이 끝나도 켜 둔다 — 이어지는 편집은 기동을 건너뛰고,
같은 모델이면 적재도 건너뛴다(모델을 바꾸면 ComfyUI 가 앞 모델을 내리고 새 모델을 올린다). 그 대신
켜져 있는 동안 GPU 메모리를 쥐고 있으므로 stop_engine 으로 끌 수 있게 한다(화면의 끄기 버튼, 다른 GPU
잡이 시작될 때, 서버가 뜨고 내려갈 때). 편집이 실패하거나 도중에 그만두면 프로그램을 꺼서 끝낸다 —
다음 편집이 새로 띄운다.

결과는 저장 폴더(photo.edit.save_dir)에 `원본이름_s시드.png` 로 자동 저장한다 — 화면은
내려받지 않고 그 파일을 쓴다.
결과마다 저장 폴더 아래 info 의 같은 이름 .json 에 만든 정보(모델·쓴 값·시드·지시문·LoRA·원본)를 적고,
원본 사진은 저장 폴더 아래 sources 에 내용 해시 이름으로 둔다 — 같은 사진으로 여러 번 편집해도 원본은 한 벌이다.
사진 합성 화면이 화면 상태(merge)와 배경·대상 원본·오려 낸 대상(merge_files)을 함께 주면 만든 정보의 merge 에
상태를 그대로 적고, 그 사진들도 sources 에 두어 이름을 적는다 — 갤러리에서 합성 화면을 되살리는 데 쓴다.
사진을 두 장 넣으면(사진 합성 — 첫째는 배경, 둘째는 넣을 인물) 둘 다 참고 그림으로 넘기고 결과의 크기는 첫째를 따른다.
갤러리에서 고른 결과는 만든 정보와 함께 저장 폴더 아래 favorite 폴더로 옮긴다.

모델마다 LoRA(본체에 덧붙이는 작은 보정 가중치 파일 — 화풍·인물·질감 같은 특정 성향을 더한다)를
골라 붙일 수 있다. 붙일 수 있는 파일은 ComfyUI 의 models/loras 폴더에 있는 것이고, 모델별로 고른
목록과 세기는 photo.edit.loras_file 에 적어 두어 그 모델로 편집할 때마다 적용한다. 요청이 목록을
따로 주면(사진 합성) 그 요청에서만 적어 둔 목록 대신 그것을 쓴다.

설정: config.yaml 의 photo.edit (ComfyUI 위치·포트, 저장 폴더, 고를 수 있는 모델과 모델별 파일·단계 수).
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import logging
import os
import random
import re
import shutil
import subprocess
import time
import uuid
from collections.abc import AsyncGenerator, Callable, Iterator, Mapping
from contextlib import aclosing, contextmanager
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
import psutil
from PIL import Image, ImageOps
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

from packages.jsonfile import write_json_atomic
from packages.settings import load_config, repo_path

log = logging.getLogger(__name__)

MAX_PROMPT = 2000  # 지시문 글자 수 상한
# 줄이 이 글자로 끝나면 마침표를 붙이지 않는다 — 문장이 이미 끝났거나(. ! ?) 다음 줄로 이어진다(, : ;)
_LINE_ENDS = ".!?,:;。！？"
# 본체·텍스트 인코더·VAE·LoRA 파일이 놓이는 ComfyUI models 아래 폴더 — 모델 설정의 키 -> 폴더
_FOLDERS = {
    "unet": "diffusion_models",
    "clip": "text_encoders",
    "vae": "vae",
    "lora": "loras",
}
# 진행 단계 이름 — 그래프의 노드가 실행되기 시작할 때 그 노드에 붙여 둔 단계를 화면에 알린다
_ENGINE, _LOAD, _READ, _DRAW, _FINISH = (
    "편집 엔진 켜는 중",
    "모델 올리는 중",
    "지시문 읽는 중",
    "그리는 중",
    "마무리 중",
)
_PING_SEC = 10  # 이 시간 동안 소식이 없으면 연결 유지용 이벤트를 낸다
# 요청마다 바꿀 수 있는 값 — 이름 -> (최솟값, 최댓값, 화면 입력 간격)
#   steps: 그리는 단계 수 / cfg: 지시문 쪽으로 끌어당기는 세기(1 보다 크면 단계마다 두 번 계산)
#   guidance: 지시문을 따르는 강도 / megapixels: 편집 크기(백만 화소 — 클수록 GPU 메모리를 더 쓴다)
_TUNABLE: dict[str, tuple[float, float, float]] = {
    "steps": (1, 100, 1),
    "cfg": (1.0, 10.0, 0.1),
    "guidance": (0.0, 10.0, 0.1),
    "megapixels": (0.25, 1.5, 0.05),
}
# 계열별 guidance 기본값(공식 워크플로 값) — 이 계열만 그래프에 guidance 가 있다
_GUIDANCE = {"longcat": 4.5}
_MULTI = ("flux2", "qwen")  # 참고 그림을 여러 장 받는 계열 — 사진 두 장을 합칠 수 있다
MAX_LORAS = 10  # 모델 하나에 붙일 수 있는 LoRA 수
LORA_STRENGTH = (0.0, 2.0, 0.05)  # LoRA 세기 — (최솟값, 최댓값, 화면 입력 간격). 1 이 만든 그대로
_HASH_SIDE = 16  # 지각 해시(dHash) 한 변 — 16x16 = 256비트
# 같은 묶음으로 보는 해밍 거리 문턱 — 256비트의 20%. 실제 결과 459장으로 재 보니 0.20 에서는 같은 그림의
# 다시 만들기·미세한 변형만 묶이고, 0.25 부터는 서로 다른 원본이 사슬처럼 이어져 한 덩어리가 된다
_SIMILAR_DISTANCE = 51

_running = False  # 편집은 한 번에 하나만(GPU 메모리)
_held = False  # 그래프를 여러 번 나눠 돌리는 일이 엔진을 잡아 두었는지(hold)
_engine: subprocess.Popen | None = (
    None  # 켜 둔 ComfyUI — 편집이 끝나도 끄지 않고 다음 편집에 다시 쓴다
)
_engine_log: Any = None  # 그 ComfyUI 의 실행 기록 파일(comfy.log)
_engine_model: str | None = None  # 켜 둔 ComfyUI 가 마지막으로 돌린 모델 — 그 모델이 GPU 에 올라가 있다
# 결과 경로 -> (결과·정보 파일의 수정 시각과 크기, 만든 정보, 정보를 읽었는지) — 바뀌지 않은 결과를 다시 읽지 않는다(_result_info)
_info_cache: dict[Path, tuple[tuple[Any, ...], dict[str, Any], bool]] = {}


class EditError(Exception):
    """편집을 할 수 없음 — 사용자에게 그대로 보여 줄 메시지를 담는다."""


def edit_config() -> dict[str, Any]:
    """지시형 편집 설정(`photo.edit`)."""
    return load_config()["photo"]["edit"]


def running() -> bool:
    """편집이 돌고 있는지 — GPU 를 쓰는 다른 요청이 이 동안 기다리게 하는 데 쓴다."""
    return _running or _held


@contextmanager
def hold() -> Iterator[None]:
    """그래프를 여러 번 나눠 돌리는 동안 엔진을 잡아 둔다 — 그 사이사이에도 running() 이 참이라 다른 편집이 끼어들지 않는다."""
    global _held
    _held = True
    try:
        yield
    finally:
        _held = False


def engine_on() -> bool:
    """편집 엔진(ComfyUI)이 켜져 있는지 — 켜져 있으면 GPU 메모리를 쥐고 있다."""
    return _engine is not None and _engine.poll() is None


def engine_info() -> dict[str, Any]:
    """편집 엔진의 지금 상태 — 관리자 화면의 "GPU 모델" 칸이 보여 준다.

    Returns:
        on: 엔진이 켜져 있는지, running: 편집이 도는 중인지,
        model: 마지막으로 돌린 모델 이름(GPU 에 올라가 있는 모델 — 꺼져 있으면 None),
        pid: 엔진 프로세스 번호(꺼져 있으면 None).
    """
    on = engine_on()
    return {
        "on": on,
        "running": running(),
        "model": _engine_model if on else None,
        "pid": _engine.pid if on and _engine else None,
    }


def _kill_engine() -> None:
    """켜 둔 편집 엔진을 끄고, 편집 포트에 남은 프로그램(서버가 도중에 죽어 남은 엔진)도 정리한다."""
    global _engine, _engine_log, _engine_model
    _engine_model = None
    if _engine is not None and _engine.poll() is None:
        _engine.kill()
        _engine.wait()
    _engine = None
    if _engine_log is not None:
        _engine_log.close()
        _engine_log = None
    _kill_port(int(edit_config()["comfy_port"]))


def stop_engine() -> None:
    """편집 엔진을 꺼서 GPU 메모리를 돌려준다. 꺼져 있으면 아무 일도 하지 않는다.

    Raises:
        EditError: 편집이 돌고 있을 때(먼저 그 편집을 그만둬야 한다).
    """
    if running():
        raise EditError("편집이 도는 중에는 엔진을 끌 수 없습니다 — 먼저 중지하세요")
    _kill_engine()


def save_dir() -> Path:
    """결과를 자동 저장하는 폴더(`photo.edit.save_dir`)의 절대 경로."""
    return repo_path(edit_config()["save_dir"])


def source_dir() -> Path:
    """편집에 쓴 원본 사진을 두는 폴더 — 저장 폴더 아래 `sources`."""
    return save_dir() / "sources"


def favorite_dir() -> Path:
    """마음에 들어 따로 모은 결과를 두는 폴더 — 저장 폴더 아래 `favorite`(저장 폴더와 같은 구조)."""
    return save_dir() / "favorite"


def save_source(data: bytes, fmt: str) -> str:
    """원본 사진을 원본 폴더에 둔다 — 내용이 같은 사진이 이미 있으면 다시 쓰지 않는다.

    파일 이름은 내용의 SHA-256 해시 앞 16자리 + 형식 확장자라, 같은 사진은 늘 같은 이름이 된다.

    Args:
        data: 원본 사진 파일 내용(올린 그대로).
        fmt: 사진 형식 이름(png·jpeg·webp 등) — 확장자로 쓴다.

    Returns:
        원본 폴더 안의 파일 이름.
    """
    name = f"{hashlib.sha256(data).hexdigest()[:16]}.{fmt}"
    path = source_dir() / name
    if not path.is_file():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return name


def info_path(path: Path) -> Path:
    """결과의 만든 정보 파일 경로 — 결과가 있는 폴더(저장 폴더·favorite) 아래 `info` 의 같은 이름 `.json`.

    Args:
        path: 결과 PNG 파일 경로.
    """
    return path.parent / "info" / f"{path.stem}.json"


def source_stem(source: str) -> str:
    """원본 사진 이름을 결과 파일 이름의 앞부분으로 다듬는다.

    Args:
        source: 원본 사진 파일 이름(확장자·폴더는 떼고 쓴다).

    Returns:
        파일 이름에 못 쓰는 글자를 바꾸고 앞서 붙인 시드(와 겹침 번호)를 뗀 이름. 남는 것이 없으면 "photo".
    """
    stem = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", Path(source).stem)
    return re.sub(r"_s\d+(-\d+)?$", "", stem).strip(" .")[:120] or "photo"


def save_result(png: bytes, source: str, seed: int, info: dict[str, Any]) -> str:
    """편집 결과와 그 결과를 만든 정보를 저장 폴더에 쓴다.

    파일 이름은 `원본이름_s시드.png`. 앞서 만든 결과(`이름_s시드`)를 원본으로 썼으면 이름은 그대로 두고
    시드만 바꾼다. 같은 원본을 같은 시드로 또 만들어 이름이 겹치면(favorite 로 옮겨 둔 것 포함) 끝에
    `-2`, `-3` … 을 붙여 덮어쓰지 않는다.

    Args:
        png: 결과 PNG 파일 내용.
        source: 원본 사진 파일 이름(확장자·폴더는 떼고 쓴다).
        seed: 그 결과를 만든 잡음 시드.
        info: 만든 정보 — info_path 의 `.json` 에 적는다(list_results 가 읽는다).

    Returns:
        저장한 파일 이름(폴더 없이).
    """
    folder = save_dir()
    folder.mkdir(parents=True, exist_ok=True)
    base = f"{source_stem(source)}_s{seed}"
    name, n = f"{base}.png", 1
    while (folder / name).exists() or (favorite_dir() / name).exists():
        n += 1
        name = f"{base}-{n}.png"
    (folder / name).write_bytes(png)
    write_json_atomic(info_path(folder / name), info, indent=2)
    return name


def result_path(name: str) -> Path:
    """저장 폴더의 결과 파일 경로 — 저장 폴더와 favorite 에서 그 이름의 파일을 찾는다.

    save_result 가 두 폴더를 함께 보고 이름을 정해 겹치지 않으므로 이름만으로 찾는다.

    Args:
        name: 파일 이름 — 폴더 없이 `.png` 로 끝나는 이름만 받는다.

    Raises:
        EditError: 이름이 파일 이름 꼴이 아니거나 그런 파일이 없을 때.
    """
    if not re.fullmatch(r'[^\\/:*?"<>|\x00-\x1f]+\.png', name):
        raise EditError("결과 파일 이름이 아닙니다")
    for folder in (save_dir(), favorite_dir()):
        if (folder / name).is_file():
            return folder / name
    raise EditError("그런 결과 파일이 없습니다")


def source_path(name: str) -> Path:
    """원본 폴더의 원본 사진 경로.

    Args:
        name: save_source 가 붙인 파일 이름(해시 16자리.확장자)만 받는다.

    Raises:
        EditError: 이름이 그 꼴이 아니거나 그런 파일이 없을 때.
    """
    if not re.fullmatch(r"[0-9a-f]{16}\.[a-z0-9]+", name):
        raise EditError("원본 파일 이름이 아닙니다")
    path = source_dir() / name
    if not path.is_file():
        raise EditError("그런 원본 파일이 없습니다")
    return path


def _result_info(path: Path, stat: os.stat_result) -> tuple[dict[str, Any], bool]:
    """결과 하나의 만든 정보 — 정보가 없거나 읽히지 않으면 그림 머리에서 읽은 크기만 든다.

    결과와 정보 파일의 수정 시각·크기가 그대로면 앞서 읽은 것을 돌려준다(돌려받은 값은 고치지 않는다).

    Args:
        path: 결과 PNG 파일 경로.
        stat: 그 파일의 stat.

    Returns:
        (만든 정보, 정보 파일이 있는데 읽지 못했으면 False).
    """
    side = info_path(path)
    try:
        side_stat = side.stat()
        side_key = (side_stat.st_mtime_ns, side_stat.st_size)
    except FileNotFoundError:
        side_key = None
    key = (stat.st_mtime_ns, stat.st_size, side_key)
    hit = _info_cache.get(path)
    if hit and hit[0] == key:
        return hit[1], hit[2]
    info: dict[str, Any] = {}
    readable = keep = True  # keep — 잠깐 잠긴 것일 수 있는 읽기 실패(OSError)는 기억하지 않는다
    if side_key:
        try:
            info = json.loads(side.read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            log.warning("결과 정보 파일을 읽지 못했습니다(%s): %s", side, e)
            readable, keep = False, isinstance(e, ValueError)
    if "width" not in info:
        # 만든 정보가 없으면 그림 머리만 읽어 크기를 채운다 — 깨진 파일 하나가 목록 전체를 막지 않게 한다
        try:
            with Image.open(path) as im:
                info["width"], info["height"] = im.size
        except OSError:
            keep = False
    if keep:
        _info_cache[path] = (key, info, readable)
    return info, readable


def list_results(
    limit: int | None = None, after: str = "", origin: str = ""
) -> list[dict[str, Any]]:
    """저장 폴더의 결과(favorite 로 옮겨 둔 것 포함) — 갤러리 화면은 전부를, 지시 편집 화면은 나눠서 받는다.

    Args:
        limit: 이만큼만 돌려준다. None 이면 전부.
        after: 이 파일 이름의 결과 다음(더 오래된 것)부터 돌려준다. 빈 문자열이면 가장 최근 것부터.
            그런 이름의 결과가 없으면 빈 목록.
        origin: "edit" 면 지시 편집으로 만든 결과(만든 정보가 있고 merge·source2 가 없다)만, "merge" 면
            사진 합성으로 만든 결과만. 빈 문자열이면 가리지 않는다.

    Returns:
        최근에 만든 것부터 [{file, created(만든 때, ISO), favorite(favorite 폴더에 있는지), bytes(파일 크기), ...만든 정보}]. 만든 정보는 edit() 가 적은 것
        (model·label·change·keep·seed·options·lora·loras·source·source_name·width·height·seconds, 사진 두 장이면
        source2·source2_name, 사진 합성 화면이 보냈으면 merge — 화면 상태와 bg·bg_name·target·target_name·cut)이고,
        정보 파일이 없거나 읽히지 않는 결과는 file·created·favorite·bytes 와 그림에서 읽은 width·height 만 든다(그림으로 읽히지 않으면 크기 없이).
    """
    paths = [*save_dir().glob("*.png"), *favorite_dir().glob("*.png")]
    for gone in set(_info_cache).difference(paths):
        _info_cache.pop(gone, None)
    files = [(p, p.stat()) for p in paths]
    files.sort(key=lambda f: f[1].st_mtime, reverse=True)
    if after:
        names = [p.name for p, _ in files]
        files = files[names.index(after) + 1 :] if after in names else []
    favorites = favorite_dir()
    out: list[dict[str, Any]] = []
    for path, stat in files:
        if limit is not None and len(out) >= limit:
            break
        info, _ = _result_info(path, stat)
        if origin:
            merged = info.get("merge") or info.get("source2")
            if origin != ("merge" if merged else "edit" if info.get("model") else ""):
                continue
        made = datetime.fromtimestamp(stat.st_mtime).isoformat(timespec="seconds")
        out.append(
            {
                **info,
                "file": path.name,
                "created": made,
                "favorite": path.parent == favorites,
                "bytes": stat.st_size,
            }
        )
    return out


def used_changes() -> list[str]:
    """지시 편집으로 만든 결과들의 지시문(바꿀 것) — 화면이 이전에 쓴 지시문을 고르는 목록에 쓴다.

    Returns:
        최근에 만든 결과의 것부터, 같은 글은 한 번만. 바꿀 것 없이 만든 결과는 빠진다.
    """
    texts = (r.get("change", "") for r in list_results(origin="edit"))
    return list(dict.fromkeys(text for text in texts if text))


def _dhash(path: Path) -> int:
    """그림 하나의 지각 해시(dHash) — 비슷한 그림은 비트가 비슷하다.

    그림을 흑백 17x16 으로 줄여, 각 행에서 오른쪽 화소가 왼쪽보다 밝으면 1 인 256비트를 만든다.

    Args:
        path: 그림 파일 경로.

    Returns:
        256비트 정수.

    Raises:
        OSError: 그림으로 열리지 않을 때.
    """
    with Image.open(path) as im:
        small = im.convert("L").resize((_HASH_SIDE + 1, _HASH_SIDE), Image.Resampling.BILINEAR)
    px = small.tobytes()  # 흑백이라 화소 하나가 한 바이트
    bits = 0
    for y in range(_HASH_SIDE):
        row = y * (_HASH_SIDE + 1)
        for x in range(_HASH_SIDE):
            bits = (bits << 1) | (px[row + x + 1] > px[row + x])
    return bits


def similar_groups() -> list[list[str]]:
    """저장 폴더·favorite 의 결과 중 거의 같은 그림끼리 묶는다 — 갤러리의 "비슷한 그림 묶어 보기"가 쓴다.

    AI 모델 없이 지각 해시(dHash 256비트)의 해밍 거리가 문턱(`_SIMILAR_DISTANCE`) 이하인 쌍을 union-find 로
    이어 묶는다(단일 연결). 해시 계산은 PNG 한 장에 약 20ms 라 `save_dir()/hashes.json`
    (`{파일이름: {bytes, hash(16진수)}}`)에 캐시하고, 파일 크기가 달라졌거나 캐시에 없는 것만 다시 계산한다.
    지금 폴더에 없는 이름은 캐시에서 뺀다. 그림으로 열리지 않는 파일은 묶음에도 캐시에도 넣지 않는다.

    Returns:
        두 장 이상인 묶음의 파일 이름 목록 — 묶음 안은 사전순, 묶음끼리는 첫 이름의 사전순.
    """
    cache_file = save_dir() / "hashes.json"
    try:
        old: dict[str, Any] = json.loads(cache_file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        old = {}

    # 해시 확보 — 캐시에서 쓰거나 새로 계산
    cache: dict[str, Any] = {}
    hashes: dict[str, int] = {}
    for path in [*save_dir().glob("*.png"), *favorite_dir().glob("*.png")]:
        size = path.stat().st_size
        hit = old.get(path.name)
        if isinstance(hit, dict) and hit.get("bytes") == size and isinstance(hit.get("hash"), str):
            value = int(hit["hash"], 16)
        else:
            try:
                value = _dhash(path)
            except OSError:
                continue
        hashes[path.name] = value
        cache[path.name] = {"bytes": size, "hash": f"{value:x}"}
    if cache != old:
        write_json_atomic(cache_file, cache)

    # 묶기 — 문턱 이하인 쌍을 union-find 로 잇는다
    names = sorted(hashes)
    parent = {n: n for n in names}

    def find(n: str) -> str:
        while parent[n] != n:
            parent[n] = parent[parent[n]]
            n = parent[n]
        return n

    for i, a in enumerate(names):
        for b in names[i + 1 :]:
            if (hashes[a] ^ hashes[b]).bit_count() <= _SIMILAR_DISTANCE:
                parent[find(b)] = find(a)
    groups: dict[str, list[str]] = {}
    for n in names:
        groups.setdefault(find(n), []).append(n)
    return sorted((g for g in groups.values() if len(g) > 1), key=lambda g: g[0])


def set_favorite(name: str, on: bool) -> None:
    """결과를 favorite 폴더로 옮기거나 저장 폴더로 되돌린다 — 만든 정보 파일도 함께 옮긴다.

    Args:
        name: 결과 파일 이름 — 폴더 없이 `.png` 로 끝나는 이름만 받는다.
        on: True 면 favorite 폴더로, False 면 저장 폴더로. 이미 그 상태면 그대로 둔다.

    Raises:
        EditError: 이름이 파일 이름 꼴이 아니거나 그런 파일이 없을 때.
    """
    path = result_path(name)
    if (path.parent == favorite_dir()) == on:
        return
    target = (favorite_dir() if on else save_dir()) / name
    info_path(target).parent.mkdir(parents=True, exist_ok=True)
    path.rename(target)
    if info_path(path).is_file():
        info_path(path).rename(info_path(target))


def _source_refs(info: dict[str, Any]) -> set[str]:
    """만든 정보가 쓰는 원본 파일 이름 — source·source2 와 merge 의 bg·target·cut."""
    merge = info.get("merge") or {}
    keys = [info.get("source"), info.get("source2")]
    keys += [merge.get(k) for k in ("bg", "target", "cut")]
    return {k for k in keys if k}


def merge_info(
    merge: dict[str, Any],
    files: dict[str, tuple[bytes, str]],
    formats: dict[str, str],
) -> dict[str, Any]:
    """사진 합성 화면의 상태에 원본 이름을 붙여 만든 정보의 merge 를 만든다 — 원본은 sources 에 둔다.

    Args:
        merge: 화면이 보낸 상태 객체(해석하지 않고 그대로 둔다).
        files: 화면이 보낸 사진 {bg|target|cut: (파일 내용, 올린 파일 이름)} — 없는 것은 키도 없다.
        formats: files 의 키마다 사진 형식 이름(png·jpeg 등) — save_source 의 확장자.

    Returns:
        merge 의 내용 + 있는 사진마다 bg·target·cut(sources 의 파일 이름)과 bg_name·target_name(올린 이름).
        받은 객체에 같은 이름의 키가 있으면 서버 값이 이기고, 사진이 없는데 있는 키는 뺀다.
    """
    reserved = ("bg", "bg_name", "target", "target_name", "cut")
    out = {k: v for k, v in merge.items() if k not in reserved}
    for key, (data, filename) in files.items():
        out[key] = save_source(data, formats[key])
        if key != "cut":
            out[f"{key}_name"] = filename
    return out


def delete_result(name: str) -> None:
    """저장 폴더의 결과 파일 하나를 지운다(되돌릴 수 없다).

    만든 정보 파일도 함께 지우고, 그 결과의 원본(둘째 사진·합성 원본 포함)을 쓰는 다른 결과가 없으면 원본도 지운다.
    정보를 읽지 못하는 다른 결과가 있으면 그것이 무엇을 쓰는지 알 수 없으므로 원본을 지우지 않는다.

    Args:
        name: 지울 파일 이름 — 폴더 없이 `.png` 로 끝나는 이름만 받는다.

    Raises:
        EditError: 이름이 파일 이름 꼴이 아니거나 그런 파일이 없을 때.
    """
    path = result_path(name)
    side = info_path(path)
    info, _ = _result_info(path, path.stat())
    path.unlink()
    if not side.is_file():
        return
    side.unlink()
    rest = [_result_info(p, p.stat()) for d in (save_dir(), favorite_dir()) for p in d.glob("*.png")]
    used = {s for r, _ in rest for s in _source_refs(r)}
    unused = _source_refs(info) - used
    if unused and not all(readable for _, readable in rest):
        log.warning("읽지 못한 결과 정보가 있어 원본을 지우지 않습니다: %s", ", ".join(unused))
        return
    for source in unused:
        (source_dir() / source).unlink(missing_ok=True)


def prompts_file() -> Path:
    """저장한 지시문 목록 파일(`photo.edit.prompts_file`)의 절대 경로."""
    return repo_path(edit_config()["prompts_file"])


def load_prompts() -> list[dict[str, str]]:
    """제목을 붙여 저장한 지시문 목록을 읽는다.

    Returns:
        `{title, change, keep}` 목록(저장한 순서). 파일이 없으면 빈 목록.
    """
    path = prompts_file()
    if not path.is_file():
        return []
    return json.loads(path.read_text(encoding="utf-8"))


def save_prompts(prompts: list[dict[str, str]]) -> None:
    """저장한 지시문 목록을 통째로 바꿔 쓴다.

    Args:
        prompts: `{title, change, keep}` 목록 — 화면이 더하고 고치고 뺀 결과 전체.
    """
    write_json_atomic(prompts_file(), prompts, indent=2)


def loras_file() -> Path:
    """모델별로 붙인 LoRA 목록 파일(`photo.edit.loras_file`)의 절대 경로."""
    return repo_path(edit_config()["loras_file"])


def lora_dir() -> Path:
    """LoRA 파일을 두는 폴더 — ComfyUI 의 models/loras. 여기에 파일을 넣으면 붙일 수 있다."""
    return Path(edit_config()["comfy_dir"]) / "ComfyUI" / "models" / _FOLDERS["lora"]


def lora_files() -> list[str]:
    """붙일 수 있는 LoRA 파일 — ComfyUI models/loras 폴더(하위 폴더 포함)의 .safetensors.

    Returns:
        loras 폴더 기준 상대 경로 목록(이름순). ComfyUI 가 LoRA 를 가리키는 이름과 같다.
    """
    root = lora_dir()
    if not root.is_dir():
        return []
    return sorted(str(p.relative_to(root)) for p in root.rglob("*.safetensors"))


def lora_catalog() -> list[dict[str, Any]]:
    """붙일 수 있는 LoRA 파일과 설정(`photo.edit.loras`)에 적어 둔 설명 — 화면의 LoRA 칸이 쓴다.

    Returns:
        [{name, tag, note, models, strength, prompt}] — name 은 lora_files() 의 이름, tag 는 기능을 한 단어로
        적은 이름(없으면 빈 문자열), note 는 용도(없으면 빈 문자열),
        models 는 이 LoRA 를 쓸 수 있는 모델 이름 목록(None = 가리지 않음), strength 는 붙일 때의 세기,
        prompt 는 사진 합성 화면에서 이 LoRA 를 켜면 지시문 끝에 붙일 문장(없으면 빈 문자열).
        설정의 키는 폴더 구분을 / 로 적으므로 그렇게 바꿔 찾는다.
    """
    notes = edit_config().get("loras") or {}
    out: list[dict[str, Any]] = []
    for name in lora_files():
        info = notes.get(name.replace("\\", "/")) or {}
        out.append(
            {
                "name": name,
                "tag": info.get("tag", ""),
                "note": info.get("note", ""),
                "models": info.get("models"),
                "strength": float(info.get("strength", 1.0)),
                "prompt": info.get("prompt", ""),
            }
        )
    return out


def load_loras() -> dict[str, list[dict[str, Any]]]:
    """모델별로 붙인 LoRA 를 읽는다.

    Returns:
        {모델 이름: [{name(LoRA 파일), strength(세기)}, ...]}. 파일이 없으면 빈 dict.
    """
    path = loras_file()
    if not path.is_file():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def check_loras(loras: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """LoRA 목록을 검사해 `{name, strength}` 만 남긴 목록으로 돌려준다.

    Args:
        loras: `{name, strength}` 목록 — 적용 순서대로. name 은 lora_files() 에 있는 것만 받는다.

    Returns:
        검사를 통과한 목록(name 은 문자열, strength 는 실수).

    Raises:
        EditError: 없는 파일이거나, 같은 파일이 두 번 있거나, 수·세기가 범위를 벗어났을 때.
    """
    if len(loras) > MAX_LORAS:
        raise EditError(f"LoRA 는 모델마다 {MAX_LORAS}개까지 붙일 수 있습니다")
    files, low, high = lora_files(), LORA_STRENGTH[0], LORA_STRENGTH[1]
    cleaned: list[dict[str, Any]] = []
    for item in loras:
        name, strength = str(item["name"]), float(item["strength"])
        if name not in files:
            raise EditError(f"LoRA 폴더에 없는 파일입니다: {name}")
        if any(c["name"] == name for c in cleaned):
            raise EditError(f"같은 LoRA 가 두 번 들어 있습니다: {name}")
        if not low <= strength <= high:
            raise EditError(f"LoRA 세기는 {low:g}~{high:g} 사이여야 합니다")
        cleaned.append({"name": name, "strength": strength})
    return cleaned


def save_loras(model: str, loras: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """모델 하나에 붙일 LoRA 목록을 통째로 바꿔 쓴다(빈 목록이면 모두 뗀다).

    Args:
        model: 모델 이름(photo.edit.models 의 키).
        loras: `{name, strength}` 목록 — 적용 순서대로(check_loras 로 검사한다).

    Returns:
        저장한 목록.

    Raises:
        EditError: 없는 모델이거나 check_loras 의 검사를 통과하지 못했을 때.
    """
    if model not in edit_config()["models"]:
        raise EditError(f"그런 모델이 없습니다: {model}")
    cleaned = check_loras(loras)
    stored = load_loras()
    if cleaned:
        stored[model] = cleaned
    else:
        stored.pop(model, None)
    write_json_atomic(loras_file(), stored, indent=2)
    return cleaned


def tunables(model: dict[str, Any]) -> dict[str, float]:
    """이 모델에서 요청마다 바꿀 수 있는 값과 그 기본값 — 계열의 그래프에 실제로 쓰이는 것만 든다.

    Args:
        model: 모델 설정(photo.edit.models 의 한 항목).

    Returns:
        {값 이름: 기본값}. steps 는 모든 계열, cfg 는 longcat(나머지는 1 로 고정된 압축 학습 모델),
        guidance 는 longcat, megapixels 는 flux2·longcat(나머지는 모델이 크기를 정한다).
    """
    family = model["family"]
    out: dict[str, float] = {"steps": int(model["steps"])}
    if family == "longcat":
        out["cfg"] = float(model.get("cfg", 1.0))
    if family in _GUIDANCE:
        out["guidance"] = float(model.get("guidance", _GUIDANCE[family]))
    if family in ("flux2", "longcat"):
        out["megapixels"] = float(edit_config()["megapixels"])
    return out


def apply_options(
    model: dict[str, Any], options: dict[str, float] | None
) -> tuple[dict[str, Any], float]:
    """요청이 준 값으로 모델 설정을 덮어쓴다.

    Args:
        model: 모델 설정(photo.edit.models 의 한 항목).
        options: 바꿀 값 {값 이름: 값} — tunables() 가 내놓는 이름만 받는다. None 이면 설정 그대로.

    Returns:
        (값을 덮어쓴 모델 설정, 편집 크기(백만 화소)).

    Raises:
        EditError: 이 모델에서 바꿀 수 없는 값이거나 범위를 벗어났을 때.
    """
    allowed = tunables(model)
    merged = dict(model)
    megapixels = float(edit_config()["megapixels"])
    for key, value in (options or {}).items():
        if key not in allowed:
            raise EditError(f"이 모델에서는 {key} 값을 바꿀 수 없습니다")
        low, high, _ = _TUNABLE[key]
        if not low <= value <= high:
            raise EditError(f"{key} 값은 {low:g}~{high:g} 사이여야 합니다")
        if key == "megapixels":
            megapixels = float(value)
        else:
            merged[key] = int(value) if key == "steps" else float(value)
    return merged, megapixels


def list_models() -> list[dict[str, Any]]:
    """고를 수 있는 편집 모델 목록.

    Returns:
        [{name, label, note, ready, multi, params, lora, loras}] — ready 는 그 모델의 파일이 ComfyUI 모델
        폴더에 모두 있는지, multi 는 사진을 두 장 받을 수 있는지(사진 합성), params 는 요청마다 바꿀 수 있는 값 [{name, value(기본값), min, max, step}],
        lora 는 설정에 고정된 LoRA 파일(없으면 빈 문자열), loras 는 화면에서 붙인 LoRA
        [{name, strength}].
    """
    cfg = edit_config()
    added = load_loras()
    root = Path(cfg["comfy_dir"]) / "ComfyUI" / "models"
    return [
        {
            "name": name,
            "label": m["label"],
            "note": m.get("note", ""),
            "ready": all(
                (root / folder / m[key]).is_file() for key, folder in _FOLDERS.items() if key in m
            ),
            "multi": m["family"] in _MULTI,
            "params": [
                {"name": key, "value": value, "min": low, "max": high, "step": step}
                for key, value in tunables(m).items()
                for low, high, step in [_TUNABLE[key]]
            ],
            "lora": m.get("lora", ""),
            "loras": added.get(name, []),
        }
        for name, m in cfg["models"].items()
    ]


def build_graph(
    model: dict[str, Any],
    image: str,
    prompt: str,
    seed: int,
    megapixels: float,
    image2: str | None = None,
) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    """편집 한 건을 돌릴 ComfyUI 노드 그래프를 만든다.

    계열(family)마다 ComfyUI 가 함께 배포하는 공식 편집 워크플로의 구성과 값을 따른다.
    네 계열 모두 원본 사진을 참고 그림(reference latent)으로 넣고 지시문으로 새 그림을 그린다.

    Args:
        model: 모델 설정(photo.edit.models 의 한 항목) — family, unet, clip, vae, steps 와
            계열에 따라 lora, cfg, guidance, weight_dtype.
            loras 가 있으면([{name, strength}] — 화면에서 붙인 LoRA) 본체에 차례로 덧붙인다.
        image: ComfyUI 입력 폴더에 둔 원본 사진 파일 이름.
        prompt: 지시문.
        seed: 잡음 시드 — 같은 시드면 같은 결과가 나온다.
        megapixels: 편집할 크기(백만 화소). 원본을 이 넓이로 맞춰 넣고 결과도 그 크기로 나온다.
        image2: 함께 참고할 둘째 사진 파일 이름(사진 합성의 인물 사진). 없으면 한 장만 쓴다.
            지시문에서는 원본을 첫째, 이 사진을 둘째 그림으로 가리킨다. 결과의 크기는 원본을 따른다.

    Returns:
        (그래프 {노드 id: {class_type, inputs}}, {노드 id: 진행 단계 이름}).

    Raises:
        EditError: 모르는 계열이거나, 사진을 한 장만 받는 계열에 둘째 사진을 주었을 때.
    """
    nodes: dict[str, dict[str, Any]] = {}
    stages: dict[str, str] = {}

    def add(class_type: str, stage: str, **inputs: Any) -> list[Any]:
        """노드를 더하고 그 첫 출력을 가리키는 연결 [노드 id, 0] 을 돌려준다."""
        node_id = str(len(nodes) + 1)
        nodes[node_id] = {"class_type": class_type, "inputs": inputs}
        stages[node_id] = stage
        return [node_id, 0]

    family, steps, cfg = model["family"], int(model["steps"]), float(model.get("cfg", 1.0))
    if family not in ("flux2", "qwen", "longcat"):
        raise EditError(f"알 수 없는 모델 계열입니다: {family}")
    if image2 and family not in _MULTI:
        raise EditError("이 모델은 사진을 한 장만 받습니다 — 두 장을 합치려면 다른 모델을 고르세요")

    # 모델 적재 — GGUF(양자화 파일)는 전용 노드로 읽는다
    if model["unet"].endswith(".gguf"):
        net = add("UnetLoaderGGUF", _LOAD, unet_name=model["unet"])
    else:
        dtype = model.get("weight_dtype", "default")
        net = add("UNETLoader", _LOAD, unet_name=model["unet"], weight_dtype=dtype)
    # 화면에서 붙인 LoRA — 본체의 가중치에 세기만큼 보정값을 더한다(텍스트 인코더는 건드리지 않는다)
    for lora in model.get("loras") or []:
        net = add(
            "LoraLoaderModelOnly",
            _LOAD,
            model=net,
            lora_name=lora["name"],
            strength_model=float(lora["strength"]),
        )
    vae = add("VAELoader", _LOAD, vae_name=model["vae"])
    clip_type = {"flux2": "flux2", "qwen": "qwen_image", "longcat": "longcat_image"}[family]
    clip = add("CLIPLoader", _LOAD, clip_name=model["clip"], type=clip_type)

    # 원본 사진 — 모델이 다루는 크기로 맞춘다
    photo = add("LoadImage", _LOAD, image=image)
    if family == "qwen":
        photo = add("FluxKontextImageScale", _LOAD, image=photo)
    else:
        photo = add(
            "ImageScaleToTotalPixels",
            _LOAD,
            image=photo,
            upscale_method="lanczos",
            megapixels=megapixels,
            resolution_steps=16,
        )
    latent = add("VAEEncode", _READ, pixels=photo, vae=vae)
    photo2 = add("LoadImage", _LOAD, image=image2) if image2 else None

    if family == "flux2":
        text = add("CLIPTextEncode", _READ, text=prompt, clip=clip)
        empty = add("ConditioningZeroOut", _READ, conditioning=text)
        positive = add("ReferenceLatent", _READ, conditioning=text, latent=latent)
        negative = add("ReferenceLatent", _READ, conditioning=empty, latent=latent)
        if photo2:
            # 둘째 사진도 같은 넓이로 맞춰 참고 그림으로 이어 붙인다(이 계열은 참고 그림을 차례로 잇는다)
            photo2 = add(
                "ImageScaleToTotalPixels",
                _LOAD,
                image=photo2,
                upscale_method="lanczos",
                megapixels=megapixels,
                resolution_steps=16,
            )
            latent2 = add("VAEEncode", _READ, pixels=photo2, vae=vae)
            positive = add("ReferenceLatent", _READ, conditioning=positive, latent=latent2)
            negative = add("ReferenceLatent", _READ, conditioning=negative, latent=latent2)
        width = add("GetImageSize", _READ, image=photo)
        height = [width[0], 1]
        out = add(
            "SamplerCustomAdvanced",
            _DRAW,
            noise=add("RandomNoise", _READ, noise_seed=seed),
            guider=add(
                "CFGGuider", _READ, model=net, positive=positive, negative=negative, cfg=cfg
            ),
            sampler=add("KSamplerSelect", _READ, sampler_name="euler"),
            sigmas=add("Flux2Scheduler", _READ, steps=steps, width=width, height=height),
            latent_image=add(
                "EmptyFlux2LatentImage", _READ, width=width, height=height, batch_size=1
            ),
        )
    else:
        if family == "qwen":
            net = add("ModelSamplingAuraFlow", _LOAD, model=net, shift=3.1)
            net = add("CFGNorm", _LOAD, model=net, strength=1.0)
            if model.get("lora"):
                # 단계 수를 줄여 주는 LoRA(본체에 덧붙이는 작은 보정 가중치)
                net = add(
                    "LoraLoaderModelOnly",
                    _LOAD,
                    model=net,
                    lora_name=model["lora"],
                    strength_model=1.0,
                )
            method = "index_timestep_zero"
            # 둘째 사진은 인코더가 스스로 크기를 맞춰 참고 그림으로 더한다(지시문에서는 Picture 2)
            second = {"image2": photo2} if photo2 else {}
            positive, negative = (
                add(
                    "FluxKontextMultiReferenceLatentMethod",
                    _READ,
                    conditioning=add(
                        "TextEncodeQwenImageEditPlus",
                        _READ,
                        clip=clip,
                        vae=vae,
                        image1=photo,
                        prompt=p,
                        **second,
                    ),
                    reference_latents_method=method,
                )
                for p in (prompt, "")
            )
        else:  # longcat
            positive, negative = (
                add(
                    "FluxKontextMultiReferenceLatentMethod",
                    _READ,
                    conditioning=add(
                        "FluxGuidance",
                        _READ,
                        conditioning=add(
                            "TextEncodeQwenImageEdit",
                            _READ,
                            clip=clip,
                            vae=vae,
                            image=photo,
                            prompt=p,
                        ),
                        guidance=model.get("guidance", _GUIDANCE[family]),
                    ),
                    reference_latents_method="index",
                )
                for p in (prompt, "")
            )
        out = add(
            "KSampler",
            _DRAW,
            model=net,
            seed=seed,
            steps=steps,
            cfg=cfg,
            sampler_name="euler",
            scheduler="simple",
            positive=positive,
            negative=negative,
            latent_image=latent,
            denoise=1.0,
        )

    add(
        "SaveImage",
        _FINISH,
        images=add("VAEDecode", _FINISH, samples=out, vae=vae),
        filename_prefix="edit",
    )
    return nodes, stages


def _kill_port(port: int) -> None:
    """편집 전용 포트를 쥐고 있는 프로그램을 끝낸다 — API 가 도중에 죽어 남은 ComfyUI 정리."""
    for conn in psutil.net_connections("tcp"):
        if (
            conn.laddr
            and conn.laddr.port == port
            and conn.status == psutil.CONN_LISTEN
            and conn.pid
        ):
            log.warning("killing leftover process %s on edit port %s", conn.pid, port)
            try:
                psutil.Process(conn.pid).kill()
            except psutil.Error:
                pass


def close_lines(text: str) -> str:
    """지시문의 줄마다 문장이 끝나게 마침표를 붙인다.

    줄바꿈만으로 지시를 나누면 모델이 앞뒤 줄을 한 문장으로 이어 읽을 수 있고, 바꿀 것의 마지막 줄은
    지킬 것과 공백 한 칸으로 붙는다 — 줄 끝을 마침표로 닫아 지시 하나하나가 따로 읽히게 한다.

    Args:
        text: 지시문(여러 줄일 수 있다).

    Returns:
        문장 부호 없이 끝나는 줄에 마침표를 붙인 지시문. 빈 줄과 이미 문장 부호(. ! ? , : ;)로 끝나는
        줄은 그대로다 — 닫는 따옴표·괄호 앞의 부호도 본다.
    """
    lines = []
    for line in text.splitlines():
        line = line.rstrip()
        tail = line.rstrip("\"')]”’")
        lines.append(line + "." if tail and tail[-1] not in _LINE_ENDS else line)
    return "\n".join(lines)


@dataclass
class _Job:
    """검사를 마친 편집 한 건 — `_prepare` 가 만들고 `edit`·`_save_edit` 가 쓴다."""

    name: str  # 모델 이름
    model: dict[str, Any]  # 요청 값과 LoRA 를 반영한 모델 설정
    megapixels: float
    change: str  # 바꿀 것(받은 그대로)
    keep: str  # 지킬 것(받은 그대로)
    seed: int
    source: Image.Image  # 방향을 바로잡은 원본
    source_format: str
    second: Image.Image | None
    second_format: str
    merge_formats: dict[str, str]
    graph: dict[str, dict[str, Any]]
    stages: dict[str, str]


def _prepare(
    data: bytes,
    prompt: str,
    name: str,
    seed: int | None,
    options: dict[str, float] | None,
    keep: str,
    data2: bytes | None,
    loras: list[dict[str, Any]] | None,
    merge_files: dict[str, tuple[bytes, str]] | None,
) -> _Job:
    """편집 입력을 검사하고 실행할 그래프까지 만든다 — 엔진과 파일은 건드리지 않는다.

    Args:
        인자는 `edit` 와 같다. merge_files 는 merge 가 없으면 None 으로 받는다.

    Returns:
        실행할 준비가 된 편집 한 건.

    Raises:
        EditError: 입력이 잘못됐거나 이미 편집 중일 때.
    """
    cfg = edit_config()
    model = cfg["models"].get(name)
    if model is None:
        raise EditError(f"모델은 {'·'.join(cfg['models'])} 중 하나여야 합니다")
    model, megapixels = apply_options(model, options)
    if loras is not None:
        # 이번 요청에만 쓰는 LoRA — 붙여 둔 목록 대신 쓴다
        model["loras"] = check_loras(loras)
    else:
        # 이 모델에 붙여 둔 LoRA — 붙인 뒤에 파일이 지워졌으면 ComfyUI 에 넘기기 전에 알린다
        model["loras"] = load_loras().get(name, [])
        gone = [lora["name"] for lora in model["loras"] if lora["name"] not in lora_files()]
        if gone:
            raise EditError(
                f"붙여 둔 LoRA 파일이 없습니다(떼거나 파일을 다시 두세요): {', '.join(gone)}"
            )
    # 바꿀 것을 앞에 둔다 — 앞쪽 지시가 더 잘 먹힌다
    change, keep = prompt.strip(), keep.strip()
    prompt = " ".join(close_lines(t) for t in (change, keep) if t)
    if not prompt or len(prompt) > MAX_PROMPT:
        raise EditError(f"지시문은 바꿀 것과 지킬 것을 합쳐 1~{MAX_PROMPT}자여야 합니다")
    try:
        opened = Image.open(io.BytesIO(data))
        source_format = (opened.format or "png").lower()
        source = ImageOps.exif_transpose(opened).convert("RGB")
    except Exception as e:  # noqa: BLE001 — PIL 은 형식마다 다른 예외를 낸다
        raise EditError("사진을 읽지 못했습니다") from e
    second, second_format = None, ""
    if data2 is not None:
        try:
            opened = Image.open(io.BytesIO(data2))
            second_format = (opened.format or "png").lower()
            second = ImageOps.exif_transpose(opened).convert("RGB")
        except Exception as e:  # noqa: BLE001 — PIL 은 형식마다 다른 예외를 낸다
            raise EditError("둘째 사진을 읽지 못했습니다") from e
    merge_formats: dict[str, str] = {}
    for key, (raw, _) in (merge_files or {}).items():
        try:
            merge_formats[key] = (Image.open(io.BytesIO(raw)).format or "png").lower()
        except Exception as e:  # noqa: BLE001 — PIL 은 형식마다 다른 예외를 낸다
            raise EditError(f"합성 원본 사진({key})을 읽지 못했습니다") from e
    if running():
        raise EditError("다른 편집이 돌고 있습니다 — 끝난 뒤 다시 해 보세요")
    seed = random.randrange(2**48) if seed is None else seed

    graph, stages = build_graph(
        model, "source.png", prompt, seed, megapixels, "source2.png" if second else None
    )
    # 켜 둔 ComfyUI 는 입력이 같은 노드를 다시 돌리지 않는다 — 저장 이름을 매번 달리해, 똑같은 요청을
    # 되풀이해도 결과 파일이 새로 나오게 한다
    for node in graph.values():
        if node["class_type"] == "SaveImage":
            node["inputs"]["filename_prefix"] = f"edit_{uuid.uuid4().hex[:8]}"
    return _Job(
        name=name,
        model=model,
        megapixels=megapixels,
        change=change,
        keep=keep,
        seed=seed,
        source=source,
        source_format=source_format,
        second=second,
        second_format=second_format,
        merge_formats=merge_formats,
        graph=graph,
        stages=stages,
    )


def _start_engine(cfg: dict[str, Any], work: Path) -> subprocess.Popen:
    """ComfyUI 를 띄우고 켜 둔 엔진으로 기억한다 — 요청을 받을 때까지 기다리지는 않는다(`_wait_engine`).

    Args:
        cfg: `photo.edit` 설정.
        work: 입력·출력·실행 기록을 두는 작업 폴더.

    Returns:
        띄운 프로세스.
    """
    global _engine, _engine_log
    comfy, port = Path(cfg["comfy_dir"]), int(cfg["comfy_port"])
    cmd = [comfy / "python_embeded" / "python.exe", "-s", comfy / "ComfyUI" / "main.py"]
    cmd += ["--listen", "127.0.0.1", "--port", port, "--disable-auto-launch"]
    cmd += ["--input-directory", work / "in", "--output-directory", work / "out"]
    # 그리는 단계마다 미리보기를 받는다 — latent2rgb 는 잠재 표현(모델이 다루는 압축된 그림)에
    # 행렬 하나를 곱해 색으로 바꿀 뿐이라 모델을 더 올리지 않고 시간도 거의 들지 않는다
    cmd += ["--preview-method", "latent2rgb"]
    _engine_log = (work / "comfy.log").open("wb")
    _engine = subprocess.Popen(
        [str(c) for c in cmd] + [str(a) for a in cfg.get("comfy_args") or []],
        cwd=comfy,
        stdin=subprocess.DEVNULL,
        stdout=_engine_log,
        stderr=subprocess.STDOUT,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    return _engine


async def _wait_engine(http: httpx.AsyncClient, proc: subprocess.Popen, timeout: float) -> None:
    """방금 띄운 ComfyUI 가 요청을 받을 때까지 기다린다.

    Args:
        http: ComfyUI 주소로 연 HTTP 클라이언트.
        proc: 띄운 프로세스.
        timeout: 기다리는 한도(초).

    Raises:
        EditError: 프로세스가 꺼졌거나 제시간에 뜨지 않았을 때.
    """
    deadline = time.perf_counter() + timeout
    while True:
        if proc.poll() is not None:
            raise EditError("편집 엔진(ComfyUI)이 뜨지 못했습니다")
        try:
            if (await http.get("/system_stats")).status_code == 200:
                return
        except httpx.HTTPError:
            pass
        if time.perf_counter() > deadline:
            raise EditError("편집 엔진(ComfyUI)이 제시간에 뜨지 않았습니다")
        await asyncio.sleep(0.5)


def _save_edit(
    job: _Job,
    png: bytes,
    t0: float,
    data: bytes,
    source_name: str,
    data2: bytes | None,
    source2_name: str,
    merge: dict[str, Any] | None,
    merge_files: dict[str, tuple[bytes, str]] | None,
) -> tuple[str, int, int]:
    """편집 결과를 원본·만든 정보와 함께 저장한다.

    Args:
        job: 돌린 편집.
        png: 결과 PNG 파일 내용.
        t0: 편집을 시작한 시각(perf_counter) — 만든 정보의 seconds 를 잰다.
        나머지는 `edit` 와 같다.

    Returns:
        (저장한 파일 이름, 결과 너비, 높이).
    """
    with Image.open(io.BytesIO(png)) as result:
        width, height = result.size
    # 만든 정보 — 갤러리에서 보고, 같은 설정으로 다시 만들 때 화면을 채우는 데 쓴다
    used = tunables(job.model)
    if "megapixels" in used:
        used["megapixels"] = job.megapixels
    info: dict[str, Any] = {
        "model": job.name,
        "label": job.model["label"],
        "change": job.change,
        "keep": job.keep,
        "seed": job.seed,
        "options": used,
        "lora": job.model.get("lora", ""),
        "loras": job.model["loras"],
        "source": save_source(data, job.source_format),
        "source_name": source_name,
        "width": width,
        "height": height,
        "seconds": round(time.perf_counter() - t0, 1),
    }
    if data2 is not None:
        info["source2"] = save_source(data2, job.second_format)
        info["source2_name"] = source2_name
    if merge is not None:
        info["merge"] = merge_info(merge, merge_files or {}, job.merge_formats)
    return save_result(png, source_name, job.seed, info), width, height


async def edit(
    data: bytes,
    prompt: str,
    name: str,
    seed: int | None = None,
    options: dict[str, float] | None = None,
    source_name: str = "photo",
    keep: str = "",
    data2: bytes | None = None,
    source2_name: str = "photo",
    loras: list[dict[str, Any]] | None = None,
    merge: dict[str, Any] | None = None,
    merge_files: dict[str, tuple[bytes, str]] | None = None,
) -> AsyncGenerator[dict[str, Any], None]:
    """사진을 지시문대로 편집하며 진행 이벤트를 차례로 낸다 — 둘째 사진을 주면 두 장을 합쳐 그린다.

    ComfyUI 가 꺼져 있으면 띄우고 -> 그래프를 넘기고 -> 진행을 받아 전하고 -> 결과를 읽는다.
    끝까지 가면 ComfyUI 는 켜 둔다(다음 편집이 다시 쓴다). 실패하거나 이 제너레이터가 도중에
    닫히면(요청 취소) 그 자리에서 ComfyUI 를 꺼 편집을 그만둔다.

    Args:
        data: 원본 사진 파일 내용(브라우저가 올린 그대로 — PNG·JPEG·WebP 등).
        prompt: 지시문 중 바꿀 것(지킬 것이 있으면 비워도 된다).
        name: 모델 이름(photo.edit.models 의 키).
        seed: 잡음 시드. None 이면 무작위.
        options: 이번 요청에서만 바꿀 값(steps·cfg·guidance·megapixels — apply_options 참고).
        source_name: 원본 사진 파일 이름 — 결과를 저장할 파일 이름의 앞부분이 된다.
        keep: 지시문 중 지킬 것(비워도 된다) — 바꿀 것 뒤에 붙여 모델에 넘긴다. 넘길 때는 줄마다 마침표로
            닫고(close_lines), 만든 정보에는 둘을 받은 그대로 따로 적는다.
        data2: 함께 참고할 둘째 사진 파일 내용(사진 합성의 인물 사진). None 이면 한 장만 편집한다.
            만든 정보에 source2·source2_name 으로 적는다.
        source2_name: 둘째 사진 파일 이름.
        loras: 이번 요청에만 붙일 LoRA `{name, strength}` 목록(check_loras 로 검사, 저장하지 않는다 —
            사진 합성 화면이 쓴다). 빈 목록이면 붙이지 않는다. None 이면 이 모델에 붙여 둔 목록을 쓴다.
            어느 쪽이든 실제로 쓴 목록을 만든 정보의 loras 에 적는다.
        merge: 사진 합성 화면의 상태 객체 — 해석하지 않고 만든 정보의 merge 에 그대로 적는다. None 이면 적지 않는다.
        merge_files: merge 와 함께 받은 사진 {bg(배경 원본)|target(대상 원본)|cut(오려 낸 대상 전체)}: (파일 내용,
            올린 파일 이름). 편집 전에 그림으로 열리는지 확인하고, 편집이 성공하면 sources 에 두어 merge 에 이름을 적는다
            (merge_info 참고). merge 가 None 이면 무시한다.

    Yields:
        {"type": "stage", "label": 단계 이름} — 단계가 바뀔 때
        {"type": "progress", "value": 끝낸 단계 수, "max": 전체 단계 수} — 그리는 동안
        {"type": "preview", "jpeg": 미리보기 JPEG bytes} — 그리는 단계마다(지금까지 예측한 모습, 작고 흐리다)
        {"type": "ping"} — 한동안 소식이 없을 때(연결 유지용)
        {"type": "done", "png": 결과 PNG bytes, "file": 저장한 파일 이름, "width", "height", "seed",
         "seconds": 전체 시간, "stages": [[단계 이름, 초], ...]} — 끝났을 때(마지막 이벤트)

    Raises:
        EditError: 입력이 잘못됐거나, 이미 편집 중이거나, ComfyUI 가 뜨지 않았거나 실행에 실패했을 때.
    """
    job = _prepare(
        data, prompt, name, seed, options, keep, data2, loras, merge_files if merge is not None else None
    )
    photos = {"source.png": job.source}
    if job.second:
        photos["source2.png"] = job.second

    def save(png: bytes, t0: float) -> dict[str, Any]:
        """결과를 저장하고 done 이벤트에 담을 값을 돌려준다."""
        saved_as, width, height = _save_edit(
            job, png, t0, data, source_name, data2, source2_name, merge, merge_files
        )
        return {
            "png": png,
            "file": saved_as,
            "width": width,
            "height": height,
            "seed": job.seed,
        }

    # aclosing — 이 제너레이터가 닫힐 때 실행 쪽 정리(도중이면 ComfyUI 종료)가 바로 돌게 한다
    async with aclosing(run_graph(name, job.graph, job.stages, photos, save)) as events:
        async for ev in events:
            yield ev


async def run_graph(
    model: str,
    graph: dict[str, dict[str, Any]],
    stages: dict[str, str],
    photos: Mapping[str, Image.Image | bytes],
    save: Callable[[bytes, float], dict[str, Any]],
    what: str = "편집",
) -> AsyncGenerator[dict[str, Any], None]:
    """편집 엔진(ComfyUI)으로 노드 그래프 하나를 돌리며 진행 이벤트를 차례로 낸다 — 지시 편집과 사진 → 영상이 함께 쓴다.

    엔진이 꺼져 있으면 띄우고, 끝까지 가면 켜 둔다. 실패하거나 도중에 닫히면 끈다. 도는 동안 running() 이
    참이다 — 이미 도는 것이 있는지는 부르는 쪽이 먼저 확인한다.

    Args:
        model: 돌리는 모델 이름 — engine_info() 가 알려 준다.
        graph: 노드 그래프 {노드 id: {class_type, inputs}}. 결과 파일을 하나 저장해야 한다.
        stages: {노드 id: 진행 단계 이름}.
        photos: 입력 폴더에 둘 것 {파일 이름: 그림, 또는 파일 내용(영상)} — 그래프의 LoadImage·LoadVideo 가 이
            이름으로 읽는다.
        save: 결과 파일 내용과 시작한 시각(perf_counter)을 받아 저장하고, done 이벤트에 담을 값을 돌려주는
            함수. 여기서 실패해도 실행 실패로 다룬다.
        what: 하는 일의 이름 — 오류 문구에 쓴다.

    Yields:
        stage·progress·preview·ping — edit() 와 같다.
        {"type": "done", ...save 가 돌려준 값, "seconds": 전체 시간, "stages": [[단계 이름, 초], ...]}

    Raises:
        EditError: ComfyUI 가 뜨지 않았거나 실행·저장에 실패했을 때.
    """
    global _running, _engine_model
    cfg = edit_config()
    port = int(cfg["comfy_port"])
    base = f"http://127.0.0.1:{port}"
    work = repo_path(cfg["work_dir"])

    _running = True
    kept = False  # 끝까지 갔을 때만 엔진을 켜 둔다
    t0 = time.perf_counter()
    # 단계 이름 -> 그 단계에 쓴 초. 노드 실행 순서에 따라 같은 단계에 여러 번 들어가므로 합친다
    spent: dict[str, float] = {}
    current: list[Any] = ["", t0]  # 지금 단계와 들어온 시각

    def enter(label: str) -> dict[str, Any] | None:
        """단계가 바뀌었으면 앞 단계의 시간을 더해 두고 알릴 이벤트를, 같은 단계면 None 을 돌려준다."""
        now = time.perf_counter()
        if current[0] == label:
            return None
        if current[0]:
            spent[current[0]] = spent.get(current[0], 0.0) + now - current[1]
        current[:] = [label, now]
        return {"type": "stage", "label": label}

    try:
        # 작업 폴더 — 입력·출력을 ComfyUI 기본 폴더와 섞지 않는다
        for sub in ("in", "out"):
            shutil.rmtree(work / sub, ignore_errors=True)
            (work / sub).mkdir(parents=True)
        for filename, photo in photos.items():
            if isinstance(photo, bytes):
                (work / "in" / filename).write_bytes(photo)
            else:
                photo.save(work / "in" / filename)

        # ComfyUI 기동 — 켜 둔 것이 있으면 그대로 쓴다
        proc = _engine
        starting = proc is None or not engine_on()
        if proc is None or starting:
            ev = enter(_ENGINE)
            if ev:
                yield ev
            await asyncio.to_thread(_kill_engine)
            proc = _start_engine(cfg, work)
        _engine_model = model
        async with httpx.AsyncClient(base_url=base, timeout=10.0) as http:
            if starting:
                await _wait_engine(http, proc, float(cfg["start_timeout_sec"]))

            # 그래프를 넘기고 진행을 받는다 — 진행 소식은 웹소켓으로, 이 연결의 id 앞으로만 온다
            client_id = uuid.uuid4().hex
            async with connect(
                f"ws://127.0.0.1:{port}/ws?clientId={client_id}", max_size=None
            ) as ws:
                r = await http.post("/prompt", json={"prompt": graph, "client_id": client_id})
                if r.status_code != 200:
                    log.error("comfy rejected edit graph: %s", r.text[:2000])
                    raise EditError(
                        "편집 엔진이 실행 구성을 받아들이지 않았습니다(모델 파일·설정 확인)"
                    )
                prompt_id = r.json()["prompt_id"]
                while True:
                    try:
                        raw = await asyncio.wait_for(ws.recv(), _PING_SEC)
                    except TimeoutError:
                        if proc.poll() is not None:
                            raise EditError(
                                "편집 엔진이 도중에 꺼졌습니다(메모리 부족일 수 있습니다)"
                            ) from None
                        yield {"type": "ping"}
                        continue
                    if not isinstance(raw, str):
                        # 바이너리 프레임 = 종류(4바이트) + 내용. 종류 1 은 미리보기: 형식(4바이트, 1=JPEG) + 그림
                        if raw[:8] == b"\x00\x00\x00\x01\x00\x00\x00\x01":
                            yield {"type": "preview", "jpeg": bytes(raw[8:])}
                        continue
                    msg = json.loads(raw)
                    body = msg.get("data") or {}
                    if body.get("prompt_id") != prompt_id:
                        continue
                    kind = msg.get("type")
                    if kind == "executing" and body.get("node") in stages:
                        ev = enter(stages[body["node"]])
                        if ev:
                            yield ev
                    elif kind == "progress":
                        yield {
                            "type": "progress",
                            "value": body.get("value"),
                            "max": body.get("max"),
                        }
                    elif kind == "execution_error":
                        log.error(
                            "comfy edit failed: %s", json.dumps(body, ensure_ascii=False)[:2000]
                        )
                        reason = str(body.get("exception_message") or "").strip()[:300]
                        raise EditError(
                            f"{what}에 실패했습니다: {reason}" if reason else f"{what}에 실패했습니다"
                        )
                    elif kind == "execution_interrupted":
                        raise EditError(f"{what}이 중단됐습니다")
                    elif kind == "execution_success":
                        break

            # 결과 읽기
            outputs = (await http.get(f"/history/{prompt_id}")).json()[prompt_id]["outputs"]
            # 실행 기록에는 읽어 들인 영상도 적힌다(type 이 input) — 저장한 것만 고른다
            images = [o["images"][0] for o in outputs.values() if o.get("images")]
            saved = [i for i in images if i.get("type", "output") == "output"][0]
            output = (work / "out" / saved["subfolder"] / saved["filename"]).read_bytes()
        result = save(output, t0)
        enter("")  # 마지막 단계를 닫는다
        kept = True
        yield {
            "type": "done",
            **result,
            "seconds": round(time.perf_counter() - t0, 1),
            "stages": [[label, round(sec, 1)] for label, sec in spent.items()],
        }
    except ConnectionClosed as e:
        raise EditError("편집 엔진이 도중에 꺼졌습니다(메모리 부족일 수 있습니다)") from e
    except (httpx.HTTPError, OSError, LookupError, ValueError) as e:
        log.exception("photo edit failed: %s", e)
        raise EditError(f"편집 엔진과 주고받다 실패했습니다: {e}") from e
    finally:
        if not kept:
            _kill_engine()
        # 원본·결과는 남기지 않는다(실행 기록 comfy.log 만 엔진을 다시 띄울 때까지 둔다)
        shutil.rmtree(work / "in", ignore_errors=True)
        shutil.rmtree(work / "out", ignore_errors=True)
        _running = False
