# API Reference

베이스 URL: `https://ai.kamoru.jk:8000` (자체 서명 TLS). 모든 엔드포인트는 로컬 전용 (127.0.0.1 / localhost / ::1 / ai.kamoru.jk) — 공용 인터넷 노출 금지.

## 검색

### `POST /api/search`

SSE 스트리밍. RAG + LLM 응답. UI 의 메인 흐름.

요청:

```json
{
  "query": "Alice 출연작",
  "history": [
    { "role": "user", "content": "..." },
    { "role": "assistant", "content": "..." }
  ],
  "limit": 10,
  "kind": "instance"
}
```

`limit`(1~100, 기본 10)은 검색 결과 최대 개수(질문에 "5편" 처럼 개수가 있으면 그것이 우선), `kind`(`instance` | `archive`, 옵션)는 비우면 전체.

응답: `text/event-stream`. `data:` 줄 마다 JSON 1건.

이벤트 타입:

- `tool_call`  — `{type, name, args}`
- `tool_result` — `{type, name, result}` (`result` 는 도구의 반환값 그대로 — `search_videos`·`similar_to` 는 `[hit, ...]` 배열, `get_video` 는 `hit` 또는 `null`, `get_actress`·`stats` 는 객체)
- `token`       — `{type, text}`
- `done`        — `{type, message, tool_calls: [{name, args}]}`
- `error`       — `{type, message}`

`hit` 구조 (자주 등장):

```ts
{
  opus: string,
  title: string|null,        // ko 우선, 없으면 jp
  title_jp: string|null,
  title_ko: string|null,
  studio: string|null,
  release_date: string|null, // "YYYY-MM-DD"
  year: number|null,
  month: number|null,
  kind: "instance" | "archive",
  rank: number,
  play: number,
  like_count: number,
  actresses: string[],       // canonical 이름들
  poster_path: string|null,
  video_path: string|null,
  playable: boolean,
  score?: number,
  // 컨텍스트별 추가 필드 (예: ocr_text)
}
```

## 메타 검색

### `POST /api/search/videos`

자연어 검색(`/api/search`)의 LLM 라우팅을 거치지 않고 직접 도구 호출.

```json
{
  "query": "회사 일상",
  "actress": "alice",
  "studio": "StudioA",
  "year": 2023, "month": 7,
  "kind": "instance",
  "playable": true,
  "min_rank": 4,
  "tag": "office",
  "limit": 10
}
```

응답: `{ "items": [hit, ...] }`

### `GET /api/videos/{opus}`

영상 단일 조회.

### `GET /api/actresses/{name}`

배우 메타 + 대표작.

### `GET /api/similar/{opus}?exclude_watched=true&limit=10`

의미적으로 비슷한 영상.

## 번역

### `POST /api/translate`

```json
{ "text": "...", "target": "ko", "sentencewise": true }
```

응답: `{ "text": "..." }`

> 일본어→한국어/영어 전용(소스는 일본어로 가정). 외부 시스템 연동 상세(계약·예시·제약·CORS)는
> [translate-api.md](translate-api.md) 참고.

## 이미지 검색 (CLIP)

### `POST /api/image/search/text`

텍스트 → 포스터 검색. **CLIP cross-modal(`posters_clip`) + VLM 캡션 의미검색(`poster_caption`, bge-m3)을 RRF 로 결합한 하이브리드.** CLIP 의 약한 한국어 자연어를 캡션이 보완한다. (`poster_caption` 은 `caption-posters` 단계로 채워짐. 없으면 CLIP 단독으로 자동 폴백.)

```json
{ "query": "해변 교복", "limit": 10, "kind": "instance" }
```

### `POST /api/image/search`

이미지 업로드 → 비슷한 포스터.

```
multipart/form-data:
  file: <image>
query:
  limit: 1~50 (기본 12)
  kind:  instance | archive   (옵션)
```

응답: `{ "items": [hit, ...] }`

## 얼굴 검색

### `POST /api/face/search?top_k=5&face_neighbors=50`

이미지에서 가장 큰 얼굴 하나를 골라, 그 얼굴과 닮은 배우 순위와 가까운 얼굴을 돌려준다.

```
multipart/form-data:
  file: <image>
query:
  top_k: 반환할 배우 수 (1~20, 기본 5)
  face_neighbors: 순위 계산에 쓸 가까운 얼굴 수 (10~200, 기본 50)
```

응답:

```json
{
  "actresses": [ { "name": "alice", "faces": 4, "best_score": 0.344, "likeness": 0.618 }, ... ],
  "neighbors": [ { "opus": "ABC-123", "face_idx": 0, "cluster_id": 12, "score": 0.344, "actresses": ["alice"] }, ... ],
  "faces_detected": 1,
  "elapsed_ms": 168
}
```

- `actresses` 는 `likeness`(닮은 정도) 내림차순이다. 얼굴 하나의 기여는 `(그 얼굴의 유사도 - 가져온 얼굴 중 최저 유사도) × 가중치`이고, 가중치는 클러스터 라벨로 배우를 알면 2, 단독 출연작이라 알면 1 이다. `faces` 는 가져온 얼굴 중 그 배우 얼굴 수, `best_score` 는 그중 최고 유사도.
- `neighbors` 는 유사도 내림차순 상위 10개 — 같은 품번은 가장 가까운 얼굴 하나만 넣는다.
- 얼굴을 찾지 못하면 두 목록이 비고 `message: "no face detected"` 가 붙는다.

## 얼굴 라벨링 (관리)

### `GET /api/face/clusters?limit=50&offset=0&min_size=2&only_unlabeled=false&has_instance=false`

얼굴 클러스터 목록. 라벨링 UI 가 사용. `limit` 1~500, `min_size` 는 클러스터의 최소 얼굴 수, `only_unlabeled` 는 라벨 없는 것만, `has_instance` 는 보유(`instance`) 영상의 얼굴이 있는 것만.

### `GET /api/face/clusters/{cluster_id}/samples?limit=12`

클러스터 대표 얼굴 샘플 (썸네일).

### `POST /api/face/clusters/{cluster_id}/label`

```json
{ "canonical_name": "alice", "confidence": 1.0 }
```

사람이 직접 라벨 부여. (`canonical_name` 을 `null` 로 보내면 제거, `confidence` 는 옵션 — 비우면 1.0)

## 포스터 OCR 검색

### `POST /api/search/poster-ocr`

```json
{ "query": "S Model", "limit": 10, "kind": "instance" }
```

응답: `{ "items": [hit + ocr_text, ...] }`

## 대화

일상 대화 챗봇(`/ai/talk` 화면, `packages/talk`). 모델은 `config.yaml.models.talk_llm`, 수치는 `talk:` 절.

프로필 칸(`persona`·`me`·`imagine`·`imagine_tail`·`emphasis`)과 인물 목록은 **설정 세트**(`talk_sets`) 단위로 둔다. 대화는 만들 때 세트 하나를 골라 고정하고(`talk_sessions.set_id`), 매 턴 그 세트의 프로필·인물로 system 을 만든다. 새 세트는 마지막(id 가 가장 큰) 세트의 프로필 칸과 인물을 복사해 시작하고, 그 뒤로는 서로 따로 고친다. 세트를 지우면 그 세트를 쓰던 대화는 남은 첫 세트로 옮겨지며, 마지막 하나는 지울 수 없다. `set_id` 를 받는 요청에서 값을 빼면 첫(id 가 가장 작은) 세트를 쓴다.

매 턴 모델 입력은 system 한 개(성격·말투 → 사용자 정보 → 자주 나오는 사람 → 지금까지 대화 요약)와 요약되지 않은 최근 대화 원문이다. 직전 응답의 토큰 수(`prompt_eval_count + eval_count`)가 `talk.summarize_at_tokens` 를 넘으면 다음 턴을 시작할 때 최근 `talk.keep_recent` 개를 뺀 앞부분을 기존 요약에 합쳐 다시 쓴다. 수동 요약(`/summarize`)은 토큰 수와 상관없이 마지막 한 쌍(2개)만 남기고 앞부분을 모두 요약에 합친다 — 예전 답의 원문이 입력에서 빠지므로 고친 성격·말투가 진행 중인 대화에도 바로 적용된다. 요약은 세 항목(`[사용자에 대해 알게 된 것]` → `[지금 이야기 중인 화제]` → `[있었던 일]`)으로 저장하며, `[있었던 일]`은 최근 `talk.summary_keep_events` 줄만 그대로 두고 넘친 오래된 줄은 모델에 한 번 더 물어 `- 그 전: …` 한 줄로 뭉친다 — 요약이 응답 상한(`talk.summary_max_tokens`)에서 잘리지 않게 길이를 묶는다. 원문은 DB(`talk_messages`)에 그대로 남는다. 최근 대화의 마지막이 챗봇 답이면(이어 말하기) 같은 화제로 계속 말하라는 지시(`prompts.CONTINUE_PROMPT`)를 그 턴의 입력 끝에만 붙이고 저장하지 않는다. 대화별 스위치 `imagine`('상상해서 답하기')이 켜져 있으면 system 끝에 상상 지시문(프로필의 `imagine`, 비어 있으면 `prompts.DEFAULT_IMAGINE_PROMPT`)을 붙이고 온도를 `talk.imagine_temperature` 로 올리며, 사용자의 마지막 말 뒤에 다음 순간부터 쓰라는 지시(프로필의 `imagine_tail`, 비어 있으면 `prompts.DEFAULT_IMAGINE_TAIL`)를 그 턴의 입력에만 붙인다. 꺼져 있으면 지난 일을 지어내지 말라는 한 줄(`prompts.FACT_NOTE`)을 붙인다. 프로필의 `emphasis`(강조 단어)는 화면이 답에서 강조색으로 칠하는 목록이며, 값이 있으면 그 단어를 다른 말로 바꾸지 말라는 블록(`prompts.VOCAB_NOTE` + 단어 목록)으로 system 끝에도 붙인다. 새 인물 정보 칸의 항목 틀은 `talk_prompts.yaml`(gitignore, 예시 `talk_prompts.example.yaml`)의 `person_template` 로, 입력창 안내 문구는 같은 파일의 `input_placeholder` 로 바꾼다.

| 메서드·경로 | 본문 | 응답 |
| --- | --- | --- |
| `GET /api/talk/sessions` | — | `{sessions: [{id, title, updated_at, message_count, set_id}]}` |
| `POST /api/talk/sessions` | `{set_id?}` (본문 생략 가능) | `{id, title, updated_at, message_count, set_id}` (없는 세트는 404) |
| `GET /api/talk/sessions/{id}` | — | `{id, title, summary, summary_upto, last_prompt_tokens, imagine, set_id, messages: [{id, role, content, created_at, attachments}]}` |
| `PUT /api/talk/sessions/{id}` | `{title?, imagine?}` (보낸 항목만 변경) | `{ok}` |
| `DELETE /api/talk/sessions/{id}` | — | `{ok}` (메시지 포함 삭제, 다른 대화가 쓰지 않는 첨부 파일도 삭제) |
| `POST /api/talk/sessions/{id}/messages` | `{content?, attachments?: [url]}` (둘 중 하나는 필수, 첨부 최대 8개) | SSE |
| `POST /api/talk/upload` | multipart `file` (jpg·png·webp·gif 사진, mp4·webm·mov 동영상) | `{url, kind, bytes}` |
| `GET /static/talk-assets/{name}` | — | 첨부 파일 |
| `POST /api/talk/sessions/{id}/regenerate` | — | SSE (마지막 답을 지우고 다시 생성) |
| `POST /api/talk/sessions/{id}/continue` | — | SSE (마지막 답 뒤에 답을 하나 더 생성, 마지막 메시지가 챗봇 답이어야 함) |
| `POST /api/talk/sessions/{id}/summarize` | — | `{updated, summary, summary_upto}` (수동 요약. 요약할 원문이 없으면 `updated: false`, 모델 호출 실패는 502) |
| `GET /api/talk/sets` | — | `{sets: [{id, name, session_count}]}` |
| `POST /api/talk/sets` | `{name?}` (비우면 `세트 N`) | `{id, name, session_count}` (마지막 세트의 프로필 칸·인물을 복사) |
| `PUT /api/talk/sets/{id}` | `{name}` | `{ok}` |
| `DELETE /api/talk/sets/{id}` | — | `{ok, moved_to}` (이 세트를 쓰던 대화를 `moved_to` 세트로 옮김. 마지막 세트는 409) |
| `GET /api/talk/profile?set_id=` | — | `{set_id, persona, me, imagine, imagine_tail, emphasis, default_persona, default_imagine, default_imagine_tail, person_template, input_placeholder, model, summarize_at_tokens, persons: [{id, name, nickname, info}]}` |
| `PUT /api/talk/profile?set_id=` | `{persona?, me?, imagine?, imagine_tail?, emphasis?}` (보낸 항목만 변경) | `{ok}` |
| `POST /api/talk/persons?set_id=` | `{name, nickname?, info?}` | `{id, name, nickname, info}` |
| `PUT /api/talk/persons/{id}` | `{name, nickname?, info?}` | `{ok}` |
| `DELETE /api/talk/persons/{id}` | — | `{ok}` |

첨부 사진·동영상은 `data/talk_assets` 에 내용 SHA1 이름으로 저장하고 메시지의 `attachments`(`[{kind: "image"|"video", url, caption}]`)에 기록한다. 대화 모델에는 이미지를 직접 넣지 않는다. 메시지를 저장한 뒤 비전 모델(`config.yaml.models.vision`, 일기와 같은 묘사 프롬프트)이 하나씩 묘사해 `caption` 을 채우고, 모델 입력에서는 본문 뒤에 `[사진: 묘사]`·`[동영상: 묘사]` 줄로 붙인다(요약에도 같은 형태로 들어간다). 크기 상한은 `server.upload_max_bytes`(사진)·`server.upload_video_max_bytes`(동영상).

SSE 이벤트: `status {state: "describing" | "summarizing"}` → `token {text}` × N → `done {message, user_message, tokens}` / `error {message}`. 스트림이 도중에 끊기면 그때까지 받은 답을 저장한다.

## 크롤링

새 포스트 수집을 시작시키고, 안 본 포스트를 가장 오래된 것부터 한 건씩 보는 화면(`/crawl`)의 API(`apps/api/routers/crawl.py`, `packages/crawl`). 설정은 `config.yaml` 의 `crawl:` 절.

수집은 flay-web 백엔드의 수집 잡이 한다. 화면의 "새 포스트 가져오기" 버튼이 브라우저에서 flay-web API 를 직접 호출한다 — `POST /api/v1/crawling/collect` 로 시작하고(최대 50쪽, 이미 아는 구간에 닿으면 멈춘다), 끝날 때까지 `GET /api/v1/crawling/collect/status` 를 2초마다 조회해 읽은 쪽수·신규 건수·멈춘 이유를 보여 준다. flay-web 서버가 꺼져 있으면 버튼은 비활성이다.

수집 결과(`crawl_post`)와 본 기록(`crawl_seen`)은 flay-web 백엔드가 만드는 SQLite(`crawl.db_path`)에 있고, 이 API 는 그 파일을 직접 열어 읽고 쓴다 — flay-web 서버가 꺼져 있어도 목록 조회와 봤음 표시는 동작한다.

| 메서드·경로 | 본문 | 응답 |
| --- | --- | --- |
| `GET /api/crawl/posts?unseen=true&oldest=false&limit=60&offset=0&context=0` | — | `{total, all, items: [{opus, no, opusHref, cover, release, posted, postedHref, title, actressList, downloadList, tagList, collectedAt, seenAt, video}], context?}` (기본 최신순, `oldest=true` 면 오래된 것부터. `total` 은 조건에 맞는 건수, `all` 은 수집된 포스트 전체 건수, `no` 는 전체를 최신순으로 세운 번호 — 가장 최근이 1. `context=N` 을 주면 가장 오래된 안 본 포스트보다 과거인 포스트 N건을 가까운 것부터 `context` 에 담는다 — 안 본 포스트가 없으면 가장 최근 N건. `video` 는 품번이 `videos` 에 있으면 `{rank, play, lastModified}`, 없으면 `null`. `actressList` 항목은 `{text, href, eng, jap, favorite}` — `eng` 는 일본어명이 `actresses.local_name` 과 같으면 컬렉션 표시명, 아니면 사이트 표기에서 뽑은 영문명) |
| `PUT /api/crawl/seen/{opus}` | — | `{opus, date}` (localhost 전용. 저장소 파일이 없으면 503) |

## 에이전트

로컬 에이전트(Hermes Agent)에 일을 시키고 진행을 보는 화면(`/ai/agent`)의 API(`apps/api/routers/agent.py`). 설정은 `config.yaml` 의 `agent:` 절.

흐름: 웹 → `POST /api/agent/run` → Hermes API 서버(`agent.hermes_url`, 로컬 전용). 어떤 모델로 실행할지는 Hermes 자신의 설정(데이터 폴더 `agent.hermes_home` 의 `config.yaml` `model` 절)이 정하고, 이 API 는 지시만 넘긴다. 인증 키는 같은 폴더의 `.env`(`API_SERVER_KEY`)에서 읽는다. `start` 이벤트의 `sessionId` 를 다음 요청에 넣으면 같은 대화로 이어져 에이전트가 앞선 내용을 기억한다.

| 메서드·경로 | 본문 | 응답 |
| --- | --- | --- |
| `GET /api/agent/status` | — | `{hermes: {up, model}}` (`model` 은 Hermes 에 설정된 기본 모델 이름) |
| `POST /api/agent/power` | `{on: boolean}` | `/status` 와 같은 모양 (localhost 전용. Hermes 의 `gateway start` / `gateway stop --yes` 를 실행하고 상태가 바뀔 때까지 최대 40초 기다린다. 이미 그 상태면 아무것도 하지 않는다) |
| `POST /api/agent/run` | `{prompt, sessionId?}` | SSE (localhost 전용) |
| `POST /api/agent/runs/{run_id}/approval` | `{choice: "once" \| "deny", requestId, generation}` | `{ok}` (localhost 전용. Hermes 가 거절하면 그 상태 코드와 사유) |

SSE 이벤트: `start {runId, sessionId}` → `tool {phase: "started" | "completed" | "failed", name, preview}` × N → `token {text}` × N → `done {text}` / `error {message}`. 에이전트가 승인이 필요한 명령을 실행하려 하면 `approval {requestId, generation, command, description}` 을 보내고, 그 두 값을 그대로 담은 `/approval` 응답을 기다린다. 스트림이 도중에 끊기면 Hermes 실행도 중단한다.

선행 조건(저장소 밖):

- Hermes Agent 가 `agent.hermes_home` 에 설치되어 있고, 그 폴더의 `.env` 에 `API_SERVER_ENABLED=true`·`API_SERVER_HOST=127.0.0.1`·`API_SERVER_PORT=8642`·`API_SERVER_KEY=<임의 토큰>` 이 있어야 한다.
- 모델: Hermes `config.yaml` 의 `model` 절이 로컬 Ollama 를 가리킨다 — `provider: custom`·`base_url: http://127.0.0.1:11434/v1`·`default: flay-agent:9b`·`context_length: 65536`. 지시와 도구 실행 결과는 PC 밖으로 나가지 않는다.
- 안전장치(Hermes `config.yaml`): 작은 로컬 모델이 엉뚱한 명령을 내도 피해가 없도록 조회 전용으로 묶는다.
  - `platform_toolsets.api_server: [terminal, todo, web]` — 이 화면에서 쓰는 도구는 터미널·할 일 목록·웹 조회뿐이다(파일 쓰기·코드 실행·브라우저·메모리·스킬·예약 작업·하위 에이전트 없음).
  - `approvals.deny` — 삭제·이동·덮어쓰기(리다이렉트 포함), 프로세스·서비스 종료, 전원, 레지스트리·네트워크 설정, 설치, git·docker 상태 변경, 스크립트 파일 실행에 해당하는 명령은 승인을 묻지 않고 차단한다.
  - `approvals.mode: manual` — 차단 목록에 없더라도 Hermes 가 위험하다고 판정한 명령(`powershell -Command …` 등)은 `approval` 이벤트로 묻는다.
  - `agent.max_turns: 30`·`tool_loop_guardrails.hard_stop_enabled: true` — 한 지시의 도구 호출은 30회에서 끝나고, 같은 실패를 되풀이하면 먼저 멈춘다.
  - `terminal.cwd` 는 Hermes 폴더 안의 `cache/scratch` — 상대 경로는 이 폴더를 기준으로 한다.
- API 서버 기동(PowerShell): `$env:HERMES_HOME='C:\kamoru\Apps\hermes'; C:\kamoru\Apps\hermes\bin\hermes.exe gateway start`(중지는 `gateway stop`) — `HERMES_HOME` 을 지정하지 않으면 Hermes 가 `%LOCALAPPDATA%\hermes` 에 데이터 폴더를 새로 만든다. Windows 로그인 때 자동으로 뜨지 않으므로 쓸 때 직접 띄운다(`/ai/agent` 화면의 켜기·끄기 버튼이 `POST /api/agent/power` 로 같은 명령을 실행한다).

## 관리

### `GET /api/admin/stats`

요청자 IP 가 127.0.0.1 / localhost / ::1 / ai.kamoru.jk 가 아니면 403.

```json
{ "videos": 20818, "actresses": ..., "posters": ..., ... }
```

### `GET /healthz` — `{ "status": "ok" }`

### `GET /static/posters/{opus}` — 포스터 파일 직접 서빙

## 인증 / 보안 메모

- CORS: `config.yaml` 의 `server.cors_origins` 화이트리스트만 (`ai.kamoru.jk:3000`·`localhost:3000` 의 http/https, `https://flay.kamoru.jk`·`:8443`).
- 인증 없음. **로컬 전용 운영 전제.** 외부로 절대 노출 금지.
- `/api/admin/*` 는 추가로 client IP 검증.
- LLM 도구는 read-only. write 는 별도 라우트 (`/api/face/clusters/.../label` 처럼 명시적).

## 클라이언트 코드 예시

```ts
// 검색 스트리밍
async function* search(query: string) {
  const r = await fetch("https://ai.kamoru.jk:8000/api/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  const dec = new TextDecoder();
  const reader = r.body!.getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith("data:")) yield JSON.parse(line.slice(5));
    }
  }
}

// 메타 검색
const { items } = await fetch("https://ai.kamoru.jk:8000/api/search/videos", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ actress: "alice", year: 2023, limit: 5 }),
}).then(r => r.json());
```
