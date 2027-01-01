"""지시형 사진 편집 — 모델별 실행 구성(노드 그래프) 검증. ComfyUI·GPU 없이 돈다."""

from __future__ import annotations

import asyncio
import io
import json
import os
import shutil
from pathlib import Path

import httpx
import pytest
from PIL import Image

from packages.photo.edit import (
    EditError,
    apply_options,
    build_graph,
    check_loras,
    close_lines,
    delete_result,
    edit,
    edit_config,
    engine_on,
    list_models,
    list_results,
    load_loras,
    load_prompts,
    lora_catalog,
    merge_info,
    save_loras,
    save_prompts,
    save_result,
    save_source,
    set_favorite,
    similar_groups,
    source_path,
    stop_engine,
    tunables,
    used_changes,
)
from packages.photo.edit_translate import to_instruction

MODELS = edit_config()["models"]


@pytest.mark.parametrize("name", list(MODELS))
def test_graph_is_wired(name: str) -> None:
    """설정된 모델마다 그래프가 닫혀 있다 — 모든 연결이 있는 노드를 가리키고 결과 저장으로 끝난다."""
    model = MODELS[name]
    graph, stages = build_graph(model, "source.png", "make it brighter", 7, 1.0)

    assert set(stages) == set(graph)
    for node in graph.values():
        for value in node["inputs"].values():
            if isinstance(value, list):
                assert value[0] in graph and value[1] in (0, 1)
    kinds = [n["class_type"] for n in graph.values()]
    assert kinds.count("SaveImage") == 1 and kinds.count("LoadImage") == 1
    # 양자화 파일(GGUF)은 전용 노드로, 나머지는 기본 노드로 읽는다
    loader = "UnetLoaderGGUF" if model["unet"].endswith(".gguf") else "UNETLoader"
    assert kinds.count(loader) == 1
    # 지시문·시드·단계 수가 그래프에 들어간다
    flat = [v for n in graph.values() for v in n["inputs"].values()]
    assert "make it brighter" in flat and 7 in flat and model["steps"] in flat
    assert ("LoraLoaderModelOnly" in kinds) == ("lora" in model)


@pytest.mark.parametrize("name", list(MODELS))
def test_second_photo_is_added_as_a_reference(name: str) -> None:
    """둘째 사진은 참고 그림으로 더 들어간다 — 한 장만 받는 계열은 받지 않는다."""
    model = MODELS[name]
    multi = next(m["multi"] for m in list_models() if m["name"] == name)
    assert multi == (model["family"] != "longcat")
    if not multi:
        with pytest.raises(EditError):
            build_graph(model, "a.png", "x", 1, 1.0, "b.png")
        return
    one, _ = build_graph(model, "a.png", "x", 1, 1.0)
    two, _ = build_graph(model, "a.png", "x", 1, 1.0, "b.png")
    loads = [n["inputs"]["image"] for n in two.values() if n["class_type"] == "LoadImage"]
    assert loads == ["a.png", "b.png"] and len(two) > len(one)
    # 둘째 사진에서 나온 연결이 조건(지시문 + 참고 그림) 쪽으로 이어진다
    second_id = next(i for i, n in two.items() if n["inputs"].get("image") == "b.png")
    refs = [n for n in two.values() if [second_id, 0] in n["inputs"].values()]
    assert refs and all(
        i in two
        for n in two.values()
        for v in n["inputs"].values()
        if isinstance(v, list) and len(v) == 2
        for i in [v[0]]
    )


def test_seed_and_megapixels_reach_the_graph() -> None:
    """시드와 편집 크기가 바뀌면 그래프도 바뀐다."""
    a, _ = build_graph(MODELS["klein9"], "a.png", "x", 1, 1.0)
    b, _ = build_graph(MODELS["klein9"], "a.png", "x", 2, 0.5)
    noise = [
        n["inputs"]["noise_seed"]
        for g in (a, b)
        for n in g.values()
        if n["class_type"] == "RandomNoise"
    ]
    scale = [
        n["inputs"]["megapixels"]
        for g in (a, b)
        for n in g.values()
        if n["class_type"] == "ImageScaleToTotalPixels"
    ]
    assert noise == [1, 2] and scale == [1.0, 0.5]


def test_unknown_family_is_rejected() -> None:
    with pytest.raises(EditError):
        build_graph({**MODELS["klein9"], "family": "nope"}, "a.png", "x", 1, 1.0)


def test_list_models_reports_every_configured_model() -> None:
    """모델 목록은 설정 순서 그대로이고 화면이 쓰는 항목을 모두 담는다."""
    listed = list_models()
    assert [m["name"] for m in listed] == list(MODELS)
    keys = {"name", "label", "note", "ready", "multi", "params", "lora", "loras"}
    assert all(set(m) == keys for m in listed)
    assert all(m["lora"] == MODELS[m["name"]].get("lora", "") for m in listed)
    # 바꿀 수 있는 값은 기본값이 설정과 같고 범위 안에 있다
    for m in listed:
        params = {p["name"]: p for p in m["params"]}
        assert params["steps"]["value"] == MODELS[m["name"]]["steps"]
        assert all(p["min"] <= p["value"] <= p["max"] for p in params.values())


def test_tunables_follow_the_family() -> None:
    """계열의 그래프에 실제로 쓰이는 값만 바꿀 수 있다."""
    assert set(tunables(MODELS["klein9"])) == {"steps", "megapixels"}
    assert set(tunables(MODELS["qwen"])) == {"steps"}
    assert set(tunables(MODELS["longcat_turbo"])) == {"steps", "cfg", "guidance", "megapixels"}


def test_apply_options_overrides_and_reaches_the_graph() -> None:
    """요청이 준 값이 모델 설정을 덮어쓰고 그래프에 들어간다. 설정 자체는 바뀌지 않는다."""
    before = dict(MODELS["longcat_turbo"])
    model, megapixels = apply_options(MODELS["longcat_turbo"], {"steps": 12, "guidance": 3.5})
    assert (model["steps"], model["guidance"]) == (12, 3.5)
    assert megapixels == edit_config()["megapixels"] and MODELS["longcat_turbo"] == before
    graph, _ = build_graph(model, "a.png", "x", 1, megapixels)
    flat = [v for n in graph.values() for v in n["inputs"].values()]
    assert 12 in flat and 3.5 in flat

    _, megapixels = apply_options(MODELS["klein9"], {"megapixels": 0.5})
    assert megapixels == 0.5
    assert apply_options(MODELS["klein9"], None)[0] == MODELS["klein9"]


@pytest.mark.parametrize("name", list(MODELS))
def test_added_loras_are_chained_onto_the_model(name: str) -> None:
    """붙인 LoRA 는 본체 바로 뒤에 순서대로 이어지고, 세기가 그대로 들어간다."""
    added = [
        {"name": "style.safetensors", "strength": 0.8},
        {"name": "sub\\face.safetensors", "strength": 1.2},
    ]
    plain, _ = build_graph(MODELS[name], "a.png", "x", 1, 1.0)
    graph, stages = build_graph({**MODELS[name], "loras": added}, "a.png", "x", 1, 1.0)

    assert set(stages) == set(graph) and len(graph) == len(plain) + 2
    mine = [
        n["inputs"]
        for n in graph.values()
        if n["class_type"] == "LoraLoaderModelOnly"
        and n["inputs"]["lora_name"] != MODELS[name].get("lora")
    ]
    assert [(i["lora_name"], i["strength_model"]) for i in mine] == [
        (a["name"], a["strength"]) for a in added
    ]
    # 첫 LoRA 는 본체 적재 노드에, 둘째는 첫 LoRA 에 이어진다
    assert graph[mine[0]["model"][0]]["class_type"] in ("UnetLoaderGGUF", "UNETLoader")
    assert graph[mine[1]["model"][0]]["inputs"] is mine[0]


def test_saved_loras_round_trip_and_validation(tmp_path, monkeypatch) -> None:
    """모델별 LoRA 목록은 쓴 대로 돌아오고, 빈 목록이면 그 모델이 빠진다. 잘못된 값은 거절한다."""
    monkeypatch.setattr("packages.photo.edit.loras_file", lambda: tmp_path / "sub" / "loras.json")
    monkeypatch.setattr(
        "packages.photo.edit.lora_files", lambda: ["a.safetensors", "b.safetensors"]
    )
    assert load_loras() == {}

    saved = save_loras("klein9", [{"name": "a.safetensors", "strength": 1}])
    assert saved == [{"name": "a.safetensors", "strength": 1.0}]
    save_loras("qwen", [{"name": "b.safetensors", "strength": 0.5}])
    assert load_loras() == {"klein9": saved, "qwen": [{"name": "b.safetensors", "strength": 0.5}]}
    by_name = {m["name"]: m["loras"] for m in list_models()}
    assert by_name["klein9"] == saved and by_name["qwen8"] == []

    assert save_loras("klein9", []) == [] and "klein9" not in load_loras()

    one = {"name": "a.safetensors", "strength": 1.0}
    for model, loras in (
        ("nope", [one]),  # 없는 모델
        ("qwen", [{"name": "../x.safetensors", "strength": 1.0}]),  # 폴더에 없는 파일
        ("qwen", [one, one]),  # 같은 파일 두 번
        ("qwen", [{"name": "a.safetensors", "strength": 2.5}]),  # 범위 밖 세기
    ):
        with pytest.raises(EditError):
            save_loras(model, loras)
    assert load_loras() == {"qwen": [{"name": "b.safetensors", "strength": 0.5}]}


def _graph_model(loras: list[dict] | None) -> dict:
    """edit() 를 그래프를 만드는 데까지만 돌려 build_graph 가 받은 모델 설정을 돌려준다.

    만든 정보의 loras 도 이 설정의 loras 를 그대로 적는다. 사진은 1x1 PNG, 모델은 klein9.

    Args:
        loras: edit() 의 loras 인자(None 이면 붙여 둔 목록을 쓴다).

    Returns:
        build_graph 에 넘어간 모델 설정 dict.

    Raises:
        EditError: 그래프를 만들기 전에 edit() 가 거절했을 때.
    """
    got: dict = {}

    class Reached(Exception):
        """build_graph 까지 왔다는 표시."""

    def fake_build_graph(model, *args, **kwargs):  # noqa: ARG001
        got.update(model)
        raise Reached

    buf = io.BytesIO()
    Image.new("RGB", (1, 1)).save(buf, "PNG")
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr("packages.photo.edit.build_graph", fake_build_graph)
        events = edit(buf.getvalue(), "make it brighter", "klein9", 1, loras=loras)
        with pytest.raises(Reached):
            asyncio.run(anext(events))
    return got


def test_request_loras_replace_saved_ones_for_that_edit_only(tmp_path, monkeypatch) -> None:
    """요청이 준 LoRA 목록은 붙여 둔 목록 대신 그래프에 쓰이고, 빈 목록이면 아무것도 붙지 않으며, 저장되지 않는다."""
    monkeypatch.setattr("packages.photo.edit.loras_file", lambda: tmp_path / "loras.json")
    monkeypatch.setattr(
        "packages.photo.edit.lora_files", lambda: ["a.safetensors", "b.safetensors"]
    )
    saved = save_loras("klein9", [{"name": "a.safetensors", "strength": 0.5}])

    # 주지 않으면 붙여 둔 목록
    assert _graph_model(None)["loras"] == saved
    # 주면 그 목록만 — 그래프에도 그 LoRA 만 이어진다
    mine = _graph_model([{"name": "b.safetensors", "strength": 1}])
    assert mine["loras"] == [{"name": "b.safetensors", "strength": 1.0}]
    graph, _ = build_graph(mine, "a.png", "x", 1, 1.0)
    names = [n["inputs"]["lora_name"] for n in graph.values() if "lora_name" in n["inputs"]]
    assert "b.safetensors" in names and "a.safetensors" not in names
    # 빈 목록이면 붙여 둔 것도 쓰지 않는다
    assert _graph_model([])["loras"] == []
    # 붙여 둔 목록은 그대로다
    assert load_loras() == {"klein9": saved}


def test_request_loras_are_validated(tmp_path, monkeypatch) -> None:
    """요청이 준 LoRA 목록도 붙여 둘 때와 같은 규칙으로 검사한다 — 없는 파일이면 EditError."""
    monkeypatch.setattr("packages.photo.edit.loras_file", lambda: tmp_path / "loras.json")
    monkeypatch.setattr("packages.photo.edit.lora_files", lambda: ["a.safetensors"])
    one = {"name": "a.safetensors", "strength": 1.0}
    for loras in (
        [{"name": "gone.safetensors", "strength": 1.0}],  # 폴더에 없는 파일
        [one, one],  # 같은 파일 두 번
        [{"name": "a.safetensors", "strength": 2.5}],  # 범위 밖 세기
    ):
        with pytest.raises(EditError):
            _graph_model(loras)
    assert check_loras([one]) == [one]


def test_keep_alone_is_a_prompt(tmp_path, monkeypatch) -> None:
    """바꿀 것이 비어도 지킬 것이 있으면 그 문장만 모델에 넘기고, 둘 다 비면 거절한다."""
    monkeypatch.setattr("packages.photo.edit.loras_file", lambda: tmp_path / "loras.json")
    got: list = []

    class Reached(Exception):
        """build_graph 까지 왔다는 표시."""

    def fake_build_graph(model, *args, **kwargs):  # noqa: ARG001
        got.extend(args)
        raise Reached

    monkeypatch.setattr("packages.photo.edit.build_graph", fake_build_graph)
    buf = io.BytesIO()
    Image.new("RGB", (1, 1)).save(buf, "PNG")
    with pytest.raises(Reached):
        asyncio.run(anext(edit(buf.getvalue(), " ", "klein9", 1, keep="Keep her face")))
    assert "Keep her face." in got
    with pytest.raises(EditError):
        asyncio.run(anext(edit(buf.getvalue(), " ", "klein9", 1, keep=" ")))


def test_lora_catalog_joins_files_with_configured_notes(monkeypatch) -> None:
    """폴더에 있는 파일마다 설정의 설명이 붙는다 — 설정 키는 / 로 적고, 설명이 없으면 기본값이다."""
    notes = {
        "sub/a.safetensors": {"tag": "기능", "note": "용도", "models": ["qwen"], "strength": 0.8}
    }
    monkeypatch.setattr("packages.photo.edit.edit_config", lambda: {"loras": notes})
    monkeypatch.setattr(
        "packages.photo.edit.lora_files", lambda: ["b.safetensors", "sub\\a.safetensors"]
    )
    assert lora_catalog() == [
        {
            "name": "b.safetensors",
            "tag": "",
            "note": "",
            "models": None,
            "strength": 1.0,
            "prompt": "",
        },
        {
            "name": "sub\\a.safetensors",
            "tag": "기능",
            "note": "용도",
            "models": ["qwen"],
            "strength": 0.8,
            "prompt": "",
        },
    ]


def test_configured_lora_notes_name_real_models() -> None:
    """설정에 적은 LoRA 설명의 models 는 설정에 있는 모델 이름이고, 기능 이름(tag)은 한 단어다."""
    for name, info in edit_config()["loras"].items():
        assert name.endswith(".safetensors") and "\\" not in name
        assert info["note"] and set(info.get("models") or []) <= set(MODELS)
        assert info["tag"] and " " not in info["tag"]


def test_apply_options_rejects_bad_values() -> None:
    """그 모델에서 못 바꾸는 값과 범위를 벗어난 값은 거절한다."""
    with pytest.raises(EditError):
        apply_options(MODELS["qwen"], {"guidance": 3.0})
    with pytest.raises(EditError):
        apply_options(MODELS["klein9"], {"steps": 0})
    with pytest.raises(EditError):
        apply_options(MODELS["klein9"], {"megapixels": 4.0})


@pytest.fixture
def save_folder(tmp_path, monkeypatch):
    """결과 저장 폴더를 임시 폴더로 돌린다."""
    monkeypatch.setattr("packages.photo.edit.save_dir", lambda: tmp_path)
    return tmp_path


def _pattern(path: Path, shift: int = 0, flip: bool = False) -> None:
    """가로 줄무늬 그림을 저장한다 — shift 는 밝기만 조금 올리고, flip 은 무늬를 뒤집는다."""
    im = Image.new("L", (64, 64))
    for y in range(64):
        for x in range(64):
            v = (x * 4 + y * 2) % 256
            im.putpixel((x, y), (255 - v if flip else v) // 2 + shift)
    im.save(path)


def test_similar_groups_and_hash_cache(save_folder, monkeypatch) -> None:
    """거의 같은 그림만 묶고(favorite 포함, 깨진 파일은 건너뜀), 해시는 캐시해 다시 계산하지 않는다."""
    (save_folder / "favorite").mkdir()
    _pattern(save_folder / "a.png")
    _pattern(save_folder / "b.png", shift=3)
    _pattern(save_folder / "other.png", flip=True)
    _pattern(save_folder / "favorite" / "c.png", shift=5)
    (save_folder / "broken.png").write_bytes(b"x")

    assert similar_groups() == [["a.png", "b.png", "c.png"]]
    cache = json.loads((save_folder / "hashes.json").read_text(encoding="utf-8"))
    assert sorted(cache) == ["a.png", "b.png", "c.png", "other.png"]

    def fail(path):
        if path.name == "broken.png":  # 캐시에 없는 깨진 파일은 매번 다시 열어 본다
            raise OSError
        raise AssertionError("캐시가 있는데 다시 계산했다")

    monkeypatch.setattr("packages.photo.edit._dhash", fail)
    assert similar_groups() == [["a.png", "b.png", "c.png"]]

    (save_folder / "b.png").unlink()
    assert similar_groups() == [["a.png", "c.png"]]
    cache = json.loads((save_folder / "hashes.json").read_text(encoding="utf-8"))
    assert "b.png" not in cache


def test_save_result_names_by_source_and_seed(save_folder) -> None:
    """저장 폴더에 원본이름_s시드.png 로 저장하고, 이름이 겹쳐도 덮어쓰지 않는다."""
    first = save_result(b"one", "trip/photo 1.webp", 42, {})
    assert first == "photo 1_s42.png"
    assert (save_folder / first).read_bytes() == b"one"

    # 같은 원본을 같은 시드로 또 만들면 끝에 -2, -3 을 붙인다 — favorite 로 옮겨 둔 것과도 겹치지 않는다
    assert save_result(b"two", "photo 1.webp", 42, {}) == "photo 1_s42-2.png"
    set_favorite(first, True)
    assert save_result(b"3", "photo 1.webp", 42, {}) == "photo 1_s42-3.png"
    assert (save_folder / "favorite" / first).read_bytes() == b"one"
    # 앞서 만든 결과를 원본으로 쓰면 시드(와 겹침 번호)만 바꾼다 — 시드 꼴이 아닌 끝은 그대로 둔다
    assert save_result(b"x", "photo 1_s42.png", 7, {}) == "photo 1_s7.png"
    assert save_result(b"x", "photo 1_s42-2.png", 8, {}) == "photo 1_s8.png"
    assert save_result(b"x", "ABC-123.jpg", 9, {}) == "ABC-123_s9.png"
    assert save_result(b"x", "a_small.jpg", 9, {}) == "a_small_s9.png"
    # 파일 이름에 못 쓰는 글자는 바꾸고, 이름이 비면 photo 로 한다
    assert save_result(b"x", "a*b?.png", 1, {}) == "a_b__s1.png"
    assert save_result(b"x", " . ", 1, {}) == "photo_s1.png"
    assert save_result(b"x", "_s5.png", 1, {}) == "photo_s1-2.png"


def test_saved_prompts_round_trip(tmp_path, monkeypatch) -> None:
    """저장한 지시문은 파일이 없으면 빈 목록이고, 쓴 목록을 그대로(한글도) 돌려준다."""
    path = tmp_path / "sub" / "prompts.json"
    monkeypatch.setattr("packages.photo.edit.prompts_file", lambda: path)
    assert load_prompts() == []

    prompts = [{"title": "해변", "change": "Change the background.", "keep": ""}]
    save_prompts(prompts)
    assert load_prompts() == prompts
    assert "해변" in path.read_text(encoding="utf-8")


def test_close_lines_ends_each_instruction_with_a_period() -> None:
    """문장 부호 없이 끝나는 줄에만 마침표를 붙이고, 빈 줄·끝난 문장·이어지는 줄은 그대로 둔다."""
    assert close_lines("Add a hat\nRemove the bag") == "Add a hat.\nRemove the bag."
    assert close_lines("Add a hat. \n\nIs it red?") == "Add a hat.\n\nIs it red?"
    assert close_lines("Keep the face,\nthe pose") == "Keep the face,\nthe pose."
    assert close_lines('Write "SALE!"\nWrite "OPEN"') == 'Write "SALE!"\nWrite "OPEN".'
    assert close_lines("") == ""


def test_to_instruction_sends_rules_and_returns_trimmed_answer(monkeypatch) -> None:
    """한글 메모는 종류에 맞는 안내·예시와 함께 번역 모델에 가고, 답은 앞뒤 공백을 떼어 돌려준다."""
    sent = {}

    class Reply:
        """Ollama 답을 흉내 낸다."""

        def __init__(self, content: str) -> None:
            self.content = content

        def raise_for_status(self) -> None:
            pass

        def json(self) -> dict:
            return {"message": {"content": self.content}}

    def fake_post(url, json, timeout):  # noqa: ARG001
        sent.update(json)
        return Reply("  Keep the background unchanged.\n")

    monkeypatch.setattr("packages.photo.edit_translate.httpx.post", fake_post)
    assert to_instruction(" 배경은 그대로 ", "keep") == "Keep the background unchanged."
    assert sent["think"] is False and sent["messages"][-1]["content"] == "배경은 그대로"
    assert "STAY THE SAME" in sent["messages"][0]["content"]

    # 빈 답은 오류로 알린다
    monkeypatch.setattr("packages.photo.edit_translate.httpx.post", lambda *a, **k: Reply(" "))
    with pytest.raises(EditError):
        to_instruction("배경을 해변으로", "change")


def test_delete_result_removes_only_plain_png_names(save_folder) -> None:
    """폴더 안의 .png 파일 이름만 지운다 — 폴더를 벗어나는 이름과 없는 파일은 거절한다."""
    name = save_result(b"one", "photo.webp", 1, {})
    (save_folder / "keep.txt").write_text("x")
    source = save_source(b"photo", "png")  # 원본 폴더의 사진은 결과가 아니다
    for bad in ("../" + name, "keep.txt", "klein9/" + name, "nothing.png", source):
        with pytest.raises(EditError):
            delete_result(bad)
    delete_result(name)
    assert not (save_folder / name).exists() and (save_folder / "keep.txt").exists()


def test_sources_are_stored_once_and_results_list_their_info(save_folder) -> None:
    """원본은 내용이 같으면 한 벌만 두고, 결과 목록은 만든 정보를 붙여 주며, 안 쓰는 원본은 지운다."""
    source = save_source(b"photo", "jpeg")
    assert save_source(b"photo", "jpeg") == source
    assert save_source(b"other", "png") != source
    assert [p.name for p in (save_folder / "sources").iterdir() if p.suffix == ".jpeg"] == [source]
    assert source_path(source).read_bytes() == b"photo"
    for bad in ("../x.png", "abc.jpeg", ""):
        with pytest.raises(EditError):
            source_path(bad)

    first = save_result(b"1", "a.jpg", 1, {"model": "klein9", "source": source})
    # 만든 정보는 저장 폴더 아래 info 에 둔다
    info = save_folder / "info" / f"{Path(first).stem}.json"
    assert info.is_file() and [p.name for p in save_folder.glob("*.*")] == [first]
    second = save_result(b"2", "b.jpg", 2, {"model": "qwen", "source": source})
    (save_folder / "plain.png").write_bytes(b"3")  # 만든 정보가 없는 결과(그림으로 읽히지 않는다)
    Image.new("RGB", (3, 2)).save(save_folder / "real.png")  # 만든 정보가 없는 그림
    listed = {r["file"]: r for r in list_results()}
    assert set(listed) == {first, second, "plain.png", "real.png"}
    assert listed[first]["model"] == "klein9" and listed[first]["source"] == source
    assert listed["plain.png"]["bytes"] == 1
    assert set(listed["plain.png"]) == {"file", "created", "favorite", "bytes"}
    # 만든 정보가 없어도 크기는 그림에서 읽는다
    assert (listed["real.png"]["width"], listed["real.png"]["height"]) == (3, 2)
    (save_folder / "real.png").unlink()

    # 둘째 사진으로만 쓰인 원본도 그 결과를 지울 때 함께 지운다
    person = save_source(b"person", "png")
    pair = save_result(b"4", "c.jpg", 3, {"model": "qwen", "source": source, "source2": person})
    delete_result(pair)
    assert not (save_folder / "sources" / person).exists() and source_path(source).is_file()

    # 같은 원본을 쓰는 결과가 남아 있으면 원본을 두고, 마지막 결과를 지울 때 함께 지운다
    delete_result(first)
    assert source_path(source).is_file()
    assert not info.exists()
    delete_result(second)
    with pytest.raises(EditError):
        source_path(source)
    assert [r["file"] for r in list_results()] == ["plain.png"]


def test_list_results_in_pages(save_folder) -> None:
    """limit·after 로 최근 것부터 나눠 받고, origin 으로 만든 화면을 가린다. 없는 after 는 빈 목록이다."""
    infos = [
        {"model": "qwen"},
        {"model": "qwen", "merge": {"mode": "text"}},
        {"model": "klein9"},
        {"model": "qwen", "source2": "p.png"},
        {"model": "qwen"},
    ]
    names = []
    for i, info in enumerate(infos):  # 뒤에 만든 것이 더 최근이게 만든 때를 벌려 둔다
        names.append(save_result(b"x", f"{i}.png", i, info))
        os.utime(save_folder / names[-1], (1000 + i, 1000 + i))
    (save_folder / "plain.png").write_bytes(b"x")  # 만든 정보가 없는 가장 오래된 결과
    os.utime(save_folder / "plain.png", (1, 1))

    def files(**kwargs) -> list[str]:
        return [r["file"] for r in list_results(**kwargs)]

    newest_first = [*reversed(names), "plain.png"]
    assert files() == newest_first
    assert files(limit=2) == newest_first[:2]
    assert files(limit=2, after=newest_first[1]) == newest_first[2:4]
    assert files(after="none.png") == []
    assert files(origin="edit") == [names[4], names[2], names[0]]
    assert files(origin="merge") == [names[3], names[1]]
    assert files(limit=1, after=names[4], origin="edit") == [names[2]]


def test_broken_info_only_affects_its_own_result(save_folder) -> None:
    """정보 파일 하나가 깨져도 그 결과만 정보 없이 나오고, 지시문 목록·삭제도 돈다."""
    source, lone = save_source(b"photo", "png"), save_source(b"lone", "png")
    good = save_result(_png("red"), "a.png", 1, {"model": "qwen", "change": "a", "source": lone})
    bad = save_result(_png("red"), "b.png", 2, {"model": "qwen", "change": "b", "source": source})
    side = save_folder / "info" / f"{Path(bad).stem}.json"
    text = side.read_text(encoding="utf-8")
    side.write_text(text[:20], encoding="utf-8")

    for _ in range(2):  # 캐시에서 다시 읽어도 같다
        listed = {r["file"]: r for r in list_results()}
        assert listed[good]["change"] == "a"
        # 정보 없는 결과처럼 크기는 그림에서 읽는다
        assert set(listed[bad]) == {"file", "created", "favorite", "bytes", "width", "height"}
    assert used_changes() == ["a"]

    # 깨진 정보가 무엇을 쓰는지 모르므로, 그것이 남아 있는 동안에는 원본을 지우지 않는다
    delete_result(good)
    assert source_path(lone).is_file() and source_path(source).is_file()
    delete_result(bad)
    assert list_results() == [] and not side.exists()


def test_list_results_cache_follows_changes(save_folder, monkeypatch) -> None:
    """바뀌지 않은 결과는 다시 읽지 않고, 정보 고쳐 쓰기·favorite 이동·삭제는 바로 목록에 보인다."""
    from packages.photo import edit as E

    name = save_result(b"x", "a.png", 1, {"model": "qwen", "change": "a", "width": 1, "height": 1})
    Image.new("RGB", (3, 2)).save(save_folder / "plain.png")
    before = list_results()

    def fail(*args, **kwargs):  # noqa: ARG001
        raise AssertionError("바뀌지 않았는데 다시 읽었다")

    with monkeypatch.context() as mp:
        mp.setattr(E.Image, "open", fail)
        mp.setattr(Path, "read_text", fail)
        assert list_results() == before

    side = save_folder / "info" / f"{Path(name).stem}.json"
    side.write_text(json.dumps({"model": "qwen", "change": "rewritten"}), encoding="utf-8")
    assert {r["file"]: r.get("change") for r in list_results()} == {
        name: "rewritten",
        "plain.png": None,
    }
    Image.new("RGB", (30, 20)).save(save_folder / "plain.png")
    assert {r["file"]: r.get("width") for r in list_results()}["plain.png"] == 30

    set_favorite(name, True)
    moved = {r["file"]: r for r in list_results()}[name]
    assert moved["favorite"] is True and moved["change"] == "rewritten"
    assert set(E._info_cache) <= {save_folder / "favorite" / name, save_folder / "plain.png"}

    delete_result(name)
    assert [r["file"] for r in list_results()] == ["plain.png"]
    assert set(E._info_cache) == {save_folder / "plain.png"}


def test_only_sources_are_cached_by_the_browser(save_folder) -> None:
    """원본은 이름이 내용의 해시라 오래 갖고 있게 하고, 이름이 다시 쓰일 수 있는 결과에는 헤더가 없다."""
    from fastapi.testclient import TestClient

    from apps.api.main import app

    client = TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000))
    source, name = save_source(_png("red"), "png"), save_result(_png("red"), "a.png", 1, {})
    r = client.get(f"/api/photo/edit/sources/{source}")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "private, max-age=31536000, immutable"
    r = client.get(f"/api/photo/edit/results/{name}")
    assert r.status_code == 200 and "cache-control" not in r.headers
    r = client.get("/api/photo/edit/sources/0123456789abcdef.png")
    assert r.status_code == 404 and "cache-control" not in r.headers


def test_used_changes_are_recent_first_and_distinct(save_folder) -> None:
    """지시 편집 결과의 바꿀 것만 최근 것부터 한 번씩 — 사진 합성 결과와 바꿀 것이 빈 결과는 빠진다."""
    infos = [
        {"model": "qwen", "change": "a"},
        {"model": "qwen", "change": "b"},
        {"model": "qwen", "change": "m", "merge": {"mode": "text"}},
        {"model": "qwen", "change": ""},
        {"model": "qwen", "change": "a"},
    ]
    for i, info in enumerate(infos):  # 뒤에 만든 것이 더 최근이게 만든 때를 벌려 둔다
        name = save_result(b"x", f"{i}.png", i, info)
        os.utime(save_folder / name, (1000 + i, 1000 + i))
    assert used_changes() == ["a", "b"]


def test_set_favorite_moves_result_with_its_info_and_back(save_folder) -> None:
    """favorite 로 옮기면 결과와 만든 정보가 함께 가고, 목록·원본은 그대로이며, 되돌리면 저장 폴더로 간다."""
    source = save_source(b"photo", "png")
    name = save_result(b"1", "a-b.png", 5, {"model": "klein9", "source": source})
    info = f"{Path(name).stem}.json"
    before = list_results()[0]
    assert before["favorite"] is False

    for _ in range(2):  # 이미 옮긴 것을 또 옮겨도 그대로다
        set_favorite(name, True)
        assert (save_folder / "favorite" / name).read_bytes() == b"1"
        assert (save_folder / "favorite" / "info" / info).is_file()
        assert not (save_folder / name).exists()
        assert not (save_folder / "info" / info).exists()
        assert list_results() == [{**before, "favorite": True}]

    set_favorite(name, False)
    assert (save_folder / name).is_file() and list_results() == [before]
    assert (save_folder / "info" / info).is_file()

    # favorite 에 있는 결과도 지울 수 있고, 안 쓰는 원본도 함께 지운다
    set_favorite(name, True)
    delete_result(name)
    assert list_results() == [] and not (save_folder / "sources" / source).exists()
    with pytest.raises(EditError):
        set_favorite(name, True)


def test_stop_engine_is_harmless_when_off_and_refused_while_editing(monkeypatch) -> None:
    """엔진이 꺼져 있으면 끄기는 포트 정리만 하고, 편집이 도는 중이면 거절한다."""
    swept: list[int] = []
    monkeypatch.setattr("packages.photo.edit._kill_port", swept.append)
    assert not engine_on()
    stop_engine()
    assert swept == [int(edit_config()["comfy_port"])] and not engine_on()

    monkeypatch.setattr("packages.photo.edit._running", True)
    with pytest.raises(EditError):
        stop_engine()
    assert len(swept) == 1


def _png(color: str) -> bytes:
    """테스트용 작은 PNG 파일 내용."""
    buf = io.BytesIO()
    Image.new("RGB", (4, 4), color).save(buf, "PNG")
    return buf.getvalue()


def test_merge_info_keeps_state_and_server_keys_win(save_folder) -> None:
    """합성 상태는 그대로 두고 서버 키가 이기며, 파일이 없는 키는 빠지고 사진은 sources 에 생긴다."""
    bg, cut = _png("red"), _png("blue")
    state = {
        "mode": "cutout",
        "x": 0.5,
        "bg": "fake",
        "bg_name": "fake",
        "target": "fake",
        "cut": "x",
    }
    files = {"bg": (bg, "room.png"), "cut": (cut, "cut.png")}
    out = merge_info(state, files, {"bg": "png", "cut": "png"})
    assert out["mode"] == "cutout" and out["x"] == 0.5
    assert out["bg_name"] == "room.png" and "target" not in out and "target_name" not in out
    assert "cut_name" not in out
    assert source_path(out["bg"]).read_bytes() == bg and source_path(out["cut"]).read_bytes() == cut
    assert state["bg"] == "fake"  # 받은 객체는 건드리지 않는다


def test_delete_result_keeps_merge_sources_used_by_other_results(save_folder) -> None:
    """합성 원본(bg·target·cut)은 다른 결과가 쓰는 동안 남고, 마지막으로 쓰던 결과를 지우면 함께 지워진다."""
    merge = merge_info(
        {},
        {
            "bg": (_png("red"), "a.png"),
            "target": (_png("green"), "b.png"),
            "cut": (_png("blue"), ""),
        },
        {"bg": "png", "target": "png", "cut": "png"},
    )
    first = save_result(b"1", "a.png", 1, {"model": "qwen", "merge": merge})
    # 둘째 결과는 배경 원본을 일반 source 로 쓴다 — 다섯 자리 어디서든 쓰이면 남아야 한다
    second = save_result(b"2", "a.png", 2, {"model": "qwen", "source": merge["bg"]})
    delete_result(first)
    assert source_path(merge["bg"]).is_file()
    for key in ("target", "cut"):
        with pytest.raises(EditError):
            source_path(merge[key])
    delete_result(second)
    with pytest.raises(EditError):
        source_path(merge["bg"])
    assert list_results() == []


def test_merge_request_validation(monkeypatch) -> None:
    """merge 가 JSON 객체가 아니거나 너무 길면 GPU 를 건드리기 전에 400 을 낸다."""
    from fastapi.testclient import TestClient

    from apps.api.main import app
    from apps.api.routers import photo

    loops: list[bool] = []

    def not_busy(*_) -> str:
        """이벤트 루프 밖(스레드)에서 불렸는지 적고, 도는 잡이 없다고 답한다."""
        try:
            asyncio.get_running_loop()
            loops.append(True)
        except RuntimeError:
            loops.append(False)
        return ""

    monkeypatch.setattr(photo, "gpu_busy", not_busy)
    client = TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000))
    form = {"prompt": "x", "model": "klein9"}
    files = {"file": ("a.png", _png("red"), "image/png")}
    for bad in ("not json", "[1, 2]", '"s"', "1", " " * (photo.MAX_MERGE + 1)):
        r = client.post("/api/photo/edit", data={**form, "merge": bad}, files=files)
        assert r.status_code == 400, bad
    assert loops and not any(loops)


class _FakeEngine:
    """편집 엔진(ComfyUI) 흉내 — 프로세스·HTTP·웹소켓을 대신하고, 시킨 소식을 차례로 내준다."""

    def __init__(self, work: Path, messages: list) -> None:
        self.work, self.messages, self.calls = work, list(messages), []

    def popen(self, cmd, **kwargs):  # noqa: ARG002
        """프로세스 띄우기 대신 자신을 돌려준다."""
        self.calls.append("popen")
        return self

    def poll(self) -> None:
        """늘 살아 있다."""

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc) -> None:
        pass

    async def get(self, url: str):
        """기동 확인과 실행 기록 — 기록에는 만들어 둔 결과 그림을 적는다."""
        self.calls.append(url)
        image = {"subfolder": "", "filename": "r.png"}
        return httpx.Response(200, json={"p1": {"outputs": {"9": {"images": [image]}}}})

    async def post(self, url: str, json: dict):
        """그래프 받기 — 입력 폴더에 둔 사진을 적고 결과 그림을 만든다."""
        self.graph = json["prompt"]
        self.calls.append((url, sorted(p.name for p in (self.work / "in").iterdir())))
        Image.new("RGB", (6, 5)).save(self.work / "out" / "r.png")
        return httpx.Response(200, json={"prompt_id": "p1"})

    async def recv(self):
        """다음 소식 — dict 는 이 실행의 소식으로 싸서 주고, 예외는 던진다."""
        msg = self.messages.pop(0)
        if isinstance(msg, Exception):
            raise msg
        if isinstance(msg, bytes):
            return msg
        return json.dumps({"type": msg["type"], "data": {"prompt_id": "p1", **msg}})


@pytest.fixture
def fake_engine(tmp_path, monkeypatch):
    """edit() 를 가짜 엔진으로 끝까지 돌릴 수 있게 한다 — 소식 목록을 주면 엔진을 돌려주는 함수."""
    from packages.photo import edit as E

    work = tmp_path / "work"
    cfg = {**edit_config(), "work_dir": str(work), "comfy_dir": str(tmp_path), "comfy_args": []}
    monkeypatch.setattr(E, "edit_config", lambda: cfg)
    monkeypatch.setattr(E, "save_dir", lambda: tmp_path / "save")
    monkeypatch.setattr(E, "loras_file", lambda: tmp_path / "loras.json")
    monkeypatch.setattr(E, "_engine", None)
    monkeypatch.setattr(E, "_engine_log", None)
    monkeypatch.setattr(E, "_engine_model", None)

    def make(messages: list) -> _FakeEngine:
        engine = _FakeEngine(work, messages)

        def kill() -> None:
            engine.calls.append("kill")
            if E._engine_log is not None:
                E._engine_log.close()
            E._engine = E._engine_log = E._engine_model = None

        monkeypatch.setattr(E, "_kill_engine", kill)
        monkeypatch.setattr(E.subprocess, "Popen", engine.popen)
        monkeypatch.setattr(E.httpx, "AsyncClient", lambda **_: engine)
        monkeypatch.setattr(E, "connect", lambda *_, **__: engine)
        return engine

    yield make
    if E._engine_log is not None:
        E._engine_log.close()


async def _collect(events) -> list[dict]:
    """편집 이벤트를 끝까지 모은다."""
    return [ev async for ev in events]


def test_edit_streams_events_saves_result_and_reuses_engine(fake_engine, tmp_path) -> None:
    """이벤트 순서와 저장한 정보가 정해진 대로이고, 끝난 뒤 엔진은 켜 둔 채 다음 편집이 다시 쓴다."""
    from packages.photo import edit as E

    graph, _ = build_graph(MODELS["klein9"], "source.png", "x", 7, 1.0, "source2.png")
    load, draw = (
        next(i for i, n in graph.items() if n["class_type"] == kind)
        for kind in ("VAELoader", "SamplerCustomAdvanced")
    )
    messages = [
        {"type": "executing", "node": load},
        {"type": "executing", "node": load},  # 같은 단계는 다시 알리지 않는다
        {"type": "progress", "prompt_id": "other", "value": 9, "max": 9},  # 다른 실행의 소식
        {"type": "executing", "node": draw},
        TimeoutError(),
        {"type": "progress", "value": 1, "max": 4},
        b"\0\0\0\1\0\0\0\1jpeg",
        {"type": "execution_success"},
    ]
    engine = fake_engine(messages)
    red, blue = _png("red"), _png("blue")
    merge = {"mode": "text"}
    events = asyncio.run(
        _collect(
            edit(red, "a hat", "klein9", 7, {"steps": 3}, "a.png", "face", blue, "b.png",
                 merge=merge, merge_files={"bg": (red, "a.png")})
        )
    )  # fmt: skip
    done = events.pop()
    assert events == [
        {"type": "stage", "label": "편집 엔진 켜는 중"},
        {"type": "stage", "label": "모델 올리는 중"},
        {"type": "stage", "label": "그리는 중"},
        {"type": "ping"},
        {"type": "progress", "value": 1, "max": 4},
        {"type": "preview", "jpeg": b"jpeg"},
    ]
    assert list(done) == [
        "type", "png", "file", "width", "height", "seed", "seconds", "stages",
    ]  # fmt: skip
    assert (done["type"], done["file"], done["seed"]) == ("done", "a_s7.png", 7)
    assert (done["width"], done["height"]) == (6, 5)
    assert [label for label, _ in done["stages"]] == [ev["label"] for ev in events[:3]]
    assert engine.calls == [
        "kill", "popen", "/system_stats", ("/prompt", ["source.png", "source2.png"]), "/history/p1",
    ]  # fmt: skip
    assert "a hat. face." in [n["inputs"].get("text") for n in engine.graph.values()]

    saved = tmp_path / "save"
    assert (saved / "a_s7.png").read_bytes() == done["png"]
    info = json.loads((saved / "info" / "a_s7.json").read_text(encoding="utf-8"))
    assert info.pop("seconds") >= 0
    source = save_source(red, "png")
    assert list(info.items()) == list(
        {
            "model": "klein9",
            "label": MODELS["klein9"]["label"],
            "change": "a hat",
            "keep": "face",
            "seed": 7,
            "options": {"steps": 3, "megapixels": edit_config()["megapixels"]},
            "lora": "",
            "loras": [],
            "source": source,
            "source_name": "a.png",
            "width": 6,
            "height": 5,
            "source2": save_source(blue, "png"),
            "source2_name": "b.png",
            "merge": {"mode": "text", "bg": source, "bg_name": "a.png"},
        }.items()
    )
    assert not (engine.work / "in").exists() and not (engine.work / "out").exists()
    assert engine_on() and E._engine_model == "klein9" and not E.running()

    # 켜 둔 엔진을 다시 쓴다 — 띄우는 단계가 없고, 이름이 겹치면 번호를 붙인다
    engine.calls.clear()
    engine.messages = [{"type": "execution_success"}]
    again = asyncio.run(_collect(edit(red, "a hat", "klein9", 7, source_name="a.png")))
    assert [(ev["type"], ev["file"]) for ev in again] == [("done", "a_s7-2.png")]
    assert engine.calls == [("/prompt", ["source.png"]), "/history/p1"]


def test_edit_failure_or_close_stops_the_engine(fake_engine, tmp_path, monkeypatch) -> None:
    """실행 오류·연결 실패·도중에 닫힘이면 엔진을 끄고 작업 폴더를 비우며 아무것도 저장하지 않는다."""
    from packages.photo import edit as E

    for message, text in (
        ({"type": "execution_error", "exception_message": "oom"}, "편집에 실패했습니다: oom"),
        ({"type": "execution_interrupted"}, "편집이 중단됐습니다"),
        (OSError("gone"), "편집 엔진과 주고받다 실패했습니다: gone"),
    ):
        engine = fake_engine([message])
        with pytest.raises(EditError) as e:
            asyncio.run(_collect(edit(_png("red"), "x", "klein9", 1)))
        assert str(e.value) == text
        assert engine.calls[-1] == "kill" and not E.running() and not engine_on()
        assert not (engine.work / "in").exists()

    # 다 그린 뒤 저장에 실패해도 같다
    engine = fake_engine([{"type": "execution_success"}])
    with monkeypatch.context() as mp:
        mp.setattr(E, "save_result", lambda *_: (_ for _ in ()).throw(OSError("full")))
        with pytest.raises(EditError, match="^편집 엔진과 주고받다 실패했습니다: full$"):
            asyncio.run(_collect(edit(_png("red"), "x", "klein9", 1)))
    assert engine.calls[-1] == "kill" and not E.running() and not engine_on()
    shutil.rmtree(tmp_path / "save")  # 원본은 결과보다 먼저 저장된다

    async def close_early() -> None:
        events = edit(_png("red"), "x", "klein9", 1)
        assert (await anext(events))["type"] == "stage" and E.running()
        with pytest.raises(EditError):  # 도는 동안 다른 편집은 받지 않는다
            await anext(edit(_png("red"), "x", "klein9", 1))
        await events.aclose()

    engine = fake_engine([])
    asyncio.run(close_early())
    assert engine.calls == ["kill"] and not E.running()
    assert not (tmp_path / "save").exists()


def test_hold_keeps_other_edits_out(fake_engine) -> None:
    """엔진을 잡아 둔 동안에는 그래프가 돌지 않는 사이에도 다른 편집과 엔진 끄기를 거절하고, 놓으면 풀린다."""
    from packages.photo import edit as E

    fake_engine([])
    with pytest.raises(RuntimeError), E.hold():
        assert E.running() and E.engine_info()["running"]
        with pytest.raises(EditError, match="다른 편집이"):
            asyncio.run(_collect(edit(_png("red"), "x", "klein9")))
        with pytest.raises(EditError, match="엔진을 끌 수 없습니다"):
            E.stop_engine()
        raise RuntimeError  # 도중에 실패해도 놓는다
    assert not E.running()


def test_run_graph_reads_the_saved_file_not_the_input_video(fake_engine, monkeypatch) -> None:
    """영상은 받은 내용 그대로 입력 폴더에 두고, 실행 기록에 함께 적힌 입력 영상을 결과로 잘못 집지 않는다."""
    from packages.photo import edit as E

    engine = fake_engine([{"type": "execution_success"}])
    given: list[bytes] = []

    async def get(url: str):
        """읽은 영상(type input)이 저장한 결과보다 먼저 적힌 실행 기록."""
        if url.startswith("/history"):
            given.append((engine.work / "in" / "moved.mp4").read_bytes())
        outputs = {
            "1": {"images": [{"subfolder": "", "filename": "moved.mp4", "type": "input"}]},
            "9": {"images": [{"subfolder": "", "filename": "r.png", "type": "output"}]},
        }
        return httpx.Response(200, json={"p1": {"outputs": outputs}})

    monkeypatch.setattr(engine, "get", get)
    events = asyncio.run(
        _collect(
            E.run_graph("m", {}, {}, {"moved.mp4": b"mp4"}, lambda data, _: {"data": data}, "시험")
        )
    )
    assert given == [b"mp4"]
    assert events[-1]["type"] == "done" and events[-1]["data"].startswith(b"\x89PNG")
