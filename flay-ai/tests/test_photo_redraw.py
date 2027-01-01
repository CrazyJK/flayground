"""다시 그리기(packages.photo.redraw)와 cutout·라우터의 sharpen 인자 — ComfyUI·GPU 없이 돈다."""

from __future__ import annotations

import io
import threading
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from apps.api.routers import _gpu, photo
from packages.photo import edit, redraw
from packages.photo.cutout import CutoutError, compose_cutout, cutout
from packages.photo.edit import EditError


def _noise(h: int = 256, w: int = 256) -> np.ndarray:
    """화소마다 값이 다른(= 세부가 가득한) 사진."""
    return np.random.default_rng(1).integers(0, 256, (h, w, 3), np.uint8)


def _png(w: int, h: int) -> bytes:
    """단색 PNG 파일 내용."""
    buf = io.BytesIO()
    Image.new("RGB", (w, h), (90, 120, 60)).save(buf, "PNG")
    return buf.getvalue()


@pytest.fixture
def engine(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> dict[str, Any]:
    """편집 엔진 대신 그래프가 시킨 크기의 단색 그림을 돌려준다.

    Returns:
        {"runs": 돌린 (그래프, 넣은 사진 크기) 목록, "size": 정해 두면 그 크기(너비, 높이)로 돌려준다,
         "models": 모델 파일 폴더}.
    """
    state: dict[str, Any] = {"runs": [], "size": None, "models": tmp_path / "ComfyUI" / "models"}
    for key, folder in redraw._FOLDERS.items():
        (state["models"] / folder).mkdir(parents=True)
        (state["models"] / folder / redraw.redraw_config()[key]).write_bytes(b"")

    async def run_graph(model, graph, stages, photos, save, what="편집"):  # noqa: ANN001, ANN202, ARG001
        state["runs"].append((graph, photos["redraw.png"].size))
        scaled = next(n for n in graph.values() if n["class_type"] == "ImageScale")["inputs"]
        buf = io.BytesIO()
        Image.new("RGB", state["size"] or (scaled["width"], scaled["height"]), (1, 2, 3)).save(
            buf, "PNG"
        )
        yield {"type": "ping"}
        yield {"type": "done", **save(buf.getvalue(), 0.0), "seconds": 0.1, "stages": []}

    monkeypatch.setattr(edit, "edit_config", lambda: {"comfy_dir": str(tmp_path)})
    monkeypatch.setattr(edit, "run_graph", run_graph)
    monkeypatch.setattr(edit, "running", lambda: False)
    monkeypatch.setattr(redraw, "_last", None)
    return state


def test_shrink_factor_grows_with_blur() -> None:
    sharp = _noise()
    assert redraw.shrink_factor(sharp) == 1
    assert redraw.shrink_factor(cv2.GaussianBlur(sharp, (0, 0), 1.8)) == 2
    assert redraw.shrink_factor(cv2.GaussianBlur(sharp, (0, 0), 8)) == 4
    # 흐린 사진이라도 초점이 맞은 곳이 있으면(넓이의 5% 넘게) 줄이지 않는다
    partly = cv2.GaussianBlur(sharp, (0, 0), 8)
    partly[:100, :100] = sharp[:100, :100]
    assert redraw.shrink_factor(partly) == 1
    # 아주 작은 조각도 다룬다
    assert redraw.shrink_factor(np.zeros((1, 3, 3), np.uint8)) == 4


def test_build_graph_wires_every_node() -> None:
    graph = redraw.build_graph("a.png", 64, 48)
    by_class = {n["class_type"]: (i, n["inputs"]) for i, n in graph.items()}
    assert len(by_class) == len(graph) == 11

    def link(name: str, out: int = 0) -> list[Any]:
        """그 종류 노드의 출력 연결."""
        return [by_class[name][0], out]

    def inputs(name: str) -> dict[str, Any]:
        """그 종류 노드의 입력."""
        return by_class[name][1]

    cfg = redraw.redraw_config()
    assert inputs("UNETLoader") == {"unet_name": cfg["unet"], "weight_dtype": "default"}
    assert inputs("VAELoader") == {"vae_name": cfg["vae"]}
    assert inputs("LoadImage") == {"image": "a.png"}
    scaled = inputs("ImageScale")
    assert (scaled["image"], scaled["width"], scaled["height"]) == (link("LoadImage"), 64, 48)
    assert inputs("SeedVR2Preprocess") == {"resized_images": link("ImageScale")}
    assert inputs("VAEEncodeTiled")["pixels"] == link("SeedVR2Preprocess")
    assert inputs("SeedVR2Conditioning") == {
        "model": link("UNETLoader"),
        "vae_conditioning": link("VAEEncodeTiled"),
    }
    drawn = inputs("KSampler")
    assert drawn["positive"] == link("SeedVR2Conditioning")
    assert drawn["negative"] == link("SeedVR2Conditioning", 1)
    assert (drawn["latent_image"], drawn["steps"]) == (link("VAEEncodeTiled"), 1)
    assert inputs("VAEDecodeTiled")["samples"] == link("KSampler")
    assert inputs("VAEEncodeTiled")["vae"] == inputs("VAEDecodeTiled")["vae"] == link("VAELoader")
    post = inputs("SeedVR2PostProcessing")
    assert post["images"] == link("VAEDecodeTiled")
    assert post["original_resized_images"] == link("ImageScale")
    assert inputs("SaveImage")["images"] == link("SeedVR2PostProcessing")
    # 저장 이름은 매번 달라야 한다 — 같으면 켜 둔 ComfyUI 가 다시 돌리지 않는다
    assert redraw.build_graph("a.png", 64, 48) != graph


def test_redraw_scales_and_reuses_the_last_result(engine: dict[str, Any]) -> None:
    rgb = _noise(50, 70)
    out = redraw.redraw(rgb, 2)
    assert out.shape == (100, 140, 3) and tuple(out[0, 0]) == (1, 2, 3)
    assert engine["runs"][0][1] == (70, 50)  # 선명한 사진은 줄이지 않고 넣는다
    # 같은 그림·같은 배율이면 다시 돌리지 않는다 — 더 필요 없어진 요청이어도 보관본은 준다
    assert redraw.redraw(rgb.copy(), 2, lambda: True) is out and len(engine["runs"]) == 1
    assert redraw.redraw(rgb, 1).shape == rgb.shape and len(engine["runs"]) == 2
    # 흐린 사진은 줄여서 넣지만 결과 크기는 그대로다
    assert redraw.redraw(np.full((50, 70, 3), 9, np.uint8), 1).shape == (50, 70, 3)
    assert engine["runs"][-1][1] == (18, 12)


def test_redraw_refuses_before_starting(
    engine: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    rgb = _noise(20, 20)
    with pytest.raises(EditError, match="새 요청"):
        redraw.redraw(rgb, 1, lambda: True)
    monkeypatch.setattr(edit, "running", lambda: True)
    with pytest.raises(EditError, match="돌고 있습니다"):
        redraw.redraw(rgb, 1)
    vae = redraw.redraw_config()["vae"]
    (engine["models"] / "vae" / vae).unlink()
    with pytest.raises(EditError, match=vae):
        redraw.redraw(rgb, 1)
    assert engine["runs"] == [] and not redraw.running()


def test_redraw_rejects_a_wrong_size_and_keeps_nothing(engine: dict[str, Any]) -> None:
    engine["size"] = (48, 32)  # 16 배수로 채운 여백이 떼이지 않은 것처럼
    with pytest.raises(EditError, match="크기"):
        redraw.redraw(_noise(30, 40), 1)
    assert redraw._last is None and not redraw.running()


def test_redraw_runs_one_at_a_time(engine: dict[str, Any]) -> None:
    done: list[tuple[int, ...]] = []
    thread = threading.Thread(target=lambda: done.append(redraw.redraw(_noise(20, 30), 1).shape))
    with redraw._LOCK:
        thread.start()
        thread.join(0.3)
        assert redraw.running() and not done and engine["runs"] == []
    thread.join(10)
    assert done == [(20, 30, 3)] and not redraw.running()


# --- cutout 의 sharpen ------------------------------------------------


def test_compose_cutout_redraw_then_face(monkeypatch: pytest.MonkeyPatch) -> None:
    """4배로 키우지 않고 결과 배율로 바로 그리며, 얼굴 복원은 그 뒤에 한다."""
    calls: list[tuple[Any, ...]] = []

    def fake_redraw(rgb: np.ndarray, scale: int, stale: object = None) -> np.ndarray:
        calls.append(("redraw", rgb.shape, scale))
        return np.full((rgb.shape[0] * scale, rgb.shape[1] * scale, 3), 5, np.uint8)

    def fake_restore(rgb: np.ndarray, keep: np.ndarray, model: str) -> tuple[np.ndarray, int]:
        calls.append(("face", rgb.shape, int(rgb[0, 0, 0])))
        return np.full_like(rgb, 7), 1

    monkeypatch.setattr("packages.photo.redraw.redraw", fake_redraw)
    monkeypatch.setattr("packages.photo.face.restore_faces", fake_restore)
    monkeypatch.setattr("packages.photo.cutout.upscale", lambda *_: pytest.fail("esrgan"))
    rgb, mask = np.zeros((60, 80, 3), np.uint8), np.zeros((60, 80), bool)
    mask[10:40, 20:60] = True
    png, box, faces = compose_cutout(rgb, mask, 2, "gpen", sharpen="redraw")
    assert calls == [("redraw", (30, 40, 3), 2), ("face", (60, 80, 3), 5)]
    out = np.asarray(Image.open(io.BytesIO(png)))
    assert (out.shape, box, faces) == ((60, 80, 4), (20, 10, 40, 30), 1)
    assert tuple(out[30, 40]) == (7, 7, 7, 255)
    # 화질 개선을 껐으면 방식은 무시한다
    compose_cutout(rgb, mask, 0, sharpen="redraw")
    assert len(calls) == 2


def test_compose_cutout_redraw_limit_and_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(*_: object) -> np.ndarray:
        raise EditError("엔진이 꺼졌습니다")

    monkeypatch.setattr("packages.photo.redraw.redraw", fail)
    rgb, mask = np.zeros((2300, 2300, 3), np.uint8), np.ones((2300, 2300), bool)
    # 529만 화소 × 4 = 2116만 — 결과 한도(2000만) 초과
    with pytest.raises(CutoutError, match="최대 500만 화소.*배율을 낮추거나.*'빠르게'"):
        compose_cutout(rgb, mask, 2, sharpen="redraw")
    with pytest.raises(CutoutError, match="^엔진이 꺼졌습니다$"):
        compose_cutout(rgb, mask, 1, sharpen="redraw")


def test_cutout_brightens_then_redraws_and_rejects_unknown_sharpen(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[int] = []

    def fake_redraw(rgb: np.ndarray, scale: int, stale: object = None) -> np.ndarray:
        seen.append(int(rgb.mean()))
        return rgb

    monkeypatch.setattr("packages.photo.redraw.redraw", fake_redraw)
    cutout(_png(60, 40), [], enhance=1, sharpen="redraw")
    cutout(_png(60, 40), [], enhance=1, sharpen="redraw", bright=2)
    assert seen[1] > seen[0]
    with pytest.raises(CutoutError, match="방식"):
        cutout(_png(20, 20), [], sharpen="magic")


# --- 라우터 -----------------------------------------------------------


@pytest.fixture
def client() -> TestClient:
    """사진 라우터만 얹은 앱의 클라이언트."""
    app = FastAPI()
    app.include_router(photo.router)
    return TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000))


def _post(client: TestClient, **form: str) -> Any:
    """사진 전체를 대상으로 /cutout 을 부른다."""
    files = {"file": ("a.png", _png(20, 10), "image/png")}
    return client.post("/api/photo/cutout", data={"points": "[]", **form}, files=files)


def test_route_passes_sharpen_and_keeps_the_engine(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    kept: list[tuple[str, ...]] = []
    monkeypatch.setattr(photo, "gpu_busy", lambda *keep: kept.append(keep))
    monkeypatch.setattr(
        "packages.photo.redraw.redraw", lambda rgb, scale, stale=None: rgb.repeat(2, 0).repeat(2, 1)
    )
    r = _post(client, enhance="2", sharpen="redraw")
    assert r.status_code == 200 and r.json()["scale"] == 2
    assert _post(client).status_code == 200
    assert kept == [("cutout", "restore", "faces", "engine"), ("cutout", "restore", "faces")]
    r = _post(client, sharpen="magic")
    assert r.status_code == 400 and "방식" in r.json()["detail"]


def test_route_waits_for_a_redraw_but_refuses_other_jobs(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """앞선 다시 그리기는 기다렸다가 이어서 하고, 다른 GPU 잡이 도는 중이면 409 다."""
    monkeypatch.setattr(photo, "gpu_busy", lambda *_: "도는 중" if redraw.running() else None)
    redraw._LOCK.acquire()
    timer = threading.Timer(0.3, redraw._LOCK.release)
    timer.start()
    assert _post(client).status_code == 200
    timer.join()
    monkeypatch.setattr(photo, "gpu_busy", lambda *_: "다른 잡")
    r = _post(client, enhance="1", sharpen="redraw")
    assert (r.status_code, r.json()["detail"]) == (409, "다른 잡")


def test_gpu_busy_names_the_redraw(monkeypatch: pytest.MonkeyPatch) -> None:
    for jobs in ("showcase", "stabilizer", "enhancer"):
        monkeypatch.setattr(f"packages.{jobs}.job.list_jobs", lambda: [])
    monkeypatch.setattr(edit, "running", lambda: True)
    with redraw._LOCK:
        assert _gpu.gpu_busy() == "사진 다시 그리기 실행 중 — 완료 후 시도하세요."
    assert _gpu.gpu_busy() == "사진 지시 편집 실행 중 — 완료 후 시도하세요."


def test_crop_limits_what_is_redrawn(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """자른 범위만 다시 그리고, 크기 한도도 그 범위로 재며, 위치는 원본 기준으로 돌려준다."""
    sizes: list[tuple[int, ...]] = []

    def fake(rgb: np.ndarray, scale: int, stale: Any = None) -> np.ndarray:
        """받은 크기를 적고 배율만큼 늘린다."""
        sizes.append(rgb.shape)
        return rgb.repeat(scale, 0).repeat(scale, 1)

    monkeypatch.setattr(photo, "gpu_busy", lambda *_: None)
    monkeypatch.setattr("packages.photo.redraw.redraw", fake)
    monkeypatch.setattr("packages.photo.redraw.MAX_OUT", 10 * 5 * 4)
    form = {"enhance": "2", "sharpen": "redraw"}
    r = _post(client, **form)
    assert r.status_code == 400 and "잘라 내거나" in r.json()["detail"]
    r = _post(client, **form, crop="[5, 3, 15, 8]")
    assert r.status_code == 200 and r.json()["box"] == [5, 3, 10, 5]
    assert sizes == [(5, 10, 3)]
    for bad in ("[1, 2]", "x", "[9, 3, 5, 13]", "[-4, 0, 5, 5]"):
        assert _post(client, **form, crop=bad).status_code == 400, bad
