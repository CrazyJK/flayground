# 일기형 대화 (Diary)

flayAI 의 로컬 인프라를 재활용한 **일상 대화이자 영구 일기** 기능. 영상 검색(`/`)과
한 앱에 공존하되, 데이터·라우터·페이지는 완전히 분리되어 있다.

## 무엇인가

- **수동적 경청자**: 챗봇이 먼저 말 걸지 않는다. 내 말에 공감·맞장구·동의만 한다.
  훈계·거부가 없도록 **무검열(abliterated) 모델**(Gemma 4 12B, 생각 단계 끔)을 쓴다.
- **영구 저장**: 모든 글을 영구 보관. **세션 = 일기 한 편** — 첫 작성 시각부터
  `diary.entry_hours`(기본 1h) 안에 엔터로 보낸 글은 같은 일기에 누적(user 행 1개로 병합)
  되고, LLM 노트는 엔터마다 답하되 **일기 전체에 대한 최종 답 하나만** 저장된다.
- **회상**: "저번에 똥 싼 게 언제였지?" 처럼 과거를 물으면, 그때 **세션 대화 원문 전체**
  (레거시 일기는 사진 포함)를 카드로 보여주고 한 줄로 답한다.
- **일기장 무드 UI**: 일기는 컬렉션 도구가 아니라 사적 공간이라 화면도 구분한다 —
  헤더 네비에서 도구 메뉴와 구분선으로 분리(앰버색 + 책 아이콘), `/ai/diary` 는
  `diary/layout.tsx` 가 `.diary-mood`(globals.css) 를 부착해 세리프 글꼴 +
  따뜻한 색조로 표시(라이트=크림 캔버스, 다크=표준 캔버스에 난색 카드).
  시맨틱 CSS 변수만 덮어쓰는 방식이라
  페이지 코드는 그대로다(헤더는 `font-sans` 로 세리프 상속 차단).

## 아키텍처

```
apps/web /diary  ──SSE──▶  POST /api/diary/chat
                                  │  packages/diary/chat.route_diary_chat
                                  ▼
        ┌─ 회상 의도 감지(코드 정규식 _looks_like_recall)
        │      회상이면 ▶ store.recall_sessions ─ 그때 일기 원문 + 한 줄 답
        │      아니면   ▶ 맞장구/공감 스트리밍
        ▼
 데이터 저장소(영상과 공유, 테이블·컬렉션은 분리):
   SQLite: diary_sessions / diary_messages / diary_messages_fts(trigram)
   Qdrant: diary_messages 컬렉션(bge-m3 1024d) — user 발화만 임베딩
```

**회상 의도 감지는 코드(정규식)로 한다.** tool-call 라우팅을 쓰지 않으므로 Ollama tool-calling 을
지원하지 않는 모델도 diary_llm 으로 쓸 수 있다. `_looks_like_recall` 이
검색/조회 명령·기억/시점 질문·명시적 회상어("보여줘/찾아줘/기억나?/언제였지?/회상")를 잡고,
`_recall_search_query` 가 명령어를 떼어 주제만 검색어로 만든다. 표현 판정은 **짧은 한 줄(80자 이하)** 에만
적용한다 — 여러 줄이거나 긴 글은 서술문(일기)이다('작년에 … 했던' 같은 표현이 일기 본문에 흔해서,
길이를 보지 않으면 일기를 질문으로 오인해 저장하지 않는다). `?` 로 시작하면 길이와 무관하게 질문.
회상 결과가 없으면 `not_found` 이벤트를 보내 화면이 '일기로 저장'(같은 글을 `as_entry: true` 로 재전송)을
제안한다. 자기지시어 "일기"도
주제에서 제거한다 — 본문에 '일기'가 든 무관한 글(짧을수록 BM25 높음)이 상위로 오염되는 것 방지.

**조건 표현은 메타 필터로**(영상 RAG `_extract_meta` 와 같은 발상) — 주제 텍스트로 검색하면
안 되는 표현을 코드가 질의에서 분리해 `recall_sessions` 의 필터로 넘긴다:

- **사진**(`_extract_photo_cond`): "사진(이미지/짤)이 있는/올린/찍은 …" → `has_image=True`,
  `raw_html` 에 `<img>` 가 있는 세션만.
- **날짜**(`_extract_date_cond`): "2026-06-09"·"2026년 6월 9일" → 그 날,
  "2026년 6월" → 그 달 범위, 연도 없는 "6월 9일"/"6월" → `date_like`(`____-06-09`,
  모든 연도). 상대 날짜 "오늘/어제/그저께/N일 전/이번·지난 주/이번·지난 달/올해/작년"도
  범위로 환산(주는 월요일 시작). "오늘 **쓴** 일기"의 '쓴/적은' 류 자기지시 동사는
  `_RECALL_STRIP` 이 제거. 세션 대표 날짜 = `COALESCE(source_key, substr(started_at,1,10))`.
- **최근**(`_extract_recent_cond`): "최근/요즘 (N개)" → 최근순 나열, N 이 있으면 top_k 로.

주제가 비면("사진 있는 일기"·"2026년 6월 일기"·"최근 일기 3개") 텍스트 검색 없이
조건만으로 세션을 최근순 top_k 선별(`_list_sessions_meta`), 표시는 늘 시간순.
주제가 남으면 하이브리드 검색 결과에 조건을 교집합으로 적용.

**회상 답변 톤은 일상 대화와 분리**: 회상 경로는 `system` 대신 **`recall_system`**
(차분·담백, 기본값은 코드), 못 찾았을 땐 **`recall_not_found`** 멘트를 쓴다. 일상
맞장구 페르소나(`diary_prompts.yaml` 의 `system`)가 아무리 거칠어도 과거 기록을
보여주는 답은 톤 다운된다. 두 키 모두 `diary_prompts.yaml` 로 오버라이드 가능.

회상 검색은 영상 retriever 와 같은 **RRF(K=60)** 패턴: Qdrant 의미검색 + FTS5(BM25)
\+ 짧은 한글 키워드용 LIKE 부분매칭 결합. Qdrant 가 없으면 FTS+LIKE 단독으로 graceful degrade.

- **LIKE 부분매칭은 단일 글자(똥·꿈·비)나 질의 전체가 짧은 2글자(온천)만** 대상.
  긴 질의의 2글자 토큰(회사·행사·여행)은 노이즈라 제외.
- **관련도 컷오프**(`diary.recall_min_semantic`, 기본 0.5): 실제 키워드 매칭이 없고 의미
  유사도도 임계 미만이면 무관으로 보고 버린다. 의미검색은 무관해도 최근접을 늘 돌려주므로,
  이 컷이 없으면 top_k 까지 무관한 일기로 채워진다. 매칭이 없으면 0건 → "못 찾겠어" 응답.
- **표시는 시간순**: 선택은 관련도 상위 top_k 로 하되, 일기이므로 카드는 날짜 오름차순
  (오래된→최근)으로 보여준다(`recall_sessions`).

**색인 정책(회상 정확도):**
- 레거시 일기는 **제목을 검색용 content 에 포함**해 임베딩/FTS(제목은 고신호인데 본문엔
  없을 수 있음 — 예: 본문에 "크리스마스"가 없어도 제목 "크리스마스 소원 이벤트"로 회상).
- **회상 질문·답변은 저장 자체를 하지 않는다**(라우터에서 생략). 질문은 기억이 아니라
  물음 — 저장하면 일기 뷰와 '최근 일기' 목록을 오염시키고, 색인되면 과거 질문이
  새 질문과 매칭돼 회상도 오염시킨다. 화면에는 스트림으로 보이고 새로고침하면
  조회 흔적만 사라진다(일기엔 기록만, 조회는 휘발).
- 재임포트/정리: `import_legacy --reset` 로 전량 삭제 후 다시 적재(`store.reset_diary`).

## 이미지 첨부 + 비전 분석

대화에 사진을 첨부할 수 있고, 비전 모델이 그 사진을 분석해 반응한다.

- 일기 챗 모델(diary_llm)에는 이미지를 직접 넣지 않고, **이미지가 붙은 턴은 비전 모델**
  (`config.models.vision`, 무검열 멀티모달)로 라우팅한다.
- 흐름(`packages/diary/vision.describe_images` + 라우터 `_prepare_media`):
  1. 첨부 이미지를 `data/diary_assets/`로 추출(raw_html 의 `<img>`).
  2. 비전 모델이 **사진마다 따로** 한국어 **사실 묘사**(caption) 생성 — 여러 장을 한 번에
     넣으면 일부만 묘사하거나 한 장면으로 뭉뚱그린다. 사진은 긴 변 896px 로 줄여
     보낸다 — 비전 모델은 해상도만큼 토큰을 쓰므로 원본 그대로면 컨텍스트를 넘겨 묘사가 빈다
     (`num_ctx` 8192, 장당 약 600토큰).
  3. caption 을 검색용 `content` 에 사진마다 `[사진: …]`로 합류 → **나중에 사진 내용으로도 회상** 가능.
     같은 caption 을 `raw_html` 의 `<img>`/`<video>` `title` 속성에도 넣어, 일기 화면에서 미디어에
     마우스를 올리면 묘사가 툴팁으로 보인다.
  4. 일기 텍스트 모델이 caption 을 컨텍스트로 받아 사진에 **공감하는 답**을 한다.
- 전송: 프론트가 base64 data URL 을 `POST /api/diary/chat` 의 `images[]`(최대 8장,
  장당 10MB)로 실어 보낸다. 비전 호출은 블로킹이라 `asyncio.to_thread` 로 처리.
- **함정: 비전 프롬프트(`vision_describe`)는 중립적이어야 한다.** "거칠게/노골적으로 묘사해"
  같은 지시를 넣으면 (어보리터레이트 모델이라도) "사진을 첨부해주세요"로 회피한다(이미지를
  못 본 척). 묘사는 중립으로 시키고, 거친 말투는 `person_subs`(_crudify) 후처리에 맡긴다.
- 사진은 사용자 버블·회상 카드에 그대로 보인다(레거시 일기 사진과 동일 경로로 서빙).

## 동영상 첨부 (짧은 클립)

사진과 달리 동영상은 용량이 커서(base64 JSON 부적합) **multipart 업로드 경로**를 쓴다.

- 업로드: `POST /api/diary/upload` (multipart, mp4/webm/mov, 상한
  `config.server.upload_video_max_bytes` = 100MB). 스트리밍 저장이라 서버 메모리 안전.
  파일명은 내용 SHA1(이미지와 동일 규칙, 멱등) → `data/diary_assets/`에 저장,
  `{url}` 반환.
- 전송: 프론트는 동영상 선택/드롭 즉시 업로드하고, `POST /api/diary/chat` 의
  `videos[]`(asset URL, 최대 4개)로 URL 만 보낸다. 이미지(`images[]`, dataURL) 계약은
  그대로. 라우터는 URL 이 실제 diary_assets 파일(sha1.확장자)인지 검증한다.
- 표시: `raw_html` 에 `<video controls preload="metadata">` 로 합류 — 사용자 글·회상
  카드·이전 일기 열람 모두 그대로 재생. 서빙(`/static/diary-assets/{name}`)은
  starlette `FileResponse` 가 Range(206) 를 지원해 시킹 가능.
- 회상: `describe_video`(packages/diary/vision.py)가 ffmpeg 로 키프레임 3장
  (10%/50%/90% 지점)을 뽑아 비전 모델에 한 번에 넣어 묘사 → `content` 에
  `[동영상: …]`으로 합류(임베딩·FTS 검색 가능). ffmpeg 부재·실패 시 `[동영상]`
  마커만 남는다(첨부 자체는 정상). 지연을 묶기 위해 메시지당 앞 2개만 묘사.

## 회상 시 사진 보고 답하기

회상한 일기에 **첨부 사진이 있으면, 비전 모델이 그 사진을 보고 묘사**해 LLM 컨텍스트에
넣는다. 그래서 답이 `[사진]` 마커가 아니라 "체크무늬 원피스를 입고 있었네" 처럼 **사진을
직접 본 것처럼** 나온다(`chat._recall_image_context`).

- 회상된 세션의 `raw_html` 에서 이미지 파일명을 뽑아(`asset_names_from_html`),
  `config.models.vision` 으로 한국어 묘사 생성.
- **캡션 캐시**(`diary_image_captions` 테이블, 파일명=내용 해시 키): 같은 사진은 한 번만
  묘사하고 재사용 → 첫 회상만 느리고(비전 호출) 이후는 즉시. 한 요청의 신규 생성은 4장으로
  제한(`max_new`)해 첫 회상 지연을 억제.
- DB 접근은 메인(async) 스레드, 블로킹인 비전 호출만 `asyncio.to_thread`(SQLite 스레드 공유 불가).

## 데이터 모델

- `diary_sessions(id, started_at, ended_at, title, weather, summary, source_key)`
  - `source_key`: 레거시 일기 임포트 멱등 키(=날짜). 라이브 챗 세션은 NULL.
- `diary_messages(id, session_id, role, content, raw_html, created_at, source)`
  - `content`: 검색·임베딩용 평문. `raw_html`: 표시용 원본(레거시 일기·이미지 포함).
  - `source`: `'chat'` | `'diary_import'`.
  - **세션당 user 행 1개**(레거시·라이브 공통). 라이브 일기는
    `store.append_entry` 가 엔터마다 기존 user 행에 글을 이어 붙이고(`content` 줄바꿈 연결,
    `raw_html` 은 첨부가 있을 때만 텍스트 행을 `<p>` 로 바꿔 순서대로 연결) FTS·Qdrant 를
    같은 id 로 재색인한다. `created_at` 은 첫 글 시각 유지. `role='assistant'` 행은 더 쓰지
    않는다(맞장구는 비저장 — `store.set_reply` 는 남아 있지만 호출처 없음).
- `diary_messages_fts`: trigram FTS5(한글 부분매칭).
- Qdrant `diary_messages`: point id = `diary_messages.id`, payload `{message_id, session_id,
  role, created_at_epoch, content}`. **user 발화만** 임베딩(회상 대상은 내가 한 말).
- `diary_tags(message_id, tag, source)`: 일기(user 행)의 #태그. `source` = `llm`(자동) |
  `manual`(화면에서 추가) | `rejected`(화면에서 지운 LLM 태그 — 행을 남겨 기억).
  `diary_tag_runs(message_id, sig)` 는 어떤 설정(모델·프롬프트 해시)으로 뽑았는지.
- `diary_persons(alias, canonical)`: 사람 이름 사전(소현·소현이 → 최소현).
  `diary_tag_aliases(alias, canonical)`: 태그 별칭(화면의 '합치기' 결과, 이후 추출에 자동 적용).

## 태그 (packages/diary/tags.py)

일기 본문(user 행 `content`, `[사진: …]` 마커 제외)에서 검색용 태그를 LLM(`models.diary_llm`,
JSON 모드)으로 뽑는다. 범주 없이 평면 `#태그`. 사람 이름만 `persons` 로 따로 받아 사전으로
표기를 통일한다(성+이름이 한 번이라도 나오면 대표, 이름만 나오면 대표의 뒷부분과 맞춤,
호칭·조사 제거). 검증 규칙(코드): 사람 이름은 본문에 있어야 통과, 본문에 없는 태그(감정·분위기)는
2개까지, 공백·대소문자 무시 중복 제거, 길이 12자·개수 30 상한.

표기 변형 대책: ① 기존 태그(건수순 300개)·② 지운 태그('제외 태그')를 프롬프트에 넣어 같은 표기를
쓰게 하고, ③ `config.diary.tag_reject_block`(기본 2)회 이상 지운 태그는 코드가 걸러 내며,
④ 별칭 사전으로 합친 표기는 자동 치환된다. 수동 태그는 재추출 때 보존.

추출 시점: 일기 저장(`/api/diary/chat`)마다 그 일기 전체를 다시 뽑아 교체(SSE `tags` 이벤트),
화면의 재추출(`/retag`), 그리고 배치:

```powershell
.\.venv\Scripts\python.exe -m packages.diary.tags --latest 2 --dry-run   # 결과만 보기
.\.venv\Scripts\python.exe -m packages.diary.tags --all [--force]        # 전체(같은 sig 면 skip)
```

프롬프트는 `diary_prompts.yaml` 의 `tags` 키로 오버라이드. 모델·프롬프트가 바뀌면 `sig` 가 달라져
`--all` 이 재추출 대상으로 잡는다.

## 세션 수명 (일기 한 편)

`store.open_session` 은 가장 최근 라이브 세션의 **시작 시각**이 `config.diary.entry_hours`
(기본 1h) 이내면 그 세션을 돌려주고, 넘었으면 None → `get_or_create_session` 이 새 세션을
연다(마지막 글 시각이 아니라 첫 글 시각 기준 — 한 시간 창 안에 쓴 글이 한 편). 세션 결정은
서버가 하며 프론트는 첫 응답의 `session` 이벤트로 id 만 받는다(같은 id 면 이전 노트를 화면에서
내리고 최신 노트로 교체). 회상 질문은 일기를 열지 않는다(열린 일기가 없으면 `session` 이벤트
생략). 헤더의 `+ 새 대화` 는 화면만 비운다.

**맞장구**: 자동으로 만들지 않고 저장하지도 않는다(요약과 같은 휘발성). 화면의 **'맞장구' 버튼**이
`POST /api/diary/sessions/{id}/react`(SSE) 를 부르면 그 일기 전체를 한 user 메시지로 넣어
맞장구를 생성해 스트리밍만 한다(`route_diary_chat` 의 `history` = 본문). 화면은 결과를 컴포넌트
상태에만 두고 새로고침하면 사라진다. 일기 저장 응답은 대신 태그(`tags` 이벤트)를 돌려준다.

**다시 맞장구**: 같은 일기로 다시 요청하면 화면이 이미 받은 맞장구(최근 3개)를 본문
`{"previous": [...]}` 로 보낸다. 서버는 그 답들을 assistant 턴으로 잇고 `react_again` 지시
(다른 대목을 짚어라)를 user 턴으로 붙여, 같은 대목을 되풀이하지 않게 한다. 같은 입력이면 모델이
매번 같은 대목을 고르기 때문에 둔 장치다 — 이미 한 답을 system 에 목록으로 붙이면 모델이 그대로
베끼므로 반드시 대화 턴으로 넣는다. 첫 요청(`previous` 없음)은 일기 본문만 들어간다.

## 일기 병합 마이그레이션

엔터마다 행이 따로 쌓인 라이브 세션을 위 모델(user 1행 + 노트 1행)로 맞추는 일회성 도구.
user 행은 첫 행에 이어 붙이고(FTS·Qdrant 재색인, 나머지 행·포인트 삭제), 노트는 내용을
줄바꿈으로 누적한 하나로 교체한다. 멱등(재실행 시 대상 0건). 실행 전 DB 백업 권장.

```powershell
.\.venv\Scripts\python.exe -m packages.diary.merge_entries --dry-run   # 대상만 확인
.\.venv\Scripts\python.exe -m packages.diary.merge_entries             # 병합(--no-embed 로 Qdrant 생략)
```

## 레거시 일기 임포트 (일회성)

기존 일기 앱이 남긴 `K:/Crazy/Diary/*.diary`(JSON) 를 과거 기억으로 적재한다.

```powershell
.\.venv\Scripts\python.exe -m packages.diary.import_legacy
.\.venv\Scripts\python.exe -m packages.diary.import_legacy --no-embed   # 임베딩 생략(FTS+LIKE만)
```

- **정본만**: 정확히 `YYYY-MM-DD.diary` 형식만 임포트. `.diary.N`(자동저장 버전)은 스킵.
  무접미사 `.diary` 가 최신 편집본이라 가장 길고 정확하다.
- 한 파일 = 세션 1개 + user 메시지 1개. `meta.created/lastModified/title/weather` 를 세션에,
  HTML 평문을 `content`, 이미지 추출된 원본을 `raw_html` 에 저장.
- **base64 인라인 이미지**는 `data/diary_assets/<sha1>.<ext>` 로 추출(중복 제거)하고 src 를
  `/static/diary-assets/<name>` 로 치환 → DB 는 가볍게, 웹은 `<img>` 로 렌더.
- **멱등**: `source_key`(=날짜) 가 이미 있으면 스킵 → 재실행 안전.

## API

| 메서드 | 경로 | 설명 |
|--------|------|------|
| POST | `/api/diary/chat` | (SSE) 일기 쓰기 + 회상 + 첨부. `{query, images?[], videos?[], as_entry?}` (세션은 서버가 결정, `as_entry` 면 회상 판정 없이 일기로 저장) |
| POST | `/api/diary/sessions/{id}/react` | (SSE) 그 일기에 대한 LLM 맞장구 — 화면 '맞장구' 버튼. 요청 때만 생성, 비저장. 본문 `{"previous": [...]}`(선택)을 보내면 그 답과 다른 대목을 짚는다 |
| GET | `/api/diary/sessions` | 세션 목록(히스토리) |
| GET | `/api/diary/sessions/{id}` | 세션 transcript |
| GET | `/api/diary/history?limit&offset&tag=` | 이전 일기 열람(user 메시지에 `tags` 포함, `tag` 로 필터) |
| GET | `/api/diary/tags` | 태그 목록 `[{tag, count, person}]` |
| POST | `/api/diary/tags/merge` | 태그 합치기 `{alias, canonical}` → 기존 일기 치환 + 별칭 기록 |
| POST | `/api/diary/messages/{id}/tags` | 수동 태그 추가 `{tag}` |
| PUT | `/api/diary/messages/{id}/tags/{tag}` | 태그 rename `{tag}` — 사람 이름이면 사전 등록 + 모든 일기 적용(`scope: all`), 아니면 이 일기만 |
| DELETE | `/api/diary/messages/{id}/tags/{tag}` | 태그 삭제(LLM 태그는 `rejected` 로 기억) |
| POST | `/api/diary/messages/{id}/retag` | 그 일기 태그 재추출 |
| GET | `/static/diary-assets/{name}` | 임포트된 일기 이미지 서빙 |

SSE 이벤트: 일기 저장 = `session` → `tags`(message_id, tags[]) → `done`(message 빈 문자열).
회상 = `session`(열린 일기가 있을 때만) → `recall`(그때 일기 원문) → `token`* → `done`. 못 찾으면 `not_found` → `token`* → `done`.
반응(`/react`) = `token`* → `done`(정리된 최종본).

## 프롬프트 커스터마이징 (말투·수위)

LLM 페르소나/말투/사진묘사 지시는 **`diary_prompts.yaml`(repo 루트, gitignore 됨)** 에서
조정한다. 개인 취향·수위가 git 에 올라가지 않도록 한 구조:

- 코드(`packages/diary/prompts.py`)에는 **점잖은 기본값**만 있고(공개 저장소엔 순화본),
  `diary_prompts.yaml` 이 있으면 그 값으로 키별 덮어쓴다(없으면 기본값 → 신규 클론도 동작).
- 키: `system`(페르소나) · `react_again`(다시 맞장구 지시) · `recall_system` · `recall_answer`(회상 답변 지시) · `recall_not_found` ·
  `vision_describe` · `summarize` · `tags`(태그 추출 지시) · `person_subs`.
- 시작 틀은 `diary_prompts.example.yaml` 복사 → `diary_prompts.yaml` 로 저장 후 수정.
- `diary_prompts.yaml` 은 저장하면 **다음 대화부터 자동 반영**(mtime 감지, 재시작 불필요).
  단, `config.diary.*`(temperature 등)·코드 변경은 여전히 API 재시작 필요.
- 캡션 캐시는 **설정 시그니처(`sig`)로 자동 무효화**된다: 비전 모델(`config.models.vision`)·
  `vision_describe`·`person_subs` 중 하나라도 바뀌면 `sig` 가 달라져 다음 회상 때 캐시 미스 →
  자동 재생성(수동 `DELETE` 불필요). `diary_image_captions.sig` = 이 셋의 해시.

## 설정 (config.yaml)

- `models.diary_llm`: `huihui_ai/gemma-4-abliterated:12b` (영상 검색 `llm` 과 분리. 대화·요약·태그 추출 모두 `think=False` 로 호출)
- `data.diary_dir` / `data.diary_assets`
- `diary.entry_hours`(일기 한 편의 시간 창) / `diary.recall_top_k`

모델은 사용자가 직접 받는다: `ollama pull huihui_ai/gemma-4-abliterated:12b`.
