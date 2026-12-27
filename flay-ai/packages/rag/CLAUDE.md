# flay-ai/packages/rag — 지침

`packages/rag/` = 검색기 + 랭커 + LLM 라우터. 검색 한 줄이 답이 되기까지의 핵심.

## 구성

| 파일 | 책임 |
| --- | --- |
| `router.py` | Ollama tool calling 흐름. `SYSTEM_PROMPT`, 1차(tool 결정)→코드 필터 보강→도구 실행→코드 요약(2차 LLM 없음) |
| `tools.py` | LLM 이 호출하는 도구 5종 + `TOOL_SCHEMA`(JSON Schema) + `TOOL_DISPATCH` |
| `retriever.py` | 하이브리드 검색: Qdrant semantic + SQLite FTS5 → RRF 결합 |
| `ranker.py` | 가중치 재정렬 (`config.yaml.ranking`) |

## 도구 5종 (read-only)

`search_videos` · `similar_to` · `get_video` · `get_actress` · `stats`.
모든 도구는 **read-only**(DB read + Qdrant search 만). write 는 별도 명시적 라우트.
새 도구 추가 시: `tools.py` 에 함수 + `TOOL_SCHEMA` 항목 + `TOOL_DISPATCH` 등록 3곳을 모두 갱신하고, `SYSTEM_PROMPT` 의 라우팅 규칙에 호출 조건을 명문화한다(절차: `.claude/skills/ai-add-rag-tool`).

## LLM (Ollama)

- 모델은 `config.yaml.models.llm`. 모델명을 하드코딩하지 말고 `_llm_model()` 사용(12GB VRAM 에선 7B 가 100% GPU 로 들어가 적합 — 14B/멀티모달은 오프로드·thinking 으로 부적합).
- **LLM 은 1차 "도구 라우팅"에만 쓴다.** 도구 결과를 자연어로 설명하는 2차 호출은 **하지 않는다** — 사용자 목적은 opus 결과(카드)이고, 코드(`_summarize_results`)가 "건수+적용 필터" 한 줄을 만든다.
- **LLM 재정렬(검색 후보를 LLM 이 다시 고르기)은 쓰지 않는다.** 7B(qwen2.5·EXAONE 3.5) 실측: 후보 40개에서는 개선 없음, 100개에서는 악화('청바지 입은 영상 보여줘' 상위 20 중 청바지 포스터 20→4건, qwen), 질문마다 4~16초 추가. 검색 품질은 후보 깊이(`ranking.candidate_depth`)·태그 매칭·0건 완화로 올린다.
- 과거의 한국어→중국어 드리프트 방어 로직(한자 컷, 3회 재시도, 한국어 강제 재주입, `_compact_tool_result`)은 **모두 제거됨**. 2차 LLM 답변을 다시 도입하지 않는 한 되살리지 말 것.
- `options`: `temperature=0.2`, `repeat_penalty=1.25` (1차 tool_call 안정용).

## 라우팅 방어 (router.py)

- tool 미호출 시 `search_videos(query=user_query)` 강제 폴백(빈손 응답 금지).
- 질문에 품번 패턴(`[A-Za-z]{2,7}-?\d{2,5}`)이 없으면 `get_video`/`similar_to` 호출을 `search_videos` 로 교체.
- `_extract_meta()` 로 year/month/min_rank/rank/min_likes/min_play/max_play/sort/kind/playable 를 정규식 추출해 `search_videos` args 에 주입(LLM 누락 방어). 평점 "N 이상"→`min_rank`, "랭크 N"/"별점 N"→`rank`, "좋아요/하트/찜 N"→`min_likes`, "재생 N 이상/이하"→`min_play`/`max_play`, "최근/마지막에 본"→`sort=recent`, "오래 안 본"→`sort=oldest`, **"아무거나/랜덤/무작위/임의로/되는대로"→`sort=random`**, **"인기/많이 본/자주 본/베스트/TOP/핫한/좋아요 많은/평점 높은"→`sort=popular`**(우선순위 random > popular > recent > oldest). studio/actress 는 query 로 semantic+FTS 매칭.
- **정렬 의도 모드**(`sort=random|popular`): 문장을 그대로 검색어로 쓰면 의미검색 잡음(예: '10' 이 든 제목, '인기' 가 든 제목)이 후보를 정하므로, `_core_terms()` 가 무작위어·인기어·개수·요청 동사(추천해줘/골라줘…)·메타 표현·불용어(가장/순으로/영상/작품…)·홀로 남은 조사를 걷어낸 **핵심어만** `query` 로 남긴다(없으면 `""`). `search_videos` 는 query 가 있으면 관련도 top-K(≥50) 안에서 재정렬(random=`random.sample`, popular=`ranker._usage_boost` 내림차순), 없으면 SQL 로 필터 범위 전체에서 정렬(random=`ORDER BY RANDOM()`, popular=`ln(1+play)+0.5*rank/5+0.3*ln(1+like)` 내림차순 — 랭커 usage 식과 동일, SQLite 내장 `ln()`).
- **개수**: `_extract_count()` 가 "N개/N편/N건/N작품"(1..100, 평점 표현 '별점 4개' 제외)을 잡으면 그 N 이 UI limit 보다 우선한다.
- **LLM 환각 인자 폐기**: LLM 이 넘긴 `year/month` 가 `_extract_meta` 로 질문에서 검출되지 않으면 버린다(7B 모델이 모호한 질의에서 `year=2023` 을 지어내는 사례 방어). studio/actress 는 검증하지 않는다.
- `_extract_tags()` 는 세 단계로 태그를 찾는다: ① 공백을 없앤 표기로 비교 ② DB `tags.name`(2자+, 10분 캐시 `_known_tags`)과 `tags.description` 쉼표 목록(별칭, `_tag_aliases`)을 부분문자열 매칭 ③ 남은 어절(1~2어절, 숫자 어절 제외)을 bge-m3 로 태그 이름·별칭과 비교해 코사인 ≥ `config.yaml.ranking.tag_semantic_threshold`(0.82)면 채택(`_semantic_tag_match`, 태그 벡터는 `_tag_vectors` 10분 캐시, `M:N` 명수 태그 제외). 겹치지 않는 모든 매칭을 **최장 우선·최대 4개**까지 찾아 **OR 그룹 목록**으로 반환. 인접 태그 사이가 선택 접속어(`_OR_JOIN_RE`: 이나/나/아니면/또는/혹은/거나/든지/든가)뿐이면 같은 그룹, 아니면 새 그룹 — **그룹 내부 OR · 그룹 간 AND**. 라우터가 단독 그룹은 `tags`(AND), 2개 이상인 그룹은 `tag_any_groups` 로 주입한다(예: '사무실이나 온천에서 음란하게' → `tags=[음란]` + `tag_any_groups=[[사무실,온천]]`). 접속어 뒤에 태그가 아닌 말이 끼면(예: '온천 아니면 집에서 음란') 묶지 않는다.
- `_extract_count_tags()` 로 남녀 명수 표현을 **카운트 태그**(`M:N` = 앞 남자수·뒤 여자수, 값 1/2/n)로 환산해 `tag_any`(OR 한 그룹)로 주입. 태그 필터는 `Filters.tag_groups`(그룹 내부 OR·그룹 간 AND): Qdrant 는 그룹마다 `should` 중첩, SQLite 는 그룹마다 `tag_id IN (...)` EXISTS. `search_videos` 의 `tags`(AND)·`tag_any`(OR 한 그룹)·`tag_any_groups`(OR 그룹 여러 개)가 모두 이 `tag_groups` 로 합쳐진다 — `tag_any_groups` 는 `TOOL_SCHEMA` 에 노출하지 않는 **라우터 주입 전용** 인자.
- **0건 완화 재검색**: `search_videos` 가 0건이고 태그 조건(`tag`·`tags`·`tag_any`·`tag_any_groups` 의 각 항목이 조건 하나)이 n 개면, `_relaxed_tag_args` 로 'n 개 중 k 개 이상 일치'(k = n-1 … 1, k=0 은 태그 없이)를 차례로 시도해 처음 결과가 나온 것을 두 번째 `tool_call`/`tool_result` 로 보낸다. 'k 개 이상' 은 크기 n-k+1 인 모든 조건 조합을 OR 그룹으로 만든 `tag_any_groups`(그룹 간 AND)로 표현한다. 요약에 '모든 조건에 맞는 결과가 없어 완화했어요(태그 3개 중 2개 이상 일치)' 가 붙는다. 태그 외 필터(연도·평점 등)는 완화하지 않는다.
- 결과 요약은 `_summarize_results()` 가 "건수+필터" 한 줄을 만들어 `token` 이벤트로 한 번 push.

## 검색 / 랭킹

- **검색 관련 변경(태그 매칭·후보 깊이·완화·랭킹 가중치 등) 전후에 `eval/run_eval.py --tag quality --local` 을 돌려 비교한다.** `--local` 은 작업 트리 코드를 직접 실행해 API 재시작 없이 잴 수 있다. 새로 문제가 된 질문은 `quality-*` 케이스로 `eval/golden.yaml` 에 추가하고, 후보는 `--from-log N`(`query_log` 의 완화·0건 질문)으로 찾는다.

- 하이브리드: `semantic_search`(Qdrant `videos`, BGE-M3) + `fts_search`(SQLite FTS5 trigram) → `rrf_merge`(RRF_K=60).
- 후보 깊이: `search_videos` 는 두 검색기에서 각각 `config.yaml.ranking.candidate_depth`(300)개를 가져와 합친다(요청 건수와 무관). 요청 건수에 묶으면(예: 3배) 키워드로만 정확히 맞는 영상(포스터 캡션 단어 등)이 RRF 에서 밀린다. 정렬 의도 모드는 그 결과의 관련도 상위 `max(limit*5, 50)` 를 풀로 쓴다.
- FTS 쿼리는 `_fts_query()` 가 토큰을 `"phrase"` 로 감싸 `OR` 결합한다 — 생 키워드는 CJK·짧은 토큰에서 `syntax error near "?"` 가 난다.
- 가중치(`ranker.rank`): semantic 0.70 / fts 0.15 / usage 0.10 / recency 0.05 (half-life 180d). 값은 `config.yaml.ranking` 에서만 조정.
- query 가 비고 필터만 있으면 `_meta_only_search`(SQL 직접 정렬) 폴백.

## SSE 이벤트 계약 (프론트와 공유)

`tool_call {name,args}` → `tool_result {name,result}` → `token {text}` × N → `done {message,...}` / `error {message}`. 이벤트 타입 이름/구조를 바꾸면 `apps/web` 의 검색 파서도 함께 수정해야 한다.
