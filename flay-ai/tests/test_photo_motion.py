"""사진 → 영상 — 크기·길이 계산, 노드 그래프, 결과 저장, 라우트 검증. ComfyUI·GPU 없이 돈다."""

from __future__ import annotations

import asyncio
import io
import json
import os
from pathlib import Path

import cv2
import httpx
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from apps.api.routers import _gpu
from apps.api.routers import motion as R
from packages.photo import edit as E
from packages.photo import motion as M
from packages.photo import motion_check as C
from packages.photo.edit import EditError
from packages.photo.parallax import Move, Scene
from tests.test_photo_edit import _collect, _png, fake_engine  # noqa: F401 — 가짜 엔진 fixture

FILE = {"file": ("a.png", _png("red"), "image/png")}


@pytest.fixture
def save_folder(tmp_path, monkeypatch) -> Path:
    """결과 저장 폴더를 임시 폴더로 돌린다."""
    folder = tmp_path / "motion"
    cfg = {**M.motion_config(), "save_dir": str(folder), "megapixels": 0.02}  # 작게 만들어 빨리 끝낸다
    monkeypatch.setattr(M, "motion_config", lambda: cfg)
    assert M.save_dir() == folder.resolve()
    return folder


@pytest.fixture
def client(monkeypatch) -> TestClient:
    """라우터만 얹은 앱 — GPU 를 쓰는 다른 잡은 없고, 모델도 내리지 않는다."""
    monkeypatch.setattr(R, "gpu_busy", lambda *_: None)
    monkeypatch.setattr(R, "keep_only", lambda *_: None)
    app = FastAPI()
    app.include_router(R.router)
    return TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000))


def _events(text: str) -> list[dict]:
    """SSE 응답 본문의 이벤트들."""
    return [json.loads(line[6:]) for line in text.splitlines() if line.startswith("data: ")]


def test_video_size_keeps_ratio_in_steps_of_32() -> None:
    """넓이는 설정값에 가깝고, 비율은 거의 그대로이며, 가로·세로가 32 의 배수다."""
    assert M.video_size(1920, 1080, 0.52) == (960, 544)
    assert M.video_size(1080, 1920, 0.52) == (544, 960)
    assert M.video_size(320, 180, 0.52) == (960, 544)  # 작은 사진도 같은 넓이로 만든다
    for width, height in ((4000, 3000), (1000, 1000), (3000, 1000), (857, 1203)):
        w, h = M.video_size(width, height, 0.52)
        assert w % 32 == h % 32 == 0
        assert w * h == pytest.approx(520_000, rel=0.08)
        assert w / h == pytest.approx(width / height, rel=0.06)


def test_frame_count_is_a_multiple_of_8_plus_1() -> None:
    assert [M.frame_count(s, 24) for s in (2, 3, 4, 5)] == [49, 73, 97, 121]


def _one(graph: dict, kind: str) -> dict:
    """그 종류의 하나뿐인 노드의 입력."""
    (node,) = [n for n in graph.values() if n["class_type"] == kind]
    return node["inputs"]


def _check_links(graph: dict, stages: dict) -> None:
    """모든 연결이 있는 노드를 가리키고, 노드마다 진행 단계가 있다."""
    assert set(stages) == set(graph)
    links = [v for n in graph.values() for v in n["inputs"].values() if isinstance(v, list)]
    assert all(node_id in graph and out in (0, 1, 2) for node_id, out in links)


def test_depth_graph_is_wired() -> None:
    graph, stages = M.depth_graph("photo.png")
    _check_links(graph, stages)
    assert _one(graph, "LoadDA3Model")["model_name"] == M.motion_config()["depth"]
    assert _one(graph, "LoadImage") == {"image": "photo.png"}
    render = _one(graph, "DA3Render")
    assert render["output"] == "depth" and render["output.apply_sky_clip"] is True
    assert graph[_one(graph, "SaveImage")["images"][0]]["class_type"] == "DA3Render"


def test_repaint_graph_is_wired() -> None:
    """영상·지시문·시드·크기가 제자리에 들어가고, 마지막 단계만 돌리며, 소리는 붙이지 않는다."""
    cfg = M.find_model("ltx23")
    graph, stages = M.video_graph(cfg, "still", 7, 960, 544, 97, video="moved.mp4")
    _check_links(graph, stages)

    def source(link: list) -> dict:
        """연결이 가리키는 노드."""
        return graph[link[0]]

    assert _one(graph, "UnetLoaderGGUF") == {"unet_name": cfg["unet"]}
    clip = {"clip_name1": cfg["clip"], "clip_name2": cfg["connectors"], "type": "ltxv"}
    assert _one(graph, "DualCLIPLoader") == clip
    text = _one(graph, "LTXVConditioning")
    assert source(text["positive"])["inputs"]["text"] == "still"
    assert source(text["negative"])["inputs"]["text"] == M.motion_config()["negative_prompt"]
    guider = _one(graph, "CFGGuider")
    assert source(guider["positive"])["class_type"] == "LTXVConditioning"
    assert guider["negative"] == [guider["positive"][0], 1] and guider["positive"][1] == 0
    # 영상 VAE 와 소리 VAE 가 뒤바뀌지 않는다
    read, decode = _one(graph, "VAEEncodeTiled"), _one(graph, "VAEDecodeTiled")
    assert source(read["vae"])["inputs"]["vae_name"] == cfg["vae"]
    assert decode["vae"] == read["vae"]
    audio = _one(graph, "LTXVEmptyLatentAudio")
    assert source(audio["audio_vae"])["inputs"]["vae_name"] == cfg["audio_vae"]
    assert audio["frames_number"] == 97
    # 읽은 영상이 그리기의 출발점이다 — 잡음을 전부(1.0) 섞으면 장면이 남지 않는다
    assert _one(graph, "LoadVideo") == {"file": "moved.mp4"}
    assert source(read["pixels"])["class_type"] == "GetVideoComponents"
    assert source(_one(graph, "LTXVConcatAVLatent")["video_latent"])["class_type"] == "VAEEncodeTiled"
    assert float(_one(graph, "ManualSigmas")["sigmas"].split(",")[0]) < 1
    assert _one(graph, "RandomNoise")["noise_seed"] == 7
    # 그린 것에서 영상(첫 출력)만 풀어 저장한다
    assert source(decode["samples"])["class_type"] == "LTXVSeparateAVLatent"
    assert decode["samples"][1] == 0
    video = _one(graph, "CreateVideo")
    assert set(video) == {"images", "fps"} and video["fps"] == 24.0
    # 같은 요청을 되풀이해도 저장 이름이 달라 결과가 새로 나온다
    again, _ = M.video_graph(cfg, "still", 7, 960, 544, 97, video="moved.mp4")
    names = {_one(g, "SaveVideo")["filename_prefix"] for g in (graph, again)}
    assert len(names) == 2


def test_free_graph_starts_and_ends_with_the_photos() -> None:
    """첫 사진에서 시작해 모든 단계를 돌리고, 끝 사진이 있으면 마지막 장면을 맞춘 뒤 덧붙은 것을 떼어 낸다."""
    cfg = M.find_model("ltx25")
    graph, stages = M.video_graph(cfg, "go", 7, 960, 544, 97, first="first.png")
    _check_links(graph, stages)
    # 2.5 는 지시문 모델이 파일 하나다
    assert _one(graph, "CLIPLoader")["clip_name"] == cfg["clip"]
    start = _one(graph, "LTXVImgToVideoInplace")
    assert graph[start["image"][0]]["inputs"] == {"image": "first.png"}
    assert graph[start["latent"][0]]["inputs"]["length"] == 97
    assert _one(graph, "ManualSigmas")["sigmas"].startswith("1.0, ")
    kinds = {n["class_type"] for n in graph.values()}
    assert not kinds & {"LoadVideo", "LTXVAddGuide", "LTXVCropGuides"}

    graph, stages = M.video_graph(cfg, "go", 7, 960, 544, 97, first="first.png", last="last.png")
    _check_links(graph, stages)
    guide = _one(graph, "LTXVAddGuide")
    assert graph[guide["image"][0]]["inputs"] == {"image": "last.png"} and guide["frame_idx"] == -1
    assert graph[guide["latent"][0]]["class_type"] == "LTXVImgToVideoInplace"
    guider, joined = _one(graph, "CFGGuider"), _one(graph, "LTXVConcatAVLatent")
    links = [guider["positive"], guider["negative"], joined["video_latent"]]
    assert [graph[i]["class_type"] for i, _ in links] == ["LTXVAddGuide"] * 3
    assert [out for _, out in links] == [0, 1, 2]
    samples = _one(graph, "VAEDecodeTiled")["samples"]
    assert graph[samples[0]]["class_type"] == "LTXVCropGuides" and samples[1] == 2


def test_translation(monkeypatch) -> None:
    """한글이 없는 지시문은 모델을 부르지 않는다."""
    monkeypatch.setattr(C, "_ask", lambda *_: "The cat turns.")
    assert C.to_english("고양이가 돈다") == "The cat turns."
    assert C.to_english("A dog runs.") == "A dog runs."


def test_cut_translation_is_an_error(monkeypatch) -> None:
    """최대 길이에서 잘린 번역은 돌려주지 않고 알린다."""
    reply = {"message": {"content": "The cat"}, "done_reason": "length"}
    request = httpx.Request("POST", "http://ollama")
    monkeypatch.setattr(C.httpx, "post", lambda *_, **__: httpx.Response(200, json=reply, request=request))
    with pytest.raises(EditError, match="잘렸습니다"):
        C.to_english("고양이가 돈다")
    reply["done_reason"] = "stop"
    assert C.to_english("고양이가 돈다") == "The cat"


def _stripes_scene() -> tuple[np.ndarray, np.ndarray]:
    """무늬 있는 뒤(먼 곳) 앞에 빨간 네모(가까운 곳)가 놓인 사진과 그 깊이 그림."""
    noise = np.random.default_rng(0).integers(60, 200, (30, 40), np.uint8)
    rgb = np.repeat(cv2.resize(noise, (320, 240), interpolation=cv2.INTER_CUBIC)[..., None], 3, 2)
    depth = np.zeros((240, 320), np.uint8)
    rgb[80:160, 130:190] = (255, 0, 0)
    depth[80:160, 130:190] = 255
    return rgb, depth


def _red_box(frame: np.ndarray) -> tuple[float, float]:
    """빨간 네모의 (가운데 x, 너비)."""
    xs = np.where((frame[120, :, 0] > 200) & (frame[120, :, 1] < 60))[0]
    return (xs.min() + xs.max()) / 2, xs.max() - xs.min() + 1


def test_near_things_move_more_than_far_ones() -> None:
    """오른쪽으로 가면 가까운 것이 왼쪽으로 정한 만큼, 먼 것은 그보다 적게 움직이고, 다가가면 가까운 것이 더 커진다."""
    rgb, depth = _stripes_scene()
    scene = Scene(rgb, depth, 0.14)
    for pan in (1, -1):
        move = Move(pan=pan, zoom=0, far=0.04, near=0.12)
        (first, _), (last, _) = scene.view(move, 0), scene.view(move, 1)
        scale = 320 / (1 - 0.12)
        assert _red_box(last)[0] - _red_box(first)[0] == pytest.approx(-pan * 0.12 * scale, abs=3)
        a, b = (cv2.cvtColor(f, cv2.COLOR_RGB2GRAY)[:50].astype(np.float32) for f in (first, last))
        (far, _), _ = cv2.phaseCorrelate(a, b)
        assert far == pytest.approx(-pan * 0.04 * scale, abs=2)
    near = {}
    for zoom in (1, -1):
        move = Move(pan=0, zoom=zoom, far=0.05, near=0.19)
        near[zoom] = [_red_box(scene.view(move, t)[0])[1] for t in (0, 1)]
    assert near[1][1] / near[1][0] == pytest.approx(1 / (1 - 0.19), abs=0.05)
    assert near[1] == near[-1][::-1]  # 축소는 확대를 거꾸로 한 것


def test_only_the_uncovered_place_is_marked_to_paint() -> None:
    """새로 그릴 자리는 가까운 것이 비켜난 쪽에만 있고, 나머지는 원본 화소 그대로다."""
    rgb, depth = _stripes_scene()
    frame, fresh = Scene(rgb, depth, 0.14).view(Move(pan=1, zoom=0, far=0.04, near=0.12), 1)
    x, width = _red_box(frame)
    left, right = int(x - width / 2), int(x + width / 2)
    assert fresh[120, right + 3 : right + 8].min() > 0.5  # 왼쪽으로 비켜났으니 오른쪽이 드러난다
    assert fresh[120, left + 15 : right - 15].max() == 0 and fresh[:40].max() == 0
    assert 0 < fresh.mean() < 0.1
    # 깊이가 모두 같으면 드러나는 것이 없다
    flat = Scene(rgb, np.full((240, 320), 128, np.uint8), 0.14)
    assert flat.view(Move(pan=1, zoom=0, far=0.04, near=0.12), 1)[1].max() == 0


def test_blend_replaces_only_marked_places() -> None:
    before, after = np.full((80, 120, 3), 50, np.uint8), np.full((80, 120, 3), 70, np.uint8)
    need = np.zeros((80, 120), np.float32)
    need[30:50, 50:70] = 1
    after[30:50, 50:70] = 200
    (out,) = M.blend([before], [need], [after])
    assert out[5, 5].tolist() == [50] * 3
    assert out[40, 60].tolist() == pytest.approx([180] * 3, abs=4)  # 전체가 20 밝아진 만큼은 되돌린다
    with pytest.raises(EditError, match="길이가 다릅니다"):
        M.blend([before, before], [need, need], [after])


def test_encode_and_decode_keep_size_length_and_color() -> None:
    frames = [np.full((64, 96, 3), (200, 60, 30 + i), np.uint8) for i in range(9)]
    back = M.decode(M.encode(frames, 96, 64, 24), 96, 64)
    assert [f.shape for f in back] == [f.shape for f in frames]
    assert np.abs(back[4].astype(int) - frames[4]).max() < 6
    with pytest.raises(EditError):
        M.decode(b"not a video", 96, 64)


def test_results_are_saved_listed_and_deleted(save_folder) -> None:
    """원본이름_움직임_s시드.mp4 로 저장하고, 최근 것부터 정보를 붙여 주며, 지우면 정보도 지운다."""
    info = {"move": "right", "seed": 5, "label": "왼쪽 → 오른쪽"}
    first = M.save_result(b"one", "trip/photo 1_s42.png", info)
    second = M.save_result(b"two", "photo 1.jpg", info)
    assert (first, second) == ("photo 1_right_s5.mp4", "photo 1_right_s5-2.mp4")
    (save_folder / "plain.mp4").write_bytes(b"three")  # 만든 정보가 없는 영상
    for i, name in enumerate(("plain.mp4", first, second)):
        os.utime(save_folder / name, (1000 + i, 1000 + i))

    listed = M.list_results()
    assert [r["file"] for r in listed] == [second, first, "plain.mp4"]
    assert listed[1]["label"] == "왼쪽 → 오른쪽" and listed[1]["bytes"] == 3
    assert set(listed[2]) == {"file", "created", "bytes"}
    # 정보 파일 하나가 깨져도 그 영상만 정보 없이 나온다
    side = save_folder / "info" / f"{Path(second).stem}.json"
    side.write_text("{", encoding="utf-8")
    assert set(M.list_results()[0]) == {"file", "created", "bytes"}

    for bad in ("../" + first, "info/" + side.name, side.name, "nothing.mp4", ""):
        with pytest.raises(EditError):
            M.delete_result(bad)
    M.delete_result(second)
    M.delete_result("plain.mp4")
    assert not side.exists() and [r["file"] for r in M.list_results()] == [first]


def test_make_runs_on_the_edit_engine(save_folder, fake_engine, monkeypatch) -> None:  # noqa: F811
    """깊이를 재고, 사진을 옮기고, 드러난 자리를 그려 저장한다 — 내내 엔진을 잡아 두고, 끝나도 켜 둔다."""
    engine = fake_engine([{"type": "execution_success"}, {"type": "execution_success"}])
    monkeypatch.setattr(M, "decode", lambda *_: [np.zeros((192, 96, 3), np.uint8)] * 49)
    monkeypatch.setattr(M, "encode", lambda frames, *_: b"mp4" * (len(frames) == 49))
    # EXIF 방향 6 = 돌려서 봐야 하는 사진 — 저장된 가로 사진이 세로 영상이 된다
    buf, exif = io.BytesIO(), Image.Exif()
    exif[0x0112] = 6
    Image.new("RGB", (160, 90)).save(buf, "JPEG", exif=exif)

    async def run() -> list[dict]:
        events = []
        async for ev in M.make(buf.getvalue(), "in", 2, 7, "a.jpg"):
            assert ev["type"] == "done" or (M.running() and E.running())
            events.append(ev)
        return events

    events = asyncio.run(run())
    done = events.pop()
    assert [e["label"] for e in events if e["type"] == "stage"] == [
        "편집 엔진 켜는 중",
        "사진 움직이는 중",
    ]
    assert events[-1] == {"type": "progress", "value": 49, "max": 49}
    assert done.pop("type") == "done" and M.list_results() == [done]
    assert set(done) == {
        "file", "created", "bytes", "move", "label", "model", "seconds", "seed", "width", "height",
        "source_name", "elapsed",
    }  # fmt: skip
    assert (done["file"], done["move"], done["label"]) == ("a_in_s7.mp4", "in", "천천히 확대")
    assert (done["seconds"], done["width"], done["height"]) == (2, 96, 192)
    inputs = [call[1] for call in engine.calls if call[0] == "/prompt"]
    assert inputs == [["photo.png"], ["moved.mp4"]]
    assert E._engine_model == done["model"] == "LTX-2.3 22B"
    assert E.engine_on() and not M.running() and not E.running()


def test_free_make_draws_with_the_given_english(save_folder, fake_engine, monkeypatch) -> None:  # noqa: F811
    """직접 지시 — 받은 영문 지시문으로 그리고(번역하지 않는다), 적은 지시문도 함께 남긴다."""
    engine = fake_engine([{"type": "execution_success"}])
    unloaded: list[int] = []
    graphs: list[str] = []
    draw = M.video_graph
    monkeypatch.setattr(M, "video_graph", lambda m, text, *a, **k: graphs.append(text) or draw(m, text, *a, **k))
    monkeypatch.setattr(M, "unload_all_models", lambda: unloaded.append(1))
    args = {"model": "ltx25", "prompt": " 앞으로 ", "prompt_en": "Forward. ", "last": _png("blue"), "last_name": "b.png"}
    events = asyncio.run(_collect(M.make(_png("red"), "free", 2, 7, "a.png", **args)))
    done = events.pop()
    assert unloaded == [1] and graphs == ["Forward."]
    assert [call[1] for call in engine.calls if call[0] == "/prompt"] == [["first.png", "last.png"]]
    assert done.pop("type") == "done" and M.list_results() == [done]
    assert done["file"] == "a_free_s7.mp4" and done["model"] == "LTX-2.5 22B"
    assert (done["prompt"], done["prompt_en"], done["last_name"]) == ("앞으로", "Forward.", "b.png")
    assert not M.running() and not E.running()


def test_make_failure_or_close_stops_the_engine(save_folder, fake_engine) -> None:  # noqa: F811
    """실행 오류나 도중에 닫힘이면 엔진을 끄고 아무것도 저장하지 않는다. 도는 동안 편집·영상은 받지 않는다."""
    engine = fake_engine([{"type": "execution_error", "exception_message": "oom"}])
    with pytest.raises(EditError, match="^깊이 재기에 실패했습니다: oom$"):
        asyncio.run(_collect(M.make(_png("red"), "in", 2)))
    assert engine.calls[-1] == "kill" and not M.running() and not E.running()

    async def close_early() -> None:
        events = M.make(_png("red"), "in", 2)
        await anext(events)
        for other in (M.make(_png("red"), "in", 2), E.edit(_png("red"), "x", "klein9", 1)):
            with pytest.raises(EditError):
                await anext(other)
        assert M.running() and _gpu.gpu_busy() == "사진 영상 만들기 실행 중 — 완료 후 시도하세요."
        await events.aclose()

    engine = fake_engine([])
    asyncio.run(close_early())
    assert engine.calls == ["kill"] and not M.running() and not E.running()
    assert not save_folder.exists()


def test_options_match_the_config(client, save_folder) -> None:
    """화면이 쓰는 항목만, 움직임은 설정 순서대로 준다."""
    body = client.get("/api/photo/motion/options").json()
    assert set(body) == {"models", "moves", "seconds", "max_prompt", "save_dir"}
    assert [m["name"] for m in body["moves"]] == ["right", "left", "in", "out", "free"]
    assert all(set(m) == {"name", "label"} for m in body["moves"])
    assert body["seconds"] == {"min": 2, "max": 5, "value": 4}
    assert body["save_dir"] == str(save_folder.resolve())
    assert [m["name"] for m in body["models"]] == ["ltx23", "ltx25"]
    assert all(set(m) == {"name", "label", "ready"} for m in body["models"])


def test_post_validates_before_running(client, monkeypatch) -> None:
    """없는 움직임·범위 밖 길이는 400, GPU 가 바쁘면 409, 읽지 못하는 사진은 오류 이벤트."""
    url = "/api/photo/motion"
    for bad in (
        {"move": "up", "seconds": 4},
        {"move": "in", "seconds": 1},
        {"move": "in", "seconds": 6},
        {"move": "in", "seconds": 4, "model": "ltx9"},
        {"move": "in", "seconds": 4, "prompt": "x"},  # 지시문은 직접 지시에서만
        {"move": "free", "seconds": 4, "prompt": " "},
        {"move": "free", "seconds": 4, "prompt": "x" * (M.MAX_PROMPT + 1)},
        {"move": "free", "seconds": 4, "prompt": "앞으로"},  # 번역하지 않은 한글
        {"move": "free", "seconds": 4, "prompt": "앞으로", "prompt_en": "go 앞으로"},
        {"move": "in", "seconds": 4, "prompt_en": "x"},
    ):
        assert client.post(url, data=bad, files=FILE).status_code == 400, bad
    form = {"move": "in", "seconds": 4}
    r = client.post(url, data=form, files={"file": ("a.png", b"x", "image/png")})
    assert _events(r.text) == [{"type": "error", "message": "사진을 읽지 못했습니다"}]
    monkeypatch.setattr(R, "gpu_busy", lambda *_: "바쁨")
    r = client.post(url, data=form, files=FILE)
    assert (r.status_code, r.json()["detail"]) == (409, "바쁨")


def test_translate_route(client, monkeypatch) -> None:
    """번역 결과를 주고, 빈 글은 422, GPU 가 바쁘면 409, 모델을 부르지 못하면 502."""
    url = "/api/photo/motion/translate"
    monkeypatch.setattr(C, "_ask", lambda *_: "Go forward.")
    assert client.post(url, json={"prompt": " 앞으로 "}).json() == {"prompt_en": "Go forward."}
    assert client.post(url, json={"prompt": ""}).status_code == 422

    def fail(*_) -> str:
        raise EditError("실패")

    monkeypatch.setattr(C, "_ask", fail)
    assert client.post(url, json={"prompt": "앞으로"}).status_code == 502
    monkeypatch.setattr(R, "gpu_busy", lambda *_: "바쁨")
    assert client.post(url, json={"prompt": "앞으로"}).status_code == 409


def test_post_streams_events(client, save_folder, monkeypatch) -> None:
    """미리보기는 data URL 로, 끝은 저장한 결과 항목으로 보낸다."""

    async def fake_make(data, move, seconds, seed, source_name, **more):
        assert more == {"model": "ltx25", "prompt": "", "prompt_en": "", "last": None, "last_name": ""}
        info = {"move": move, "seed": seed, "seconds": seconds}
        yield {"type": "stage", "label": "그리는 중"}
        yield {"type": "preview", "jpeg": b"jpeg"}
        yield {"type": "ping"}
        yield {"type": "done", **M._result_item(save_folder / M.save_result(b"mp4", source_name, info))}

    monkeypatch.setattr(M, "make", fake_make)
    r = client.post("/api/photo/motion", data={"move": "out", "seconds": 3, "seed": 1, "model": "ltx25"}, files=FILE)
    stage, preview, done = _events(r.text)
    assert stage == {"type": "stage", "label": "그리는 중"}
    assert preview == {"type": "preview", "image": "data:image/jpeg;base64,anBlZw=="}
    assert done == {"type": "done", **client.get("/api/photo/motion/results").json()["results"][0]}
    assert done["file"] == "a_out_s1.mp4" and done["seconds"] == 3


def test_result_file_routes(client, save_folder) -> None:
    """영상 파일을 주고 지운다 — 없는 이름은 404, 다른 PC 에서는 지울 수 없다."""
    name = M.save_result(b"mp4", "a.png", {"move": "in", "seed": 1})
    url = f"/api/photo/motion/results/{name}"
    r = client.get(url)
    assert (r.status_code, r.content, r.headers["content-type"]) == (200, b"mp4", "video/mp4")
    remote = TestClient(client.app, base_url="http://localhost", client=("10.0.0.5", 50000))
    assert remote.delete(url).status_code == 403
    assert client.delete(url).json() == {"deleted": name}
    assert client.get(url).status_code == client.delete(url).status_code == 404


def test_router_is_registered() -> None:
    from apps.api.main import app

    client = TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000))
    assert client.get("/api/photo/motion/options").status_code == 200
