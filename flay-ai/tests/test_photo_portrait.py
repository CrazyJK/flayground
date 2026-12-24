"""packages.photo.portrait 단위 테스트 — 소스 묶기·점수·자르기 범위·조합 만들기(모델은 바꿔 끼운다)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from packages.photo import cutout as C
from packages.photo import face as F
from packages.photo import portrait as P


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
        "work_dir": str(tmp_path / "work"),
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


def test_unknown_source_and_candidate_are_rejected(workspace: Path) -> None:
    with pytest.raises(P.PortraitError):
        P.load_candidates("../secret.jpg")
    with pytest.raises(P.PortraitError):
        P.candidate_file("a.jpg", "f1", "face")
    with pytest.raises(P.PortraitError):
        P.variant_file("a.jpg", "still", "crop20_b0_s0_none")
