"""사진 → 영상 — 크기·길이 계산, 노드 그래프, 결과 저장, 라우트 검증. ComfyUI·GPU 없이 돈다."""

from __future__ import annotations

import asyncio
import io
import json
import os
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from apps.api.routers import _gpu
from apps.api.routers import motion as R
from packages.photo import edit as E
from packages.photo import motion as M
from packages.photo.edit import EditError
from tests.test_photo_edit import _collect, _png, fake_engine  # noqa: F401 — 가짜 엔진 fixture

FILE = {"file": ("a.png", _png("red"), "image/png")}


@pytest.fixture
def save_folder(tmp_path, monkeypatch) -> Path:
    """결과 저장 폴더를 임시 폴더로 돌린다."""
    folder = tmp_path / "motion"
    cfg = {**M.motion_config(), "save_dir": str(folder)}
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


def test_crop_view_cuts_the_place_the_camera_looks_at() -> None:
    """자리와 크기대로 자른다 — 사진 비율이 달라도 가운데 기준으로 영상 비율에 맞추고, 사진 밖으로 나가지 않는다."""
    photo = Image.linear_gradient("L").rotate(90).resize((1000, 500))  # 왼쪽에서 오른쪽으로 밝기가 한결같이 변한다
    slope = photo.getpixel((900, 250)) - photo.getpixel((100, 250))

    def edges(x: float, size: float) -> tuple[float, float]:
        """정사각형(가로 250~750)으로 자른 장면의 왼쪽·오른쪽 끝이 사진의 어디인지(가로 화소)."""
        view = M.crop_view(photo, 128, 128, {"x": x, "size": size})
        assert view.size == (128, 128)
        start = photo.getpixel((100, 250))
        return tuple(100 + (view.getpixel((c, 64)) - start) / slope * 800 for c in (0, 127))

    for x, size, expected in ((0.5, 1, (250, 750)), (0, 0.8, (250, 650)), (1, 0.8, (350, 750)), (0.5, 0.8, (300, 700))):
        assert edges(x, size) == pytest.approx(expected, abs=8), (x, size)


def test_moves_start_and_end_where_the_name_says() -> None:
    """왼쪽→오른쪽은 왼쪽에서, 확대는 전체에서 시작하고, 반대 움직임은 두 장면이 뒤바뀐 것이다."""
    moves = {m["name"]: m for m in M.motion_config()["moves"]}
    assert moves["right"]["start"]["x"] < moves["right"]["end"]["x"]
    assert moves["in"]["start"]["size"] > moves["in"]["end"]["size"]
    for a, b in (("right", "left"), ("in", "out")):
        assert (moves[a]["start"], moves[a]["end"]) == (moves[b]["end"], moves[b]["start"])


def test_graph_is_wired() -> None:
    """모든 연결이 있는 노드를 가리키고, 두 장면·지시문·시드·크기가 제자리에 들어가며, 소리는 붙이지 않는다."""
    graph, stages = M.build_graph("start.png", "end.png", "slide right", 7, 960, 544, 97)
    cfg = M.motion_config()
    assert set(stages) == set(graph)
    links = [v for n in graph.values() for v in n["inputs"].values() if isinstance(v, list)]
    assert all(node_id in graph and out in (0, 1, 2) for node_id, out in links)

    def one(kind: str) -> dict:
        """그 종류의 하나뿐인 노드의 입력."""
        (node,) = [n for n in graph.values() if n["class_type"] == kind]
        return node["inputs"]

    def source(link: list) -> dict:
        """연결이 가리키는 노드."""
        return graph[link[0]]

    assert one("UnetLoaderGGUF") == {"unet_name": cfg["unet"]}
    assert one("DualCLIPLoader") == {
        "clip_name1": cfg["clip"],
        "clip_name2": cfg["connectors"],
        "type": "ltxv",
    }
    text = one("LTXVConditioning")
    assert source(text["positive"])["inputs"]["text"] == "slide right"
    assert source(text["negative"])["inputs"]["text"] == cfg["negative_prompt"]
    guider = one("CFGGuider")
    guide, crop = one("LTXVAddGuide"), one("LTXVCropGuides")
    assert (guide["positive"][1], guide["negative"][1]) == (0, 1)
    assert source(guide["positive"]) == source(guide["negative"])
    assert source(guide["positive"])["class_type"] == "LTXVConditioning"
    for user in (guider, crop):
        assert source(user["positive"])["class_type"] == "LTXVAddGuide"
        assert user["negative"] == [user["positive"][0], 1] and user["positive"][1] == 0
    # 첫 장면은 영상의 처음에, 끝 장면은 마지막 프레임의 안내로 들어간다
    for user, name in ((one("LTXVImgToVideoInplace"), "start.png"), (guide, "end.png")):
        assert source(source(user["image"])["inputs"]["image"])["inputs"]["image"] == name
    assert source(guide["latent"])["class_type"] == "LTXVImgToVideoInplace"
    assert guide["frame_idx"] == -1
    mixed = one("LTXVConcatAVLatent")["video_latent"]
    assert source(mixed)["class_type"] == "LTXVAddGuide" and mixed[1] == 2
    # 영상 VAE 와 소리 VAE 가 뒤바뀌지 않는다
    first, decode = one("LTXVImgToVideoInplace"), one("VAEDecodeTiled")
    assert source(first["vae"])["inputs"]["vae_name"] == cfg["vae"]
    assert guide["vae"] == first["vae"]
    assert source(decode["vae"])["inputs"]["vae_name"] == cfg["vae"]
    audio = one("LTXVEmptyLatentAudio")
    assert source(audio["audio_vae"])["inputs"]["vae_name"] == cfg["audio_vae"]
    empty = one("EmptyLTXVLatentVideo")
    assert (empty["width"], empty["height"], empty["length"]) == (960, 544, 97)
    assert audio["frames_number"] == 97
    assert one("RandomNoise")["noise_seed"] == 7
    # 그린 것에서 영상(첫 출력)만 꺼내, 안내 그림을 떼어 낸 것(셋째 출력)을 풀어 저장한다
    assert source(crop["latent"])["class_type"] == "LTXVSeparateAVLatent" and crop["latent"][1] == 0
    assert source(decode["samples"])["class_type"] == "LTXVCropGuides" and decode["samples"][1] == 2
    assert set(one("CreateVideo")) == {"images", "fps"} and one("CreateVideo")["fps"] == 24.0
    # 같은 요청을 되풀이해도 저장 이름이 달라 결과가 새로 나온다
    again, _ = M.build_graph("start.png", "end.png", "slide right", 7, 960, 544, 97)
    prefixes = [
        n["inputs"]["filename_prefix"]
        for g in (graph, again)
        for n in g.values()
        if n["class_type"] == "SaveVideo"
    ]
    assert len(set(prefixes)) == 2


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


def test_make_runs_on_the_edit_engine(save_folder, fake_engine) -> None:  # noqa: F811
    """편집 엔진으로 그래프를 돌려 결과를 저장하고, 엔진은 켜 둔 채 모델 이름을 알린다."""
    engine = fake_engine([{"type": "progress", "value": 1, "max": 8}, {"type": "execution_success"}])
    # EXIF 방향 6 = 돌려서 봐야 하는 사진 — 저장된 가로 사진이 세로 영상이 된다
    buf, exif = io.BytesIO(), Image.Exif()
    exif[0x0112] = 6
    Image.new("RGB", (160, 90)).save(buf, "JPEG", exif=exif)

    async def run() -> list[dict]:
        events = []
        async for ev in M.make(buf.getvalue(), "in", 2, 7, "a.jpg"):
            assert M.running() and E.running()
            events.append(ev)
        return events

    events = asyncio.run(run())
    done = events.pop()
    assert events == [
        {"type": "stage", "label": "편집 엔진 켜는 중"},
        {"type": "progress", "value": 1, "max": 8},
    ]
    assert done.pop("type") == "done" and M.list_results() == [done]
    assert set(done) == {
        "file", "created", "bytes", "move", "label", "seconds", "seed", "width", "height",
        "source_name", "elapsed",
    }  # fmt: skip
    assert (done["file"], done["move"], done["label"]) == ("a_in_s7.mp4", "in", "천천히 확대")
    assert (done["seconds"], done["width"], done["height"]) == (2, 544, 960)
    texts = [n["inputs"]["text"] for n in engine.graph.values() if "text" in n["inputs"]]
    cfg = M.motion_config()
    assert texts[0].startswith(cfg["moves"][2]["prompt"]) and texts[0].endswith(cfg["prompt"])
    assert E._engine_model == cfg["label"]
    assert E.engine_on() and not M.running() and not E.running()


def test_make_failure_or_close_stops_the_engine(save_folder, fake_engine) -> None:  # noqa: F811
    """실행 오류나 도중에 닫힘이면 엔진을 끄고 아무것도 저장하지 않는다. 도는 동안 편집·영상은 받지 않는다."""
    engine = fake_engine([{"type": "execution_error", "exception_message": "oom"}])
    with pytest.raises(EditError, match="^영상 생성에 실패했습니다: oom$"):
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
    assert set(body) == {"ready", "label", "moves", "seconds", "save_dir"}
    assert [m["name"] for m in body["moves"]] == ["right", "left", "in", "out"]
    assert all(set(m) == {"name", "label"} for m in body["moves"])
    assert body["seconds"] == {"min": 2, "max": 5, "value": 4}
    assert body["save_dir"] == str(save_folder.resolve()) and isinstance(body["ready"], bool)


def test_post_validates_before_running(client, monkeypatch) -> None:
    """없는 움직임·범위 밖 길이는 400, GPU 가 바쁘면 409, 읽지 못하는 사진은 오류 이벤트."""
    url = "/api/photo/motion"
    for bad in ({"move": "up", "seconds": 4}, {"move": "in", "seconds": 1}, {"move": "in", "seconds": 6}):
        assert client.post(url, data=bad, files=FILE).status_code == 400, bad
    form = {"move": "in", "seconds": 4}
    r = client.post(url, data=form, files={"file": ("a.png", b"x", "image/png")})
    assert _events(r.text) == [{"type": "error", "message": "사진을 읽지 못했습니다"}]
    monkeypatch.setattr(R, "gpu_busy", lambda *_: "바쁨")
    r = client.post(url, data=form, files=FILE)
    assert (r.status_code, r.json()["detail"]) == (409, "바쁨")


def test_post_streams_events(client, save_folder, monkeypatch) -> None:
    """미리보기는 data URL 로, 끝은 저장한 결과 항목으로 보낸다."""

    async def fake_run(model, graph, stages, photos, save, what):  # noqa: ARG001
        yield {"type": "stage", "label": "그리는 중"}
        yield {"type": "preview", "jpeg": b"jpeg"}
        yield {"type": "ping"}
        yield {"type": "done", **save(b"mp4", 0.0), "seconds": 9.9, "stages": []}

    monkeypatch.setattr(E, "run_graph", fake_run)
    r = client.post("/api/photo/motion", data={"move": "out", "seconds": 3, "seed": 1}, files=FILE)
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
