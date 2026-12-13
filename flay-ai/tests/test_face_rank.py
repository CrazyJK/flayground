"""얼굴 검색의 닮은 배우 순위(_rank_actresses) 단위 테스트."""

from __future__ import annotations

from apps.api.routers.image import _rank_actresses


def test_closer_faces_outrank_more_numerous_distant_faces() -> None:
    # A: 아주 가까운 얼굴 2개. B: 최저 유사도 근처의 얼굴 6개 — 개수로는 B 가 많다.
    scored = [(0.34, 1, "A"), (0.33, 1, "A")] + [(0.26, 2, "B")] * 5 + [(0.25, 2, "B")]
    top = _rank_actresses(scored, {1: "A", 2: "B"}, top_k=5)
    assert [t["name"] for t in top] == ["A", "B"]
    assert top[0]["faces"] == 2 and top[1]["faces"] == 6
    assert top[0]["best_score"] == 0.34


def test_cluster_label_and_solo_payload_both_attribute() -> None:
    # 클러스터 라벨만 있는 얼굴과 단독 출연 payload 만 있는 얼굴 — 둘 다 그 배우 얼굴로 센다
    scored = [(0.40, 7, None), (0.35, None, "A"), (0.20, None, None)]
    top = _rank_actresses(scored, {7: "A"}, top_k=5)
    assert len(top) == 1
    assert top[0]["name"] == "A" and top[0]["faces"] == 2
    # 기여 = 2 x (0.40 - 0.20) + 1 x (0.35 - 0.20)
    assert top[0]["likeness"] == 0.55


def test_placeholder_name_is_excluded_and_top_k_applies() -> None:
    scored = [(0.5, None, "amateur"), (0.4, None, "A"), (0.3, None, "B"), (0.2, None, "C")]
    top = _rank_actresses(scored, {}, top_k=2)
    assert [t["name"] for t in top] == ["A", "B"]


def test_empty_input() -> None:
    assert _rank_actresses([], {}, top_k=5) == []
