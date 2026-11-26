"""rag/router 코드 레벨 보강(정규식 추출) 단위 테스트 — LLM/DB 없이 순수 함수만."""

import packages.rag.router as router
from packages.rag.router import (
    _core_terms,
    _extract_count,
    _extract_meta,
    _extract_tags,
    _summarize_results,
)
from packages.rag.tools import _apply_sort


def test_random_intent_sets_sort_random():
    for q in ("아무거나 10개만 추천해", "랜덤으로 5편", "무작위 추천", "아무 것이나 골라줘", "임의로 3개"):
        assert _extract_meta(q).get("sort") == "random", q


def test_popular_intent_sets_sort_popular():
    for q in ("가장 인기 있는 10개 보여줘", "인기순으로 5개", "많이 본 영상", "베스트 20개", "TOP 10",
              "좋아요 많은 것", "평점 높은 순으로"):
        assert _extract_meta(q).get("sort") == "popular", q


def test_sort_precedence():
    assert _extract_meta("최근 본 것 중 아무거나")["sort"] == "random"
    assert _extract_meta("인기 있는 것 중 아무거나 3개")["sort"] == "random"
    assert _extract_meta("요즘 많이 본 영상")["sort"] == "popular"


def test_non_intent_queries_unaffected():
    assert "sort" not in _extract_meta("2023년 7월 S1 평점 4 이상")
    assert _extract_meta("최근에 본 거")["sort"] == "recent"
    # '재생 5회 이상' 은 min_play 이지 popular 가 아니다
    m = _extract_meta("재생 5회 이상")
    assert m.get("min_play") == 5 and "sort" not in m


def test_extract_count():
    assert _extract_count("아무거나 10개만 추천해") == 10
    assert _extract_count("가장 인기 있는 10개 보여줘") == 10
    assert _extract_count("랜덤 5편") == 5
    assert _extract_count("3건만") == 3
    assert _extract_count("추천해줘") is None
    # 평점 표현의 숫자는 개수로 오해하지 않는다
    assert _extract_count("별점 4개 이상") is None
    assert _extract_count("평점 5개 짜리 아무거나 7개") == 7
    # 상한 100
    assert _extract_count("999개") == 100


def test_core_terms_leaves_only_core_nouns():
    assert _core_terms("아무거나 10개만 추천해") == ""
    assert _core_terms("랜덤으로 5편 골라줘") == ""
    assert _core_terms("2023년 작품 중에서 아무거나") == ""
    assert _core_terms("지금 볼 수 있는 것 중 무작위 3개") == ""
    assert _core_terms("가장 인기 있는 10개 보여줘") == ""
    assert _core_terms("많이 본 영상 순으로 5개") == ""
    # 테마·배우 같은 핵심 명사는 남는다
    assert _core_terms("온천 나오는 거 아무거나 5개") == "온천 나오는"
    assert _core_terms("아무거나 며느리") == "며느리"
    assert _core_terms("가장 인기 있는 온천 영상 5개") == "온천"


def test_summarize_labels():
    def call(sort):
        return [{"function": {"name": "search_videos", "arguments": {"query": "", "sort": sort, "limit": 10}}}]
    results = [{"name": "search_videos", "args": {}, "result": [{"opus": "A"}] * 10}]
    assert _summarize_results(call("random"), results) == "10건을 찾았어요. · 조건: 무작위"
    assert _summarize_results(call("popular"), results) == "10건을 찾았어요. · 조건: 인기순"


def test_apply_sort_random_is_permutation():
    hits = [{"opus": str(i)} for i in range(20)]
    out = _apply_sort(hits, "random")
    assert len(out) == 20
    assert sorted(h["opus"] for h in out) == sorted(h["opus"] for h in hits)


def test_apply_sort_popular_by_usage():
    hits = [
        {"opus": "low", "play": 1, "rank": 0, "like_count": 0},
        {"opus": "high", "play": 40, "rank": 5, "like_count": 12},
        {"opus": "mid", "play": 5, "rank": 3, "like_count": 1},
    ]
    assert [h["opus"] for h in _apply_sort(hits, "popular")] == ["high", "mid", "low"]


def test_extract_tags_groups_or_connectives(monkeypatch):
    # DB 대신 고정 태그 목록(길이 내림차순)으로 대체 — 순수 문자열 로직만 검증(별칭·의미 매칭 끔)
    monkeypatch.setattr(router, "_known_tags", lambda: ["사무실", "온천", "음란", "질펀"])
    monkeypatch.setattr(router, "_tag_aliases", lambda: {})
    monkeypatch.setattr(router, "_tag_semantic_threshold", lambda: 0.0)
    # 선택 접속어로 이어진 태그는 한 OR 그룹, 그 외는 각각 AND 그룹
    assert _extract_tags("사무실이나 온천에서 음란하고 질펀하게") == [
        ["사무실", "온천"],
        ["음란"],
        ["질펀"],
    ]
    for q in ("사무실 또는 온천", "사무실 혹은 온천", "사무실이거나 온천", "사무실이든지 온천"):
        assert _extract_tags(q) == [["사무실", "온천"]], q
    # 접속어 뒤에 태그가 아닌 말이 끼면 짝이 없으므로 묶지 않는다
    assert _extract_tags("온천 아니면 집에서 음란하게") == [["온천"], ["음란"]]
    # 접속어가 없으면 종전대로 전부 AND
    assert _extract_tags("온천 음란") == [["온천"], ["음란"]]


def test_extract_tags_whitespace_and_aliases(monkeypatch):
    """1) 공백 무시('남의거' = '남의 거') 2) tags.description 별칭('외도' → 불륜)."""
    monkeypatch.setattr(router, "_known_tags", lambda: ["남의 거", "초대남", "유부녀", "키스", "불륜"])
    monkeypatch.setattr(router, "_tag_aliases", lambda: {"외도": "불륜"})
    monkeypatch.setattr(router, "_tag_semantic_threshold", lambda: 0.0)
    assert _extract_tags("남의거, 키스, 초대남") == [["남의 거"], ["키스"], ["초대남"]]
    assert _extract_tags("외도하는 유부녀") == [["불륜"], ["유부녀"]]
    # 같은 태그가 이름과 별칭으로 두 번 잡히지 않는다
    assert _extract_tags("불륜 외도") == [["불륜"]]


def test_extract_tags_semantic_fallback(monkeypatch):
    """3) 이름·별칭으로 못 잡은 어절만 의미 매칭, 기준 미만·숫자 어절은 버린다."""
    monkeypatch.setattr(router, "_known_tags", lambda: ["통화하면서", "온천", "웃는", "1일 10회"])
    monkeypatch.setattr(router, "_tag_aliases", lambda: {})
    monkeypatch.setattr(router, "_tag_semantic_threshold", lambda: 0.82)
    seen: list[list[str]] = []
    table = {"전화하면서": ("통화하면서", 0.89), "즐기는": ("웃는", 0.78)}

    def fake(phrases):
        seen.append(list(phrases))
        return [table.get(p, ("웃는", 0.1)) for p in phrases]

    monkeypatch.setattr(router, "_semantic_tag_match", fake)
    assert _extract_tags("온천에서 전화하면서 즐기는 10개만") == [["온천"], ["통화하면서"]]
    # 이미 매칭된 '온천에서' 와 숫자 어절 '10개만' 은 의미 매칭 후보에서 빠진다
    flat = [p for batch in seen for p in batch]
    assert "온천에서" not in flat and "10개만" not in flat
    assert "전화하면서" in flat and "즐기는" in flat


def test_relaxed_tag_args_k_of_n():
    """0건 완화: 태그 조건 n 개 중 k 개 이상 = 크기 n-k+1 조합의 OR 그룹들(AND)."""
    args = {"query": "청바지", "tags": ["사무실", "몰래", "훔쳐보기"], "limit": 20, "kind": "instance"}
    conds = router._tag_conditions(args)
    assert conds == [["사무실"], ["몰래"], ["훔쳐보기"]]
    r2 = router._relaxed_tag_args(args, conds, 2)
    assert r2["tag_any_groups"] == [["사무실", "몰래"], ["사무실", "훔쳐보기"], ["몰래", "훔쳐보기"]]
    assert "tags" not in r2 and r2["kind"] == "instance" and r2["query"] == "청바지"
    assert router._relaxed_tag_args(args, conds, 1)["tag_any_groups"] == [["사무실", "몰래", "훔쳐보기"]]
    r0 = router._relaxed_tag_args(args, conds, 0)
    assert not any(k in r0 for k in ("tag", "tags", "tag_any", "tag_any_groups"))
    # 기존 OR 그룹은 하나의 조건으로 센다
    mixed = {"tags": ["음란"], "tag_any_groups": [["사무실", "온천"]]}
    assert router._tag_conditions(mixed) == [["음란"], ["사무실", "온천"]]
    assert router._relaxed_tag_args(mixed, router._tag_conditions(mixed), 1)["tag_any_groups"] == [["음란", "사무실", "온천"]]


def test_summary_mentions_relaxation():
    calls = [{"function": {"name": "search_videos", "arguments": {"tags": ["사무실", "몰래", "훔쳐보기"]}}}]
    results = [{"result": []}, {"result": [{"opus": "A"}, {"opus": "B"}]}]
    msg = router._summarize_results(calls, results, "태그 3개 중 2개 이상 일치")
    assert msg.startswith("모든 조건에 맞는 결과가 없어 완화했어요(태그 3개 중 2개 이상 일치). 2건을 찾았어요.")
