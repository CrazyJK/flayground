# Search & RAG — 사용자의 한 줄이 답으로 돌아오기까지

## 0. 사전 지식 (이미 안다면 스킵)

### LLM 의 채팅 API 모양

OpenAI 든 Ollama 든 모양은 같다:

```http
POST /api/chat
{
  "model": "qwen2.5",
  "messages": [
    { "role": "system",  "content": "당신은 비서다 ..." },
    { "role": "user",    "content": "Alice 출연작 알려줘" }
  ],
  "tools": [ /* JSON Schema */ ]
}
```

`tools` 를 주면 LLM 이 답 대신 `tool_calls: [{name, arguments}]` 를 돌려줄 수 있다.
서버가 그 함수를 실행해서 결과를 `role: tool` 메시지로 추가하고 **한번 더** 호출하면 LLM 이 최종 답을 만든다.

JS 에서 GPT 함수 호출 써본 적 있다면 동일.

> **flayAI 는 2차 호출(자연어 답변 생성)을 생략한다.** 사용자 목적은 검색 결과(opus 카드)이고
> 설명 문장은 불필요하기 때문. 대신 코드로 "건수 + 적용 필터" 한 줄만 만든다(§1). 이렇게 하면
> 7B 모델의 한국어→중국어 드리프트·재시도가 사라지고 응답이 빨라진다(워밍 후 1~2초).

### RAG 의 핵심 아이디어

LLM 은 내 DB 를 모른다 → **검색해서 결과를 컨텍스트로 넣어준다** → 답.

이때 검색을 "키워드(BM25)" 만으로 하면 "회사 배경" 같은 자연어 의도를 못 잡는다.
그래서 **임베딩 벡터의 코사인 유사도** 로 의미 검색을 한다.
둘 다 약점이 있어서 **하이브리드** (BM25 + 벡터 → RRF 로 합산) 가 표준 패턴.

flayAI 는 이 모든 걸 한다.

---

## 1. 전체 흐름 (한 장)

```
User: "회사 배경의 일상 영상"
   │
   ▼ POST /api/search (SSE)
┌──────────────────────────────────────────────────┐
│ apps/api/main.py @app.post("/api/search")        │
│ → route_search(messages) (packages/rag/router.py)│
└──────────────────────────────────────────────────┘
   │
   ▼ 1차 LLM 호출 (Ollama, stream=false, tools=[...])
   │   payload: system + user
   │
LLM 응답:  { "tool_calls": [
              { "name": "search_videos",
                "arguments": { "query": "회사 배경 일상" } } ] }
   │
   ▼ 도구 실행 (packages/rag/tools.py)
   ┌──────────────────────────────────────────┐
   │ search_videos(query, actress?, year?, ...) │
   │  → retriever.hybrid_search()              │
   │     ├ Qdrant videos (BGE-M3 임베딩 검색)   │
   │     └ SQLite videos_fts (BM25)            │
   │     → RRF 결합 + ranker.rank() 가중치      │
   │  → [hit, hit, hit, ...]                   │
   └──────────────────────────────────────────┘
   │
   ▼ 코드 필터 보강 (_extract_meta + _extract_tags): year/month/kind/playable/min_rank/rank/min_likes/min_play/max_play/sort + DB 태그명 복수 추출(선택 접속어는 OR 그룹, 그 외 AND) → args 주입
   │   (LLM 이 tool_call 을 빠뜨려도 폴백 + 이 보강으로 결과가 정확)
   │   + LLM 이 지어낸 year/month(질문에 없음)는 폐기 · '아무거나/랜덤' 이면 sort=random, '인기/많이 본/베스트' 면 sort=popular + query 는 핵심어만 · 'N개' 는 limit 우선
   │
   ▼ SSE 로 클라이언트에 tool_call / tool_result 이벤트 즉시 push
   │
   ▼ 0건 완화 재검색: search_videos 가 0건이고 태그 조건이 n 개면 'n 개 중 k 개 이상 일치'(k = n-1 … 1, 마지막은
   │   태그 없이)로 한 단계씩 풀어 다시 찾는다. 성공한 완화 검색을 두 번째 tool_call/tool_result 로 push 하고
   │   요약에 '완화했어요(태그 3개 중 2개 이상 일치)' 를 붙인다. 'k 개 이상' 은 크기 n-k+1 조합마다 OR 그룹을
   │   만든 tag_any_groups 로 표현(예: 사무실·몰래·훔쳐보기 k=2 → (사무실|몰래)∧(사무실|훔쳐보기)∧(몰래|훔쳐보기)).
   │
   ▼ 코드 요약 생성 (2차 LLM 호출 없음)
   │   _summarize_results(): "5건을 찾았어요 · 조건: 2023년 · 7월" 같은 한 줄
   │
   ▼ SSE event=token 으로 요약 한 줄 push → done
   │
User 화면: 카드(opus 결과) + 코드 요약 한 줄
```

## 2. SSE 이벤트 종류

`/api/search` 는 다음 4종을 흘려보낸다:

| event type | 페이로드 | 의미 |
|------------|----------|------|
| `tool_call` | `{name, args}` | LLM 이 도구를 호출했다 (UI 에서 "검색 중..." 표시) |
| `tool_result` | `{name, result: {items: [...]}}` | 도구 실행 결과 (UI 가 결과 카드를 즉시 그릴 수 있음) |
| `token` | `{text: "..."}` | **코드 생성 요약 한 줄**(건수+적용 필터). LLM 자연어 생성이 아님 |
| `done` / `error` | 종료 신호 | |

JS 클라이언트 코드 형태:

```ts
const r = await fetch("/api/search", { method: "POST", body: JSON.stringify({ query }) });
const reader = r.body!.getReader();
const decoder = new TextDecoder();
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  for (const line of decoder.decode(value).split("\n")) {
    if (!line.startsWith("data:")) continue;
    const ev = JSON.parse(line.slice(5));
    switch (ev.type) {
      case "tool_result": renderCards(ev.result.items); break;
      case "token":       appendText(ev.text); break;
    }
  }
}
```

## 3. LLM 에게 주는 도구 5종

`packages/rag/tools.py` 정의. JSON Schema 는 `TOOL_SCHEMA` 변수.

| 도구 | 시그니처 (요약) | 언제 호출되도록 시켰는가 |
|------|----------------|------------------------|
| `search_videos` | `query?, actress?, studio?, year?, month?, kind?, tag?, min_rank?, rank?, min_likes?, min_play?, max_play?, sort?, playable?, limit=10` | 자연어 검색의 기본. 거의 대부분이 여기. `min_rank`=평점≥N, `rank`=정확히 N, `min_likes`=좋아요≥N, `min_play`/`max_play`=재생횟수 N 이상/이하, `sort`=`recent`(최근 본 순)/`oldest`(오래 안 본 순)/`random`(무작위 — query 있으면 관련도 top-K 안에서, 없으면 필터 범위 전체에서 `ORDER BY RANDOM()`)/`popular`(인기순 — 랭커 usage 식 `ln(1+play)+0.5*rank/5+0.3*ln(1+like)` 내림차순, 범위는 random 과 동일). |
| `similar_to` | `opus, exclude_watched=true, limit=10` | 품번이 명시되어 있을 때 유사 영상 |
| `get_video` | `opus` | 품번 단일 조회 |
| `get_actress` | `name` | 배우 메타 + 대표작 |
| `stats` | `actress?, tag?, group_by?` | 통계/집계 |

라우팅 규칙은 `SYSTEM_PROMPT` 에 명문화 (`packages/rag/router.py`).
**LLM 이 잘못된 도구를 안 부르게 하는 게 정확도의 핵심**이라, 이 system prompt 가 곧 평가 정답률을 결정.

## 4. 하이브리드 검색 (`packages/rag/retriever.py`)

`search_videos` 가 `query` 를 받으면:

```
                ┌─────────────────────────────┐
                │ Filters: actress, year, ... │  ← LLM tool_call + 코드(_extract_meta)
                └─────────────────────────────┘
   ※ year/month/kind/playable/min_rank/rank/min_likes/min_play/max_play/sort 는 _extract_meta 가
     질문에서 정규식으로 추출해 search_videos 인자에 주입한다(LLM 누락 방어). "평점 N 이상"→min_rank(≥),
     "랭크 N"·"별점 N"(수식어 없이)→rank(정확히 N), "좋아요/하트/찜 N"→min_likes(≥), "재생(횟수) N 이상/이하"·
     "N번 이상/이하 본"→min_play/max_play, "최근/마지막에 본"→sort=recent·"오래 안 본"→sort=oldest(last_play
     정렬), "아무거나/랜덤/무작위/임의로/되는대로"→sort=random, "인기/많이 본/자주 본/베스트/TOP/핫한/좋아요 많은/평점 높은"→sort=popular(우선순위 random > popular > recent > oldest). studio/actress 는
     query 로 semantic+FTS 매칭. LLM 이 넘긴 year/month 가 질문에서 검출되지 않으면 환각으로 보고 폐기.
   ※ 정렬 의도 모드(sort=random|popular): 문장을 그대로 검색어로 쓰면 의미검색 잡음(예: '10'·'인기' 가 든 제목)이 후보를
     정하므로 _core_terms 가 무작위어·인기어·개수·요청 동사(추천해줘/골라줘…)·메타 표현·불용어를 걷어낸 핵심어만 query 로
     남긴다(없으면 ''). 예: "아무거나 10개만 추천해"→query='' sort=random limit=10(순수 무작위, kind 등 필터 유지),
     "온천 나오는 거 아무거나 5개"→query='온천 나오는' tags=[온천] sort=random(관련도 top-K 안에서 무작위),
     "가장 인기 있는 10개 보여줘"→query='' sort=popular limit=10(필터 범위 전체를 usage 식으로 정렬).
   ※ _extract_count: "N개/N편/N건/N작품"(1..100, '별점 4개' 같은 평점 표현 제외)이 있으면 그 N 이 UI limit 보다 우선.
   ※ _extract_tags: 세 단계로 태그를 찾는다(최대 4개, 겹치지 않게).
     ① 표기 정규화 — 질문·태그 양쪽 공백 제거 후 비교('남의거' = '남의 거').
     ② 이름·별칭 — DB tags.name(2자+) 과 tags.description 의 쉼표 목록(별칭, 예: 불륜←외도)을
        최장 우선 부분문자열 매칭. 놓치는 표현은 그 태그의 description 에 추가하면 된다(10분 캐시).
     ③ 의미 매칭 — ①② 로 덮이지 않은 어절(1~2어절, 숫자 든 어절 제외)을 bge-m3 로 태그 이름·별칭과
        비교해 코사인 ≥ config ranking.tag_semantic_threshold(0.82)면 채택
        (전화하면서→통화하면서, 훔쳐보는→훔쳐보기, 취해서→술취한). 'M:N' 명수 태그는 제외.
     결과는 OR 그룹 목록이다. 두 태그 사이가 선택 접속어(이나/나/아니면/또는/혹은/
     거나/든지/든가)뿐이면 같은 그룹, 아니면 새 그룹 — 그룹 내부 OR · 그룹 간 AND.
     단독 그룹은 tags(AND), 2개 이상인 그룹은 tag_any_groups 로 주입.
     예: "온천 며느리"→tags=[온천,며느리], "사무실이나 온천에서 음란하게"→tags=[음란]
     tag_any_groups=[[사무실,온천]] = (사무실 OR 온천) AND 음란.
   ※ _extract_count_tags: 남녀 명수 → 카운트 태그(M:N=앞 남자·뒤 여자, 값 1/2/n). '여러 남자'→남=n→
     tag_any=[n:1,n:n](OR 한 그룹), '여자 2명'→여=2→[1:2,2:2]. 태그 필터는 tag_groups(그룹내 OR·그룹간 AND):
     테마 태그=AND, 카운트=OR 한 그룹. 예: "온천에서 여러 남자" → 온천 AND (n:1 OR n:n).
                              │
        ┌─────────────────────┴─────────────────────┐
        ▼                                           ▼
   Qdrant videos                              SQLite FTS5
   (BGE-M3 임베딩)                              (BM25)
   payload 필터로 actress/year 등 적용         WHERE actress=? AND year=?
        ▼                                           ▼
   [(opus, sem_score)] × N                    [(opus, bm_score)] × N
        │                                           │
        └──────────────── RRF ─────────────────────┘
                          │
                          ▼
              ranker.rank(): 가중치
                semantic 0.70
                fts      0.15
                usage    0.10   (play / like_count)
                recency  0.05   (last_play, half_life=180d)
                          │
                          ▼
                  [hit] × limit
```

RRF (Reciprocal Rank Fusion) = `Σ 1 / (k + rank_i)`. 점수 스케일이 다른 두 검색기를 자연스럽게 합치는 표준 트릭.

**후보 깊이**: 두 검색기는 각각 `config.yaml ranking.candidate_depth`(300)개씩 후보를 가져와 합친다(요청 건수와 무관).
얕으면 한쪽 목록에만 있는 정확 매칭이 합산에서 밀린다 — 포스터 캡션에 '청바지' 가 있는 영상이 키워드 검색에서는
상위여도 의미 검색 상위에 없으면 점수가 낮아진다. 실측 '청바지 입은 영상 보여줘' 상위 20 중 청바지 포스터:
후보 60 → 6건, 300 → 20건(검색 시간 차이 없음). 정렬 의도 모드는 이렇게 합친 관련도 상위 `max(limit*5, 50)` 안에서 재정렬한다.

**모든 자연어 검색이 안 되면** (filter 만 있고 query 없음): SQLite 메타 only 폴백 (`_meta_only_search`).
예: "2023년 7월 발매작" → query 없이 year=2023, month=7 만으로 정렬.

## 5. 이미지/얼굴 검색 흐름

자연어 검색(`/api/search`) 이 아니라 **별도 엔드포인트**.

### 이미지 한 장 → 비슷한 포스터 (`/api/image/search`)

1. 업로드된 이미지를 OpenCLIP ViT-L/14 로 768d 임베딩.
2. Qdrant `posters_clip` 검색 — 포스터당 7타일(전체+절반2+4분면) 점이 있으므로
   `query_points_groups(group_by="opus")` 로 포스터별 최고점 1개만 top-K
   (절반·조각 이미지 질의도 대응 타일에 매칭, 같은 포스터의 결과 도배 방지).
3. opus 로 SQLite 메타 join → hit.

### 이미지 한 장 → 배우 매칭 (`/api/face/search`)

1. InsightFace 로 얼굴들 검출 → 가장 큰 얼굴 하나를 쓴다.
2. 그 얼굴 512d → Qdrant `faces` 에서 가까운 얼굴 N개(`face_neighbors`).
3. 얼굴마다 배우를 정한다 — 클러스터의 라벨(canonical_name), 또는 단독 출연작의 배우.
4. 배우별로 닮은 정도를 합산해 순위를 낸다. 얼굴의 기여는 유사도에서 N개 중 최저 유사도를 뺀 값이라, 가까운 얼굴일수록 크게 반영되고 멀리 있는 얼굴이 개수로 순위를 올리지 못한다.

### 포스터 OCR 텍스트 검색 (`/api/search/poster-ocr`)

1. 사용자 쿼리를 BGE-M3 임베딩.
2. Qdrant `poster_ocr` top-K.
3. opus 로 SQLite 메타 join + payload 의 ocr_text 포함하여 응답.

## 6. 모델 메모리 관리

GPU 12GB 한정이라 모두 동시 로드 불가. 정책:

- **LLM**: Ollama 가 keep-alive 후 자동 unload (`bin/ai/nightly_index.ps1` 에서 명시적 unload 가능).
- **BGE-M3, CLIP, InsightFace**: 첫 요청 시 lazy load, 이후 process 종료까지 유지.
- 야간 인덱싱 단계 사이에는 큰 모델을 unload 하도록 nightly 스크립트가 순서 조정.

## 7. 평가

`eval/golden.yaml` 의 케이스를 `eval/run_eval.py` 가 검색 API 로 자동 검증한다. 케이스 종류: 배우·키워드·의미·날짜·
사용 신호·kind·OCR·얼굴, 그리고 **검색 품질(`quality-*`)** — 태그 매칭(공백·별칭·의미)·포스터 캡션 일치·0건 완화처럼
실제로 문제가 됐던 질문이다. 통과 기준: 정답률 ≥ 85%.

검사 항목(`expect`): `min_results`·`max_results`·`contains_actress`·`contains_opus`·`all_must_have`·`same_result_as`
그리고 `tags`(첫 검색에 걸린 태그에 포함)·`no_tags`·`caption: {any, min}`(결과 중 캡션 일치 건수)·`relaxed`(0건 완화 여부).
케이스 최상위 `limit`·`kind` 는 요청에 그대로 실린다.

```powershell
.\.venv\Scripts\python.exe eval/run_eval.py                 # 전체 (운영 API https://ai.kamoru.jk:8000)
.\.venv\Scripts\python.exe eval/run_eval.py --tag quality -v  # 검색 품질만, 실패 사유 출력
.\.venv\Scripts\python.exe eval/run_eval.py --local           # API 대신 작업 트리 코드로 — 재시작 없이 변경 전후 비교
.\.venv\Scripts\python.exe eval/run_eval.py --from-log 20     # 골든셋 추가 후보(아래 query_log)
```

검색 코드(`packages/rag/*`, `config.yaml ranking.*`)를 바꿀 때는 바꾸기 전과 후에 `--tag quality --local` 을 돌려 비교한다.
결과는 `eval/results/{ts}.json`(gitignore).

**질의 기록(`query_log`)**: API 는 검색마다 질문·도구 호출과 인자·호출별 건수·지연·결과 수를 `query_log` 에 남긴다
(`apps/api/main.py _log_query`, 0건 완화가 일어나면 `search_videos` 가 두 번 — 첫 건수 0 — 기록된다).
`--from-log N` 은 그중 완화가 일어났거나 0건으로 끝난 최근 질문을 보여 준다 — 골든셋에 추가할 질문을 실제 사용에서 고른다.
