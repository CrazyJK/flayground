"""translate_text 엔진 선택 단위 테스트 (모델 호출 없이 — LLM·NLLB 는 가짜로 대체)."""

import pytest

from packages.indexer import translate
from packages.indexer.db import connect, init_schema

_CFG = {
    "models": {"translator": "nllb-test", "translator_llm": "llm-test", "llm": "search-test"},
    "indexing": {"translate_min_ratio": 0.3, "translate_max_ratio": 3.0},
}
_SRC = "今年も帰ってきた義姉さん"


def test_release_drops_nllb(monkeypatch):
    """올려 둔 NLLB 를 내려놓는다 — 다음 폴백 번역 때 다시 올리게 비워 둔다."""
    monkeypatch.setattr(translate, "_MODEL", object())
    monkeypatch.setattr(translate, "_TOKENIZER", object())
    translate.release()
    assert translate._MODEL is None and translate._TOKENIZER is None


@pytest.fixture
def conn(tmp_path):
    c = connect(path=tmp_path / "translate_test.db")
    init_schema(c)
    yield c
    c.close()


@pytest.fixture
def engines(monkeypatch):
    """LLM·NLLB 를 가짜로 바꾸고 호출 기록을 돌려준다. llm_out 으로 LLM 응답을 조절."""
    calls = {"llm": [], "nllb": [], "llm_out": "올해도 돌아온 형수님"}

    def fake_llm(text, target="ko", model=None):
        calls["llm"].append(model)
        return calls["llm_out"]

    def fake_nllb(texts, target="ko"):
        calls["nllb"].append(list(texts))
        return ["돌아온 형수" for _ in texts]

    monkeypatch.setattr(translate, "load_config", lambda: _CFG)
    monkeypatch.setattr(translate, "_llm_translate", fake_llm)
    monkeypatch.setattr(translate, "_translate_batch", fake_nllb)
    return calls


def test_llm_is_primary_and_cached(conn, engines):
    assert translate.translate_text(conn, _SRC) == "올해도 돌아온 형수님"
    assert engines["llm"] == ["llm-test"]
    assert engines["nllb"] == []
    # 같은 원문은 캐시에서 — LLM 을 다시 부르지 않는다
    assert translate.translate_text(conn, _SRC) == "올해도 돌아온 형수님"
    assert engines["llm"] == ["llm-test"]


def test_falls_back_to_nllb_when_llm_fails(conn, engines):
    engines["llm_out"] = None
    assert translate.translate_text(conn, _SRC) == "돌아온 형수"
    assert engines["nllb"] == [[_SRC]]


def test_nllb_only_skips_translator_llm(conn, engines):
    assert translate.translate_text(conn, _SRC, nllb_only=True) == "돌아온 형수"
    assert engines["llm"] == []
    # 엔진별로 캐시 키가 달라 NLLB 결과가 LLM 번역으로 재사용되지 않는다
    assert translate.translate_text(conn, _SRC) == "올해도 돌아온 형수님"
