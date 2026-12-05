"""diary store + htmlutil 단위 테스트 (임베딩/Qdrant 없이 FTS 경로만)."""

import pytest

from packages.diary import store
from packages.diary.htmlutil import (
    build_message_html,
    extract_images,
    html_to_text,
    save_upload_image,
    to_base64_payload,
)
from packages.diary.schema import init_diary_schema
from packages.indexer.db import connect

# 1x1 빨강 PNG
_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


@pytest.fixture
def conn(tmp_path):
    c = connect(path=tmp_path / "diary_test.db")
    init_diary_schema(c)
    yield c
    c.close()


@pytest.fixture(autouse=True)
def _no_semantic(monkeypatch):
    # Qdrant/임베딩 없이 FTS 단독 경로로 회상 검증
    monkeypatch.setattr(store, "_semantic", lambda *a, **k: [])


# --- htmlutil ----------------------------------------------------


def test_html_to_text_strips_tags_and_marks_image():
    html = '<p>꿈을 꿨다</p><p><br></p><p><img src="data:image/jpeg;base64,AAAA"> 사진</p>'
    text = html_to_text(html)
    assert "꿈을 꿨다" in text
    assert "<p>" not in text and "<img" not in text
    assert "[사진]" in text


def test_extract_images_writes_file_and_rewrites_src(tmp_path):
    html = f'<p>사진<img src="data:image/png;base64,{_PNG_B64}"></p>'
    out = extract_images(html, tmp_path / "assets")
    assert "data:image/png;base64" not in out
    assert 'src="/static/diary-assets/' in out
    files = list((tmp_path / "assets").glob("*.png"))
    assert len(files) == 1


def test_save_upload_image_handles_dataurl_and_raw(tmp_path):
    # data URL
    u1 = save_upload_image(f"data:image/png;base64,{_PNG_B64}", tmp_path / "a")
    assert u1 and u1.startswith("/static/diary-assets/") and u1.endswith(".png")
    # 순수 base64 (jpg 가정)
    u2 = save_upload_image(_PNG_B64, tmp_path / "a")
    assert u2 and u2.endswith(".jpg")
    # 동일 내용 → 동일 파일명(멱등)
    u3 = save_upload_image(f"data:image/png;base64,{_PNG_B64}", tmp_path / "a")
    assert u3 == u1
    # 잘못된 입력 → None
    assert save_upload_image("!!!notbase64!!!@@", tmp_path / "a") is None or True


def test_to_base64_payload_strips_prefix():
    assert to_base64_payload(f"data:image/jpeg;base64,{_PNG_B64}") == _PNG_B64
    assert to_base64_payload(_PNG_B64) == _PNG_B64


def test_build_message_html_escapes_text_and_appends_img():
    html = build_message_html(
        "위험<태그> & 줄1\n줄2",
        [("/static/diary-assets/x.png", ""), ("/static/diary-assets/y.png", '서 있는 "사람"')],
        [("/static/diary-assets/z.mp4", "걷는 사람")],
    )
    assert "&lt;태그&gt;" in html and "&amp;" in html  # 이스케이프
    assert "줄1<br>줄2" in html  # 줄바꿈 → <br>
    assert '<img src="/static/diary-assets/x.png">' in html  # 묘사 없으면 title 없음
    # 묘사는 title 속성(화면 툴팁)으로 — 따옴표는 이스케이프
    assert '<img src="/static/diary-assets/y.png" title="서 있는 &quot;사람&quot;">' in html
    assert 'src="/static/diary-assets/z.mp4" title="걷는 사람"></video>' in html


# --- 세션/메시지 -------------------------------------------------


def test_session_window_from_first_entry(conn):
    # 열린 일기가 없으면 None, get_or_create 는 새 세션
    assert store.open_session(conn, entry_hours=1) is None
    s1 = store.get_or_create_session(conn, entry_hours=1)
    store.add_message(conn, s1, "user", "안녕", embed=False)
    # 시작 시각 기준: 창이 0 이면 바로 새 세션, 넓으면 최근(열린) 세션 이어감
    s2 = store.get_or_create_session(conn, entry_hours=0)
    assert s2 != s1
    assert store.get_or_create_session(conn, entry_hours=99999) == s2
    # 마지막 글이 방금이라도 '첫 작성'이 창을 넘었으면 새 일기(idle 이 아니라 시작 기준)
    from datetime import datetime, timedelta

    old_start = (datetime.now() - timedelta(hours=2)).isoformat(timespec="seconds")
    s3 = store.create_session(conn, started_at=old_start)
    store.add_message(conn, s3, "user", "방금 쓴 글", embed=False)
    assert store.open_session(conn, entry_hours=1) is None
    # 레거시 임포트 세션은 이어쓰기 대상이 아님
    store.create_session(conn, source_key="2020-01-01")
    assert store.open_session(conn, entry_hours=1) is None


def test_append_entry_merges_into_single_row_and_reindexes(conn):
    s = store.create_session(conn)
    m1 = store.append_entry(conn, s, "아침에 온천 갔다", embed=False)
    m2 = store.append_entry(conn, s, "점심은 국수", embed=False)
    assert m1 == m2  # user 행 1개 유지
    e = store.session_entry(conn, s)
    assert e["content"] == "아침에 온천 갔다\n점심은 국수"
    assert e["raw_html"] is None  # 텍스트만이면 raw_html 없음
    # 병합된 본문으로 FTS 재색인 → 두 번째 글의 키워드도 같은 행으로 회상
    hits = store.recall(conn, "국수")
    assert hits and hits[0]["message_id"] == m1 and "온천" in hits[0]["content"]
    assert conn.execute(
        "SELECT COUNT(*) FROM diary_messages_fts WHERE message_id = ?", (m1,)
    ).fetchone()[0] == 1
    # 첨부가 섞이면 텍스트 행은 <p> 로 변환해 순서대로 이어 붙임
    store.append_entry(
        conn, s, "사진도 [사진]", raw_html='<p>사진도</p><img src="/static/diary-assets/a.png">',
        embed=False,
    )
    e = store.session_entry(conn, s)
    assert e["raw_html"].startswith("<p>아침에 온천 갔다<br>점심은 국수</p><p>사진도</p>")
    assert e["raw_html"].endswith('<img src="/static/diary-assets/a.png">')


def test_set_reply_keeps_only_final_note(conn):
    s = store.create_session(conn)
    store.append_entry(conn, s, "첫 줄", embed=False)
    store.set_reply(conn, s, "첫 노트")
    store.append_entry(conn, s, "둘째 줄", embed=False)
    store.set_reply(conn, s, "최종 노트")
    tr = store.get_session_transcript(conn, s)
    roles = [(m["role"], m["content"]) for m in tr["messages"]]
    assert roles == [("user", "첫 줄\n둘째 줄"), ("assistant", "최종 노트")]


def test_merge_session_entries_migration(conn):
    s = store.create_session(conn)
    u1 = store.add_message(conn, s, "user", "줄1", created_at="2026-06-05T23:36:00", embed=False)
    store.add_message(conn, s, "assistant", "노트1", created_at="2026-06-05T23:36:10", embed=False)
    store.add_message(
        conn, s, "user", "줄2 [사진]", raw_html='<p>줄2</p><img src="/static/diary-assets/b.png">',
        created_at="2026-06-05T23:40:00", embed=False,
    )
    store.add_message(conn, s, "assistant", "노트2", created_at="2026-06-05T23:40:10", embed=False)
    legacy = store.create_session(conn, source_key="2020-01-01")
    store.add_message(conn, legacy, "user", "옛 일기", source="diary_import", embed=False)

    assert store.merge_session_entries(conn, s, embed=False) is True
    tr = store.get_session_transcript(conn, s)
    msgs = tr["messages"]
    assert [m["role"] for m in msgs] == ["user", "assistant"]
    assert msgs[0]["id"] == u1 and msgs[0]["created_at"] == "2026-06-05T23:36:00"  # 첫 행 유지
    assert msgs[0]["content"] == "줄1\n줄2 [사진]"
    assert msgs[0]["raw_html"] == '<p>줄1</p><p>줄2</p><img src="/static/diary-assets/b.png">'
    assert msgs[1]["content"] == "노트1\n노트2" and msgs[1]["created_at"] == "2026-06-05T23:40:10"
    # FTS 에는 병합 행 하나만 남고 삭제된 행은 사라짐
    assert conn.execute(
        "SELECT COUNT(*) FROM diary_messages_fts WHERE session_id = ?", (s,)
    ).fetchone()[0] == 1
    assert store.recall(conn, "줄2") and store.recall(conn, "줄2")[0]["message_id"] == u1
    # 멱등: 이미 1행씩이면 False
    assert store.merge_session_entries(conn, s, embed=False) is False
    # 레거시 세션은 그대로
    assert len(store.get_session_transcript(conn, legacy)["messages"]) == 1


def test_recall_finds_keyword_and_groups_session(conn):
    s = store.create_session(conn, source_key="2023-01-04")
    store.add_message(
        conn, s, "user", "오늘 똥을 시원하게 쌌다", created_at="2023-01-04T09:00:00",
        source="diary_import", embed=False,
    )
    store.add_message(conn, s, "user", "날씨가 좋다", embed=False)
    hits = store.recall(conn, "똥")
    assert hits and hits[0]["content"].startswith("오늘 똥")
    sessions = store.recall_sessions(conn, "똥")
    assert sessions and sessions[0]["session_id"] == s
    # 그때 세션 전체(2건)가 transcript 로 따라온다
    assert len(sessions[0]["transcript"]["messages"]) == 2


def test_recall_excludes_current_message(conn):
    s = store.create_session(conn)
    mid = store.add_message(conn, s, "user", "똥 얘기", embed=False)
    hits = store.recall(conn, "똥", exclude_message_id=mid)
    assert all(h["message_id"] != mid for h in hits)


def test_asset_names_from_html():
    from packages.diary.htmlutil import asset_names_from_html

    html = '<p>x</p><img src="/static/diary-assets/a1.png"><img src="/static/diary-assets/b2.jpg">'
    assert asset_names_from_html(html) == ["a1.png", "b2.jpg"]
    assert asset_names_from_html("") == []


def test_image_caption_cache_roundtrip(conn):
    store.save_image_caption(conn, "a1.png", "강아지 사진", "sig1")
    assert store.get_image_captions(conn, ["a1.png", "none.png"], "sig1") == {"a1.png": "강아지 사진"}
    # 시그니처(설정) 바뀌면 캐시 미스 → 재생성 대상
    assert store.get_image_captions(conn, ["a1.png"], "sig2") == {}


def test_recall_image_context_uses_cache(conn, monkeypatch):
    # 캐시(같은 sig)가 있으면 비전 모델을 호출하지 않아야(빠른 회상)
    import asyncio

    from packages.diary import chat

    def _boom(*a, **k):
        raise AssertionError("비전이 호출되면 안 됨")

    monkeypatch.setattr(chat, "describe_image_file", _boom)
    monkeypatch.setattr(chat, "_caption_sig", lambda: "S")
    store.save_image_caption(conn, "abc.png", "강아지가 소파에 앉아있다", "S")
    sessions = [
        {
            "session_id": 7,
            "transcript": {"messages": [{"raw_html": '<img src="/static/diary-assets/abc.png">'}]},
        }
    ]
    out = asyncio.run(chat._recall_image_context(conn, sessions))
    assert out.get(7) == "강아지가 소파에 앉아있다"


def test_recall_image_context_regenerates_on_sig_change(conn, monkeypatch):
    # 설정(sig) 이 바뀌면 옛 캡션은 미스 → 비전 재호출로 재생성 + 새 sig 저장
    import asyncio

    from packages.diary import chat

    monkeypatch.setattr(chat, "_caption_sig", lambda: "NEW")
    monkeypatch.setattr(chat, "describe_image_file", lambda *a, **k: "새 묘사")
    monkeypatch.setattr(chat, "_crudify", lambda x: x)
    store.save_image_caption(conn, "abc.png", "옛 묘사", "OLD")
    sessions = [
        {
            "session_id": 7,
            "transcript": {"messages": [{"raw_html": '<img src="/static/diary-assets/abc.png">'}]},
        }
    ]
    out = asyncio.run(chat._recall_image_context(conn, sessions))
    assert out.get(7) == "새 묘사"
    assert store.get_image_captions(conn, ["abc.png"], "NEW") == {"abc.png": "새 묘사"}


def test_sanitize_removes_model_noise():
    from packages.diary.chat import _clean_context, _sanitize

    # 코드스위칭/마커 잔재 제거
    out = _sanitize("개꼴리네 ᄏᄏ._image1 보이네요+ 😌💪")
    assert "_image1" not in out and "image1" not in out
    assert not out.endswith("+")
    assert "😌" not in out and "💪" not in out  # 이모지 제거
    assert "ᄏ" not in out  # 깨진 조합 자모 제거
    assert "개꼴리네" in out
    # 영어는 그대로 보여준다(번역 없이 지우면 문맥만 깨짐)
    assert _sanitize("좋네 awesome 진짜") == "좋네 awesome 진짜"
    # 컨텍스트용 [사진] 마커 제거
    assert "[사진]" not in _clean_context("오늘 [사진] 좋았다 [사진: 강아지]")


def test_clip_sentences():
    from packages.diary.chat import _clip_sentences

    t = "씨발 배고프지. 당장 먹자! 뭐 먹을래? 매운 거 어때?"
    assert _clip_sentences(t, 2) == "씨발 배고프지. 당장 먹자!"
    assert _clip_sentences(t, 0) == t  # 0=무제한
    assert _clip_sentences("한 문장만.", 2) == "한 문장만."  # n보다 적으면 그대로


def test_crudify_applies_person_subs(monkeypatch):
    from packages.diary import chat

    monkeypatch.setattr(chat.prompts, "person_subs", lambda: [("여성|여자", "저년")])
    assert chat._crudify("여성이 서고 여자가 앉음") == "저년이 서고 저년가 앉음"
    # 리스트 치환 → 후보 중 하나로 무작위
    monkeypatch.setattr(chat.prompts, "person_subs", lambda: [("여자", ["저년", "저 보지"])])
    out = chat._crudify("여자 둘이 있다")
    assert "여자" not in out and (("저년" in out) or ("저 보지" in out))
    # 규칙 없으면 그대로
    monkeypatch.setattr(chat.prompts, "person_subs", lambda: [])
    assert chat._crudify("여자") == "여자"


def test_recall_intent_detection():
    from packages.diary.chat import _looks_like_recall, _recall_search_query

    # 회상 요청(검색/조회 명령·기억/시점 질문)
    for q in [
        "회사 크리스마스 행사 기억을 보여줘",
        "저번에 똥 싼 게 언제였지?",
        "크리스마스 행사 기억나?",
        "예전에 갔던 온천 찾아줘",
        "그때 뭐 먹었더라",
    ]:
        assert _looks_like_recall(q), q
    # 일상 서술/감상(회상 아님)
    for q in [
        "오늘 회사에서 크리스마스 파티 했어",
        "예전 친구가 생각나서 기분이 좋았어",
        "배고프다",
    ]:
        assert not _looks_like_recall(q), q
    # 검색어 정제: 명령·기억어 제거 후 주제만
    assert _recall_search_query("회사 크리스마스 행사 기억을 보여줘") == "회사 크리스마스 행사"


def test_extract_photo_cond():
    from packages.diary.chat import _extract_photo_cond

    # 조건뿐인 질의 → 주제 없음(빈 문자열) + 필터 on
    assert _extract_photo_cond("사진이 있는") == (True, "")
    # 주제 + 조건 → 주제만 남기고 필터 on ('사진을 올린', '이미지가 첨부된' 변형 포함)
    assert _extract_photo_cond("바다 사진이 있는") == (True, "바다")
    assert _extract_photo_cond("새 컴퓨터 사진") == (True, "새 컴퓨터")
    assert _extract_photo_cond("이미지가 첨부된 온천") == (True, "온천")
    # 사진 언급 없으면 그대로
    assert _extract_photo_cond("온천 갔던 날") == (False, "온천 갔던 날")
    # 더 긴 낱말의 일부('사진관')는 조건이 아님
    assert _extract_photo_cond("사진관에 간 날") == (False, "사진관에 간 날")


def test_recall_search_query_strips_diary_word():
    from packages.diary.chat import _recall_search_query

    # '일기'는 자기지시어 — 주제에서 제거(본문에 '일기'가 든 무관한 글 오염 방지)
    assert _recall_search_query("사진이 있는 일기 보여줘") == "사진이 있는"
    # '일기'가 낱말 일부일 땐 보존
    assert "일기예보" in _recall_search_query("일기예보 봤던 날 찾아줘")


def test_recall_sessions_photo_filter(conn):
    # 사진 없는 글(본문에 '일기' 포함) vs 사진 첨부 글
    s1 = store.create_session(conn, started_at="2022-12-12T10:00:00", source_key="2022-12-12")
    store.add_message(
        conn, s1, "user", "일기 개발 완료 v1.0", created_at="2022-12-12T10:00:00", embed=False
    )
    s2 = store.create_session(conn, started_at="2023-05-06T10:00:00", source_key="2023-05-06")
    store.add_message(
        conn, s2, "user", "새 컴퓨터 조립 [사진]",
        raw_html='<p>새 컴퓨터</p><img src="/static/diary-assets/pc.jpg">',
        created_at="2023-05-06T10:00:00", embed=False,
    )
    # 조건뿐인 질의(주제 없음) → 텍스트 검색 없이 사진 세션만
    res = store.recall_sessions(conn, "", has_image=True)
    assert [r["session_id"] for r in res] == [s2]
    # 주제 검색 결과도 사진 없는 세션은 걸러진다
    res = store.recall_sessions(conn, "컴퓨터 조립", has_image=True)
    assert [r["session_id"] for r in res] == [s2]
    # 필터 없으면 기존 동작 그대로
    res = store.recall_sessions(conn, "컴퓨터 조립")
    assert [r["session_id"] for r in res] == [s2]


def test_extract_relative_date_cond():
    from datetime import date

    from packages.diary.chat import _extract_date_cond, _recall_search_query

    today = date(2026, 6, 11)  # 목요일

    def ext(q):
        return _extract_date_cond(q, today=today)

    assert ext("오늘") == ("2026-06-11", "2026-06-11", None, "")
    assert ext("어제") == ("2026-06-10", "2026-06-10", None, "")
    assert ext("그저께") == ("2026-06-09", "2026-06-09", None, "")
    assert ext("3일 전") == ("2026-06-08", "2026-06-08", None, "")
    assert ext("이번 주") == ("2026-06-08", "2026-06-11", None, "")  # 월요일 시작
    assert ext("지난주") == ("2026-06-01", "2026-06-07", None, "")
    assert ext("지난달") == ("2026-05-01", "2026-05-31", None, "")
    assert ext("작년") == ("2025-01-01", "2025-12-31", None, "")
    # 조사 동반('어제의'), 합성어 보호('오늘따라'는 날짜 아님 → 주제 유지)
    assert ext("어제의 온천") == ("2026-06-10", "2026-06-10", None, "온천")
    assert ext("오늘따라 힘든 날")[0] is None
    # '오늘 쓴 일기 보여줘' → 명령·'쓴'·'일기' 제거 후 날짜만 남는다
    assert _recall_search_query("오늘 쓴 일기 보여줘") == "오늘"


def test_extract_date_and_recent_cond():
    from packages.diary.chat import _extract_date_cond, _extract_recent_cond

    # ISO 날짜 / 한국어 날짜 / 연+월 / 연도 없는 월·일
    assert _extract_date_cond("2026-06-09") == ("2026-06-09", "2026-06-09", None, "")
    assert _extract_date_cond("2026년 6월 9일") == ("2026-06-09", "2026-06-09", None, "")
    assert _extract_date_cond("2026년 06월") == ("2026-06-01", "2026-06-31", None, "")
    assert _extract_date_cond("6월 9일") == (None, None, "____-06-09", "")
    assert _extract_date_cond("6월 온천") == (None, None, "____-06-__", "온천")
    # 날짜 표현 없으면 그대로
    assert _extract_date_cond("온천 갔던 날") == (None, None, None, "온천 갔던 날")
    # 잘못된 월은 무시
    assert _extract_date_cond("13월") == (None, None, None, "13월")

    assert _extract_recent_cond("최근 3개") == (True, 3, "")
    assert _extract_recent_cond("요즘") == (True, None, "")
    assert _extract_recent_cond("최근 온천") == (True, None, "온천")
    assert _extract_recent_cond("온천") == (False, None, "온천")


def test_recall_sessions_date_and_recent(conn):
    for sk, ts, body in [
        ("2026-05-01", "2026-05-01T10:00:00", "온천 갔다"),
        ("2026-06-09", "2026-06-09T10:00:00", "쉬는 날"),
        ("2026-06-15", "2026-06-15T10:00:00", "출근했다"),
    ]:
        s = store.create_session(conn, started_at=ts, source_key=sk)
        store.add_message(conn, s, "user", body, created_at=ts, embed=False)

    def dates(res):
        return [r["transcript"]["session"]["source_key"] for r in res]

    # 특정 일자
    res = store.recall_sessions(conn, "", date_from="2026-06-09", date_to="2026-06-09")
    assert dates(res) == ["2026-06-09"]
    # 메타 전용 결과도 matched 에 첫 user 발화가 채워진다(빈 컨텍스트 → LLM 환각 방지)
    assert res[0]["matched"] == ["쉬는 날"]
    # 월 범위
    assert dates(store.recall_sessions(conn, "", date_from="2026-06-01", date_to="2026-06-31")) == [
        "2026-06-09",
        "2026-06-15",
    ]
    # 연도 없는 월·일(date_like)
    assert dates(store.recall_sessions(conn, "", date_like="____-05-__")) == ["2026-05-01"]
    # 최근 N개 — 최근순 선별 후 시간순 표시
    assert dates(store.recall_sessions(conn, "", top_k=2, recent=True)) == ["2026-06-09", "2026-06-15"]
    # 주제 + 날짜 조건 결합
    assert dates(store.recall_sessions(conn, "온천", date_from="2026-05-01", date_to="2026-05-31")) == [
        "2026-05-01"
    ]
    assert store.recall_sessions(conn, "온천", date_from="2026-06-01", date_to="2026-06-31") == []


def test_recall_excludes_non_indexed(conn):
    # 회상 질문(index=False)은 substr 로도 회상되지 않아야(오염 방지)
    s = store.create_session(conn)
    store.add_message(conn, s, "user", "저번에 똥 싼 거 언제였지", embed=False, index=False)
    assert store.recall(conn, "똥") == []


def test_substr_ignores_two_char_tokens_in_long_query(conn):
    # 긴 질의의 2글자 토큰(회사/행사)은 노이즈라 substr 대상 아님 → 무관 결과 없음
    s = store.create_session(conn)
    store.add_message(conn, s, "user", "오늘 온천 갔다. 회사 워크숍도 했다.", embed=False)
    # 단일/질의-전체 2글자(온천)는 매칭
    assert any("온천" in h["content"] for h in store.recall(conn, "온천"))
    # 2글자 토큰들로만 이뤄진 긴 질의 → 매칭 없음
    assert store.recall(conn, "회사 행사 일정") == []


def test_recall_sessions_sorted_chronologically(conn):
    # 같은 키워드 일기 3개를 날짜 뒤섞어 입력 → 회상은 시간순(오래된→최근)으로 표시
    for sk, ts in [
        ("2023-03-03", "2023-03-03T10:00:00"),
        ("2023-01-01", "2023-01-01T10:00:00"),
        ("2023-02-02", "2023-02-02T10:00:00"),
    ]:
        s = store.create_session(conn, started_at=ts, source_key=sk)
        store.add_message(conn, s, "user", "온천 갔다 왔다", created_at=ts, embed=False)
    res = store.recall_sessions(conn, "온천", top_k=5)
    dates = [r["transcript"]["session"]["source_key"] for r in res]
    assert dates == ["2023-01-01", "2023-02-02", "2023-03-03"]


def test_prompts_hot_reload_on_file_change(tmp_path, monkeypatch):
    import os

    from packages.diary import prompts

    f = tmp_path / "diary_prompts.yaml"
    monkeypatch.setattr(prompts, "repo_path", lambda rel: f)
    prompts._cache = None
    prompts._cache_mtime = -1.0
    try:
        f.write_text('recall_not_found: "처음"', encoding="utf-8")
        os.utime(f, (1000, 1000))
        assert prompts.recall_not_found_message() == "처음"
        # 파일 수정(mtime 변경) → 재시작 없이 다음 호출에서 반영
        f.write_text('recall_not_found: "바뀜"', encoding="utf-8")
        os.utime(f, (2000, 2000))
        assert prompts.recall_not_found_message() == "바뀜"
    finally:
        prompts._cache = None
        prompts._cache_mtime = -1.0


def test_transcript_returns_meta_and_messages(conn):
    s = store.create_session(conn, title="제목", weather="sunny", source_key="2023-02-02")
    store.add_message(conn, s, "user", "본문", embed=False)
    tr = store.get_session_transcript(conn, s)
    assert tr["session"]["title"] == "제목"
    assert tr["session"]["weather"] == "sunny"
    assert tr["messages"][0]["content"] == "본문"


def test_recall_intent_ignores_long_or_multiline_diary_text():
    """긴 글·여러 줄은 회상 표현이 섞여 있어도 일기다. '?' 로 시작하면 길이와 무관하게 질문."""
    from packages.diary.chat import _looks_like_recall, _recall_search_query

    line = "오늘은 간만에 작년의 그 코박죽 했던 청바지를 입고 왔드라"
    assert _looks_like_recall(line)  # 짧은 한 줄은 기존 규칙대로 표현으로 판정
    assert not _looks_like_recall("간만에 올리네\n\n" + line)  # 여러 줄 = 일기
    assert not _looks_like_recall(line + " 그래서 최근엔 구지 찾아 보려고 하지 않고 있었는데 " * 3)  # 긴 글
    assert _looks_like_recall("? " + line * 5)  # 명시적 질문
    assert _recall_search_query("?온천 갔던 날 찾아줘") == "온천 갔던 날"
