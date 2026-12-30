"""packages.photo.portrait 단위 테스트 — 소스 묶기·점수·자르기 범위·조합 만들기(모델은 바꿔 끼운다)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from packages.photo import cutout as C
from packages.photo import face as F
from packages.photo import portrait as P
from packages.photo import refine as R


def test_group_sources_pairs_photo_and_video_of_same_name() -> None:
    got = P.group_sources(["IMG_1.JPG", "IMG_1.MOV", "talk.mp4", "solo.jpg", "note.txt"])
    assert got == [
        {"name": "IMG_1", "kind": "live", "image": "IMG_1.JPG", "video": "IMG_1.MOV"},
        {"name": "solo.jpg", "kind": "photo", "image": "solo.jpg", "video": None},
        {"name": "talk.mp4", "kind": "video", "image": None, "video": "talk.mp4"},
    ]


def test_frontal_score_drops_as_nose_moves_toward_an_eye() -> None:
    eyes = [[100, 100], [200, 100]]
    front = P.frontal_score(np.array([*eyes, [150, 150]], np.float32))
    turned = P.frontal_score(np.array([*eyes, [175, 150]], np.float32))
    side = P.frontal_score(np.array([*eyes, [200, 150]], np.float32))
    assert front == pytest.approx(1.0)
    assert turned == pytest.approx(0.5)
    assert side == 0.0


def test_quality_score_prefers_big_sharp_frontal_faces() -> None:
    best = P.quality_score(400, 600, 1.0)
    assert 0 < best <= 1
    assert P.quality_score(100, 600, 1.0) < best  # 작은 얼굴
    assert P.quality_score(400, 30, 1.0) < best  # 흐린 얼굴
    assert P.quality_score(400, 600, 0.2) < best  # 옆얼굴
    assert P.quality_score(800, 600, 1.0) == pytest.approx(best)  # 충분히 크면 더 오르지 않는다


def test_crop_box_is_square_and_stays_inside_the_photo() -> None:
    # 가운데 얼굴 — 얼굴 크기의 2배 정사각형
    assert P.crop_box([400, 300, 500, 400], 1000, 800, 2.0) == (350, 250, 550, 450)
    # 귀퉁이 얼굴 — 사진 안으로 민다
    assert P.crop_box([0, 0, 100, 100], 1000, 800, 2.0) == (0, 0, 200, 200)
    # 사진보다 큰 범위 — 사진의 짧은 변으로 줄인다
    x1, y1, x2, y2 = P.crop_box([400, 300, 700, 600], 1000, 800, 6.0)
    assert (x2 - x1, y2 - y1) == (800, 800) and y1 == 0 and 0 <= x1 <= 200


def test_variant_key_names_every_setting() -> None:
    assert P.variant_key("crop", 2.2, 1, 2, "gpen") == "crop22_b1_s2_gpen"
    assert P.variant_key("whole", 2.2, 0, 0, "") == "whole_b0_s0_none"


def test_match_similarity_takes_the_closest_reference() -> None:
    refs = np.eye(3, dtype=np.float32)[:2]
    assert P.match_similarity(np.array([0, 1, 0], np.float32), refs) == pytest.approx(1.0)
    assert P.match_similarity(np.array([0, 0, 1], np.float32), refs) == pytest.approx(0.0)


@pytest.fixture
def workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """임시 폴더를 소스·결과·작업 폴더로 쓰고, 후보 하나(still)를 훑어 둔 상태로 만든다."""
    cfg = {
        "source_dir": str(tmp_path / "sources"),
        "result_dir": str(tmp_path / "results"),
        "enhanced_dir": str(tmp_path / "enhanced"),
        "work_dir": str(tmp_path / "work"),
        "person_min_face": 32,
        "blur_ratio": 0.6,
    }
    monkeypatch.setattr(P, "portrait_config", lambda: cfg)
    (tmp_path / "sources").mkdir()
    (tmp_path / "sources" / "a.jpg").write_bytes(b"x")
    work = P._source_work("a.jpg")
    work.mkdir(parents=True)
    frame = np.full((200, 300, 3), 90, np.uint8)
    (work / "still.png").write_bytes(P._encode(frame, ".png"))
    cand = {"id": "still", "t": None, "frame": None, "box": [100, 50, 180, 130], "score": 0.5}
    (work / "scan.json").write_text(json.dumps({"scanned": 1, "candidates": [cand]}))
    # 모델 대신 — 4배 키우기는 픽셀 반복, 얼굴 복원은 그대로 돌려주며 부른 횟수만 센다
    calls = {"upscale": 0, "restore": 0}

    def upscale(rgb: np.ndarray, stale: Any = None) -> np.ndarray:
        calls["upscale"] += 1
        return rgb.repeat(4, 0).repeat(4, 1)

    def restore(rgb: np.ndarray, keep: Any = None, model: str = "") -> tuple[np.ndarray, int]:
        calls["restore"] += 1
        return rgb, 1

    monkeypatch.setattr(C, "upscale", upscale)
    monkeypatch.setattr(F, "restore_faces", restore)
    monkeypatch.setattr(F, "face_models", lambda: {"gpen": "x"})
    monkeypatch.setattr(P, "_test_calls", calls, raising=False)
    return tmp_path


def test_make_variants_builds_every_combination_once(workspace: Path) -> None:
    events: list[dict[str, Any]] = []
    P.make_variants("a.jpg", "still", "crop", 2.0, [0, 1], [0, 1, 2], ["", "gpen"], events.append)
    assert [e["type"] for e in events] == ["variant"] * 12
    assert len({e["key"] for e in events}) == 12
    # 얼굴 크기 80 의 2배 = 160 정사각형, 선명하게 2 는 그 2배
    sizes = {e["enhance"]: (e["width"], e["height"]) for e in events}
    assert sizes == {0: (160, 160), 1: (160, 160), 2: (320, 320)}
    out = P.variant_file("a.jpg", "still", "crop20_b1_s2_gpen")
    assert P._read_rgb(out).shape == (320, 320, 3)
    # 4배 키우기는 밝기 단계마다 한 번, 얼굴 복원은 (밝기, 모델)마다 키운 것·안 키운 것 한 번씩
    assert P._test_calls == {"upscale": 2, "restore": 4}

    # 다시 부르면 만들어 둔 것을 그대로 알리고 모델을 부르지 않는다
    again: list[dict[str, Any]] = []
    P.make_variants("a.jpg", "still", "crop", 2.0, [0, 1], [0, 1, 2], ["", "gpen"], again.append)
    assert len(again) == 12 and P._test_calls == {"upscale": 2, "restore": 4}


def test_make_variants_rejects_bad_values(workspace: Path) -> None:
    for args in (
        ("side", 2.0, [0], [0], [""]),
        ("crop", 9.0, [0], [0], [""]),
        ("crop", 2.0, [3], [0], [""]),
        ("crop", 2.0, [0], [3], [""]),
        ("crop", 2.0, [0], [0], ["nope"]),
    ):
        with pytest.raises(P.PortraitError):
            P.make_variants("a.jpg", "still", *args, lambda ev: None)


def test_keep_copies_chosen_variants_and_results_can_be_deleted(workspace: Path) -> None:
    P.make_variants("a.jpg", "still", "whole", 2.0, [0], [0], [""], lambda ev: None)
    saved = P.keep_variants("a.jpg", "still", ["whole_b0_s0_none"])
    assert saved == ["a-still-whole_b0_s0_none.png"]
    assert [r["file"] for r in P.list_results()] == saved
    with pytest.raises(P.PortraitError):
        P.result_file("../a.jpg")
    P.delete_result(saved[0])
    assert P.list_results() == []


def test_delete_source_removes_files_and_work_but_keeps_results(workspace: Path) -> None:
    P.make_variants("a.jpg", "still", "whole", 2.0, [0], [0], [""], lambda ev: None)
    saved = P.keep_variants("a.jpg", "still", ["whole_b0_s0_none"])
    work = P._source_work("a.jpg")
    # 라이브 포토 — 사진과 영상을 함께 지운다
    for name in ("b.jpg", "b.mov"):
        (workspace / "sources" / name).write_bytes(b"x")

    P.delete_source("a.jpg")
    P.delete_source("b")
    assert list((workspace / "sources").iterdir()) == []
    assert not work.exists()
    assert [r["file"] for r in P.list_results()] == saved  # 보관한 사진은 남는다
    with pytest.raises(P.PortraitError):
        P.delete_source("a.jpg")


def test_delete_source_is_refused_while_a_scan_runs(workspace: Path) -> None:
    with P._SCAN_LOCK, pytest.raises(P.PortraitError):
        P.delete_source("a.jpg")
    assert (workspace / "sources" / "a.jpg").is_file()


def test_person_box_wraps_the_mask_with_margin_inside_the_photo() -> None:
    mask = np.zeros((200, 300), bool)
    assert P.person_box(mask) is None
    mask[50:150, 100:140] = True
    assert P.person_box(mask, 0.0) == (100, 50, 140, 150)
    assert P.person_box(mask, 0.1) == (90, 40, 150, 160)  # 긴 변 100 의 10%
    mask[0:150, 100:140] = True
    assert P.person_box(mask, 0.1)[1] == 0  # 사진 밖으로 나가지 않는다


def test_person_of_face_picks_the_box_whose_top_is_at_the_face() -> None:
    behind = [0, 0, 300, 600]  # 뒤에 선 큰 사람 — 앞사람의 얼굴이 이 상자 안에도 든다
    front = [100, 200, 220, 600]
    boxes = np.array([behind, front], np.float32)
    assert P.person_of_face(boxes, [140, 210, 180, 260]) == (100, 200, 220, 600)
    assert P.person_of_face(boxes, [40, 10, 80, 60]) == (0, 0, 300, 600)
    assert P.person_of_face(boxes, [400, 10, 440, 60]) is None
    assert P.pad_box((100, 200, 220, 600), 300, 620, 0.1) == (60, 160, 260, 620)


def test_extract_person_crops_the_clicked_person_and_keeps_chosen(
    workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo = np.full((200, 300, 3), 90, np.uint8)
    (workspace / "sources" / "a.jpg").write_bytes(P._encode(photo, ".jpg"))
    clicks: list[tuple[float, float]] = []

    def select(rgb: np.ndarray, points: list[tuple[float, float]]) -> np.ndarray:
        clicks.extend(points)
        mask = np.zeros(rgb.shape[:2], bool)
        mask[50:150, 100:140] = True
        return mask

    monkeypatch.setattr(C, "_select_clicked", select)
    monkeypatch.setattr(P, "detect_faces", lambda rgb, min_face=0.0: [])

    got = P.extract_person("a.jpg", None, 0.4, 0.5)
    assert clicks == [(0.4, 0.5)]
    assert got["note"] == ""  # 사진 하나뿐이라 다른 장면이 없다
    assert [(c["id"], c["width"], c["height"]) for c in got["items"]] == [("scene", 80, 140)]
    assert P.load_picks("a.jpg") == got
    assert P._read_rgb(P.pick_file("a.jpg", "scene")).shape == (140, 80, 3)
    with pytest.raises(P.PortraitError):
        P.pick_file("a.jpg", "../scan")
    # 보관 — 누른 자리가 이름에 들어간다
    assert P.keep_picks("a.jpg", ["scene"]) == ["a-scene-4050.png"]
    assert [r["file"] for r in P.list_results()] == ["a-scene-4050.png"]
    with pytest.raises(P.PortraitError):
        P.extract_person("a.jpg", None, 1.5, 0.5)


def test_extract_person_marks_blurry_video_frames(
    workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import cv2

    rng = np.random.default_rng(0)
    sharp = rng.integers(0, 255, (200, 300, 3), dtype=np.uint8)  # 잔무늬 = 또렷한 프레임
    soft = cv2.GaussianBlur(sharp, (0, 0), 4)  # 같은 장면이 흔들린 프레임
    (workspace / "sources" / "a.jpg").write_bytes(P._encode(sharp, ".png"))
    (workspace / "sources" / "a.mov").write_bytes(b"video")
    monkeypatch.setattr(P, "_video_info", lambda path: (1.0, 30))

    def select(rgb: np.ndarray, points: list[tuple[float, float]]) -> np.ndarray:
        mask = np.zeros(rgb.shape[:2], bool)
        mask[50:150, 100:140] = True
        return mask

    face = {"box": [110, 55, 130, 75], "embedding": np.ones(4, np.float32) / 2}
    found = {"box": face["box"], "sim": 0.9, "score": 0.5}

    def frames(path: Path, refs: Any, cfg: Any, use: Any, on_progress: Any, stopped: Any) -> None:
        use(3, 0.1, sharp, found)
        use(9, 0.3, soft, {**found, "score": 0.4})

    monkeypatch.setattr(C, "_select_clicked", select)
    monkeypatch.setattr(C, "person_boxes", lambda rgb: np.array([[100, 50, 140, 150]], np.float32))
    monkeypatch.setattr(P, "detect_faces", lambda rgb, min_face=0.0: [face])
    monkeypatch.setattr(P, "_each_best_frame", frames)

    got = P.extract_person("a", None, 0.4, 0.5)
    assert [(c["id"], c["blurry"]) for c in got["items"]] == [
        ("scene", False),  # 사진은 견줄 것이 없어 표시하지 않는다
        ("f00000003", False),
        ("f00000009", True),
    ]
    assert got["items"][2]["sharp"] < got["items"][1]["sharp"] * 0.6


def test_keep_all_picks_follows_choices_and_skips_blurry_otherwise(workspace: Path) -> None:
    def put_picks(name: str, blurry: dict[str, bool]) -> None:
        (workspace / "sources" / name).write_bytes(b"x")
        folder = P._source_work(name) / "picks"
        folder.mkdir(parents=True)
        # 흐린 것만 표시한다 — 표시가 없는 그림은 흐리지 않은 것으로 본다
        items = [{"id": i, **({"blurry": True} if b else {})} for i, b in blurry.items()]
        for i in blurry:
            (folder / f"{i}.png").write_bytes(b"png")
        (folder / "picks.json").write_text(json.dumps({"point": [0.4, 0.5], "items": items}))

    picks = {"scene": False, "f00000001": False, "f00000002": True}
    for name in ("b.jpg", "c.jpg", "d.jpg"):
        put_picks(name, picks)

    # a.jpg 는 뽑아 둔 것이 없고, b 는 고른 대로(흐린 것도), c 는 건너뛰고, d 는 흐리지 않은 것 전부
    saved = P.keep_all_picks({"b.jpg": ["f00000002"], "c.jpg": [], "gone.jpg": ["scene"]})
    assert saved == ["b-f00000002-4050.png", "d-scene-4050.png", "d-f00000001-4050.png"]
    assert {r["file"] for r in P.list_results()} == set(saved)


def test_list_sources_opens_only_changed_videos(
    workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """영상 길이는 파일이 바뀔 때만 다시 재고, 열지 못한 영상은 기억하지 않으며, 없어진 것은 잊는다."""
    opened: list[str] = []

    def video_info(path: Path) -> tuple[float, int]:
        opened.append(path.name)
        if path.name == "bad.mov":
            raise P.PortraitError("x")
        return 10.0, len(path.read_bytes()) * 10

    monkeypatch.setattr(P, "_video_info", video_info)
    video, bad = workspace / "sources" / "v.mov", workspace / "sources" / "bad.mov"
    video.write_bytes(b"12")
    bad.write_bytes(b"1")

    def durations() -> dict[str, float | None]:
        return {s["name"]: s["duration"] for s in P.list_sources()}

    assert durations() == durations() == {"a.jpg": None, "bad.mov": None, "v.mov": 2.0}
    assert opened == ["bad.mov", "v.mov", "bad.mov"]
    video.write_bytes(b"123")
    assert durations()["v.mov"] == 3.0
    video.unlink()
    assert "v.mov" not in durations() and P._durations == {}


def test_keeping_scans_the_source_folder_once(
    workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """여러 그림·조합을 보관해도 소스 폴더는 한 번만 묶는다."""
    folder = P._source_work("a.jpg") / "picks"
    folder.mkdir()
    ids = ["scene", "f00000001", "f00000002"]
    for i in ids:
        (folder / f"{i}.png").write_bytes(b"png")
    items = [{"id": i} for i in ids]
    (folder / "picks.json").write_text(json.dumps({"point": [0.4, 0.5], "items": items}))
    P.make_variants("a.jpg", "still", "whole", 2.0, [0, 1], [0], [""], lambda ev: None)

    calls: list[int] = []
    real = P.group_sources
    monkeypatch.setattr(P, "group_sources", lambda names: calls.append(1) or real(names))
    for keep in (
        lambda: P.keep_picks("a.jpg", ids),
        lambda: P.keep_all_picks({}),
        lambda: P.keep_variants("a.jpg", "still", ["whole_b0_s0_none", "whole_b1_s0_none"]),
    ):
        calls.clear()
        assert len(keep()) >= 2 and calls == [1]


def test_gpu_check_runs_off_the_event_loop(monkeypatch: pytest.MonkeyPatch) -> None:
    """SSE 라우트의 GPU 확인은 이벤트 루프 밖에서 돌고, 바쁘면 그대로 409 를 준다."""
    from fastapi.testclient import TestClient

    from apps.api.main import app
    from apps.api.routers import portrait

    on_loop: list[bool] = []

    def busy(*_: str) -> str:
        try:
            asyncio.get_running_loop()
            on_loop.append(True)
        except RuntimeError:
            on_loop.append(False)
        return "바쁨"

    monkeypatch.setattr(portrait, "gpu_busy", busy)
    client = TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000))
    values = {"bright": [0], "enhance": [0], "face": [""]}
    for path, body in (
        ("extract", {"name": "a", "x": 0.5, "y": 0.5}),
        ("scan", {"name": "a"}),
        ("variants", {"name": "a", "id": "still", **values}),
        ("results/enhance", {"file": "a.png", **values}),
    ):
        r = client.post(f"/api/portrait/{path}", json=body)
        assert (r.status_code, r.json()["detail"]) == (409, "바쁨")
    assert on_loop == [False] * 4


def test_enhance_result_builds_once_keeps_chosen_and_is_cleaned_up(workspace: Path) -> None:
    photo = np.full((40, 60, 3), 90, np.uint8)
    (P.result_dir() / "a-scene-4050.png").write_bytes(P._encode(photo, ".png"))
    file, args = "a-scene-4050.png", ([0, 1], [0, 2], ["", "gpen"])

    events: list[dict[str, Any]] = []
    P.enhance_result(file, *args, events.append)
    assert [e["type"] for e in events] == ["variant"] * 8
    assert {(e["enhance"], e["width"], e["height"]) for e in events} == {(0, 60, 40), (2, 120, 80)}
    assert P._test_calls == {"upscale": 2, "restore": 4}
    again: list[dict[str, Any]] = []
    P.enhance_result(file, *args, again.append)
    assert again == events and P._test_calls == {"upscale": 2, "restore": 4}

    key = "whole_b1_s2_gpen"
    work = P.enhanced_variant_file(file, key)
    assert P._read_rgb(work).shape == (80, 120, 3)
    assert [r["saved"] for r in P.list_results()] == [0]
    saved = P.keep_enhanced(file, [key])
    assert saved == ["a-scene-4050-whole_b1_s2_gpen.png"]
    assert [r["saved"] for r in P.list_results()] == [1]  # 목록이 저장한 장수를 알려 준다

    for bad_file, bad_key in (("../a.png", key), (file, "../x"), (file, "whole_b2_s0_none")):
        with pytest.raises(P.PortraitError):
            P.enhanced_variant_file(bad_file, bad_key)
    with pytest.raises(P.PortraitError):
        P.enhance_result(file, [3], [0], [""], events.append)

    P.delete_result(file)
    assert not work.parent.exists()
    assert (P.enhanced_dir() / saved[0]).is_file()  # 저장한 것은 남는다


def test_unknown_source_and_candidate_are_rejected(workspace: Path) -> None:
    with pytest.raises(P.PortraitError):
        P.load_candidates("../secret.jpg")
    with pytest.raises(P.PortraitError):
        P.candidate_file("a.jpg", "f1", "face")
    with pytest.raises(P.PortraitError):
        P.variant_file("a.jpg", "still", "crop20_b0_s0_none")


def test_allowed_enhances_follows_upscale_limits():
    """사진 크기에 쓸 수 있는 선명하게 값 — 작은 사진은 전부, 커질수록 큰 배율부터 빠진다."""
    from packages.photo import cutout as C

    assert P.allowed_enhances(100, 100) == [0, 1, 2, 4]
    # 4배 결과가 출력 한도를 넘는 크기 — 4배만 빠진다
    side = int((C.MAX_UPSCALE_OUT / 16) ** 0.5) + 10
    assert P.allowed_enhances(side, side) == [0, 1, 2]
    # 2배 결과도 한도를 넘는 크기 — 크기 그대로까지만
    side = int((C.MAX_UPSCALE_OUT / 4) ** 0.5) + 10
    assert side * side <= C.MAX_UPSCALE_IN
    assert P.allowed_enhances(side, side) == [0, 1]
    # 입력 한도를 넘으면 끔만
    side = int(C.MAX_UPSCALE_IN**0.5) + 10
    assert P.allowed_enhances(side, side) == [0]


def test_add_source_saves_photos_without_pairing_or_overwriting(workspace: Path) -> None:
    one = P._encode(np.full((20, 30, 3), 10, np.uint8), ".png")
    two = P._encode(np.full((20, 30, 3), 200, np.uint8), ".png")
    (P.source_dir() / "clip.mov").write_bytes(b"v")
    assert P.add_source("new.PNG", one) == "new.png"
    assert (P.source_dir() / "new.png").read_bytes() == one
    # 같은 파일은 다시 저장하지 않고, 이름만 같은 다른 사진은 덮어쓰지 않는다
    assert P.add_source("new.png", one) == "new.png"
    assert P.add_source("new.png", two) == "new-2.png"
    # 이름이 같은 영상과 라이브 포토로 묶이지 않는다
    assert P.add_source("CLIP.png", one) == "CLIP-2.png"
    # 라이브 포토의 사진을 다시 올리면 그 소스의 이름을 준다
    (P.source_dir() / "live.png").write_bytes(one)
    (P.source_dir() / "live.mov").write_bytes(b"v")
    assert P.add_source("live.png", one) == "live"
    # 폴더 밖으로 나가지 않는다
    assert P.add_source("..\\..\\out.png", one) == "out.png"
    before = sorted(p.name for p in P.source_dir().iterdir())
    for name, data in (("a.txt", one), ("bad.png", b"x"), ("", one)):
        with pytest.raises(P.PortraitError):
            P.add_source(name, data)
    assert sorted(p.name for p in P.source_dir().iterdir()) == before


# --- 얼굴 개선(packages.photo.refine) — 얼굴 검출과 모델 호출은 바꿔 끼운다 ---

REFINE_CFG = {
    "api_url": "https://example.invalid/images",
    "models": [
        {"id": "m", "label": "M", "short": "mm", "zdr": True, "max_refs": 2, "resolutions": ["1K", "2K"]},
        {"id": "keeps", "label": "K", "short": "kk", "zdr": False, "max_refs": 1, "resolutions": ["1K"]},
    ],
    "key_env": "FLAY_TEST_NO_SUCH_KEY",
    "key_file": "no-such-key-file",
    "resolution": "2K",
    "margin": 2.0,
    "timeout_sec": 1,
    "prompt": "p",
}


def test_paste_back_keeps_the_photo_when_the_drawn_face_is_the_same() -> None:
    photo = np.random.default_rng(0).integers(0, 255, (300, 400, 3), np.uint8)
    box = (100, 50, 300, 250)
    drawn = photo[50:250, 100:300].repeat(2, 0).repeat(2, 1)  # 같은 그림을 2배로 돌려받은 셈
    kps = np.array([[170, 120], [230, 120], [200, 150], [180, 180], [220, 180]], np.float32)
    out = R.paste_back(photo, box, drawn, kps, None)
    assert out.shape == photo.shape
    assert np.abs(out.astype(int) - photo).max() <= 2
    # 다섯 점이 제자리면 돌리거나 옮기지 않는다
    drawn_kps = (kps - [100, 50]) * 2
    out = R.paste_back(photo, box, drawn, kps, drawn_kps)
    assert np.abs(out[100:200, 150:250].astype(int) - photo[100:200, 150:250]).mean() <= 8
    # 범위 밖은 건드리지 않는다
    white = np.full_like(drawn, 255)
    out = R.paste_back(photo, box, white, kps, None)
    assert (out[:50] == photo[:50]).all() and (out[150, 200] == 255).all()


def test_build_request_sends_images_as_data_urls_and_denies_training() -> None:
    models: Any = REFINE_CFG["models"]
    body = R.build_request(models[0], "fix", "1K", [b"a", b"b"])
    assert body["model"] == "m" and body["prompt"] == "fix" and body["resolution"] == "1K"
    urls = [ref["image_url"]["url"] for ref in body["input_references"]]
    assert urls == ["data:image/jpeg;base64,YQ==", "data:image/jpeg;base64,Yg=="]
    assert body["provider"] == {"data_collection": "deny", "zdr": True}
    body = R.build_request(models[1], "fix", "1K", [b"a"])
    assert body["model"] == "keeps"
    assert body["provider"] == {"data_collection": "deny", "zdr": False}


@pytest.fixture
def refining(workspace: Path, monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """보관한 사진 두 장을 두고, 얼굴 검출과 모델 호출을 바꿔 끼운다. 모델에 보낸 본문들을 돌려준다."""
    cfg = {**REFINE_CFG, "result_dir": str(workspace / "refined")}
    monkeypatch.setattr(R, "refine_config", lambda: cfg)
    monkeypatch.setattr(R, "api_key", lambda: "k")
    photo = np.full((200, 300, 3), 90, np.uint8)
    for name in ("one.png", "two.png"):
        (P.result_dir() / name).write_bytes(P._encode(photo, ".png"))
    face = {
        "box": [100.0, 50.0, 180.0, 130.0],
        "kps": np.array([[120, 80], [160, 80], [140, 100], [125, 115], [155, 115]], np.float32),
        "score": 0.9,
        "embedding": np.array([1, 0], np.float32),
    }
    monkeypatch.setattr(P, "detect_faces", lambda rgb, min_face=0.0: [face])
    sent: list[dict[str, Any]] = []

    def call(body: dict[str, Any]) -> tuple[np.ndarray, float, str]:
        sent.append(body)
        return np.full((512, 512, 3), 200, np.uint8), 0.03, "Seed"

    monkeypatch.setattr(R, "_call_model", call)
    return sent


def test_refine_run_sends_face_crops_and_saves_three_pictures(
    refining: list[dict[str, Any]],
) -> None:
    target = {"kind": "result", "name": "one.png"}
    meta = R.run(target, [{"kind": "result", "name": "two.png"}], 2.0, "2K", " fix ", "m")
    assert len(refining) == 1 and len(refining[0]["input_references"]) == 2
    assert refining[0]["prompt"] == "fix"
    assert refining[0]["model"] == meta["model"] == "m"
    assert meta["side"] == 160 and (meta["width"], meta["height"]) == (512, 512)
    assert meta["sim_before"] == pytest.approx(1.0) and meta["sim_after"] == pytest.approx(1.0)
    assert meta["cost"] == 0.03 and meta["provider"] == "Seed"
    # 보낸 얼굴은 1024 로 키우고, 붙인 사진은 원래 크기 그대로
    assert P._read_rgb(R.run_file(meta["id"], "in")).shape == (1024, 1024, 3)
    whole = P._read_rgb(R.run_file(meta["id"], "whole"))
    assert whole.shape == (200, 300, 3)
    assert (whole[90, 140] == 200).all() and (whole[0, 0] == 90).all()
    assert R.list_runs() == [meta]

    saved = R.keep(meta["id"], ["face", "whole"])
    name = f"one-refine-{meta['id']}"
    assert saved == [f"{name}-face-mm.png", f"{name}-whole-mm.png"]
    # 인물 뽑기의 결과와 섞이지 않게 따로 둔다
    assert sorted(p.name for p in R.result_dir().iterdir()) == saved
    assert not {r["file"] for r in P.list_results()} & set(saved)
    with pytest.raises(P.PortraitError):
        R.keep(meta["id"], ["in"])
    R.delete_run(meta["id"])
    assert R.list_runs() == []


def test_refine_run_rejects_bad_values_before_sending(
    refining: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    one = {"kind": "result", "name": "one.png"}
    for args in (
        (one, [], 9.0, "2K", "fix", "m"),
        (one, [], 2.0, "4K", "fix", "m"),
        (one, [], 2.0, "2K", "fix", "keeps"),  # 그 모델에 없는 크기
        (one, [one, one], 2.0, "1K", "fix", "keeps"),  # 그 모델의 참조 상한을 넘음
        (one, [], 2.0, "2K", "fix", "unknown"),
        (one, [], 2.0, "2K", "  ", "m"),
        (one, [one, one, one], 2.0, "2K", "fix", "m"),
        ({"kind": "result", "name": "../x.png"}, [], 2.0, "2K", "fix", "m"),
        ({"kind": "else", "name": "one.png"}, [], 2.0, "2K", "fix", "m"),
    ):
        with pytest.raises(P.PortraitError):
            R.run(*args)
    monkeypatch.setattr(R, "api_key", lambda: "")
    with pytest.raises(P.PortraitError):
        R.run(one, [], 2.0, "2K", "fix", "m")
    assert refining == []
