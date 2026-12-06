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
  ]
}
```

응답: `text/event-stream`. `data:` 줄 마다 JSON 1건.

이벤트 타입:

- `tool_call`  — `{type, name, args}`
- `tool_result` — `{type, name, result: {items: [hit, ...]}}`
- `token`       — `{type, text}`
- `done`        — `{type, message}`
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
  image: <file>
  limit: 10
  kind:  instance | archive   (옵션)
```

## 얼굴 검색

### `POST /api/face/search`

이미지에서 얼굴 검출 → 클러스터 매칭 → 출연작.

```
multipart/form-data:
  image: <file>
  limit: 5
```

응답:

```json
{
  "faces": [
    { "bbox": [...], "matches": [ { "cluster_id": 12, "label": "alice", "votes": 152, "confidence": 1.0 }, ... ] }
  ],
  "items": [hit, ...]
}
```

## 얼굴 라벨링 (관리)

### `GET /api/face/clusters?min_size=5&labeled=auto|manual|none&page=...`

얼굴 클러스터 목록. 라벨링 UI 가 사용.

### `GET /api/face/clusters/{cluster_id}/samples?limit=12`

클러스터 대표 얼굴 샘플 (썸네일).

### `POST /api/face/clusters/{cluster_id}/label`

```json
{ "label": "alice" }
```

사람이 직접 라벨 부여. (`null` 로 보내면 제거)

## 포스터 OCR 검색

### `POST /api/search/poster-ocr`

```json
{ "query": "S Model", "limit": 10, "kind": "instance" }
```

응답: `{ "items": [hit + ocr_text, ...] }`

## 대화

일상 대화 챗봇(`/talk` 화면, `packages/talk`). 모델은 `config.yaml.models.talk_llm`, 수치는 `talk:` 절.

매 턴 모델 입력은 system 한 개(성격·말투 → 사용자 정보 → 자주 나오는 사람 → 지금까지 대화 요약)와 요약되지 않은 최근 대화 원문이다. 직전 응답의 토큰 수(`prompt_eval_count + eval_count`)가 `talk.summarize_at_tokens` 를 넘으면 다음 턴을 시작할 때 최근 `talk.keep_recent` 개를 뺀 앞부분을 기존 요약에 합쳐 다시 쓴다. 수동 요약(`/summarize`)은 토큰 수와 상관없이 마지막 한 쌍(2개)만 남기고 앞부분을 모두 요약에 합친다 — 예전 답의 원문이 입력에서 빠지므로 고친 성격·말투가 진행 중인 대화에도 바로 적용된다. 요약은 세 항목(`[사용자에 대해 알게 된 것]` → `[지금 이야기 중인 화제]` → `[있었던 일]`)으로 저장하며, `[있었던 일]`은 최근 `talk.summary_keep_events` 줄만 그대로 두고 넘친 오래된 줄은 모델에 한 번 더 물어 `- 그 전: …` 한 줄로 뭉친다 — 요약이 응답 상한(`talk.summary_max_tokens`)에서 잘리지 않게 길이를 묶는다. 원문은 DB(`talk_messages`)에 그대로 남는다. 최근 대화의 마지막이 챗봇 답이면(이어 말하기) 같은 화제로 계속 말하라는 지시(`prompts.CONTINUE_PROMPT`)를 그 턴의 입력 끝에만 붙이고 저장하지 않는다. 대화별 스위치 `imagine`('상상해서 답하기')이 켜져 있으면 system 끝에 상상 지시문(프로필의 `imagine`, 비어 있으면 `prompts.DEFAULT_IMAGINE_PROMPT`)을 붙이고 온도를 `talk.imagine_temperature` 로 올리며, 사용자의 마지막 말 뒤에 다음 순간부터 쓰라는 지시(프로필의 `imagine_tail`, 비어 있으면 `prompts.DEFAULT_IMAGINE_TAIL`)를 그 턴의 입력에만 붙인다. 꺼져 있으면 지난 일을 지어내지 말라는 한 줄(`prompts.FACT_NOTE`)을 붙인다. 프로필의 `emphasis`(강조 단어)는 화면이 답에서 강조색으로 칠하는 목록이며, 값이 있으면 그 단어를 다른 말로 바꾸지 말라는 블록(`prompts.VOCAB_NOTE` + 단어 목록)으로 system 끝에도 붙인다. 새 인물 정보 칸의 항목 틀은 `talk_prompts.yaml`(gitignore, 예시 `talk_prompts.example.yaml`)의 `person_template` 로, 입력창 안내 문구는 같은 파일의 `input_placeholder` 로 바꾼다.

| 메서드·경로 | 본문 | 응답 |
| --- | --- | --- |
| `GET /api/talk/sessions` | — | `{sessions: [{id, title, updated_at, message_count}]}` |
| `POST /api/talk/sessions` | — | `{id, title, updated_at, message_count}` |
| `GET /api/talk/sessions/{id}` | — | `{id, title, summary, summary_upto, last_prompt_tokens, imagine, messages: [{id, role, content, created_at, attachments}]}` |
| `PUT /api/talk/sessions/{id}` | `{title?, imagine?}` (보낸 항목만 변경) | `{ok}` |
| `DELETE /api/talk/sessions/{id}` | — | `{ok}` (메시지 포함 삭제, 다른 대화가 쓰지 않는 첨부 파일도 삭제) |
| `POST /api/talk/sessions/{id}/messages` | `{content?, attachments?: [url]}` (둘 중 하나는 필수, 첨부 최대 8개) | SSE |
| `POST /api/talk/upload` | multipart `file` (jpg·png·webp·gif 사진, mp4·webm·mov 동영상) | `{url, kind, bytes}` |
| `GET /static/talk-assets/{name}` | — | 첨부 파일 |
| `POST /api/talk/sessions/{id}/regenerate` | — | SSE (마지막 답을 지우고 다시 생성) |
| `POST /api/talk/sessions/{id}/continue` | — | SSE (마지막 답 뒤에 답을 하나 더 생성, 마지막 메시지가 챗봇 답이어야 함) |
| `POST /api/talk/sessions/{id}/summarize` | — | `{updated, summary, summary_upto}` (수동 요약. 요약할 원문이 없으면 `updated: false`, 모델 호출 실패는 502) |
| `GET /api/talk/profile` | — | `{persona, me, imagine, imagine_tail, emphasis, default_persona, default_imagine, default_imagine_tail, person_template, input_placeholder, model, summarize_at_tokens, persons: [{id, name, nickname, info}]}` |
| `PUT /api/talk/profile` | `{persona?, me?, imagine?, imagine_tail?, emphasis?}` (보낸 항목만 변경) | `{ok}` |
| `POST /api/talk/persons` | `{name, nickname?, info?}` | `{id, name, nickname, info}` |
| `PUT /api/talk/persons/{id}` | `{name, nickname?, info?}` | `{ok}` |
| `DELETE /api/talk/persons/{id}` | — | `{ok}` |

첨부 사진·동영상은 `data/talk_assets` 에 내용 SHA1 이름으로 저장하고 메시지의 `attachments`(`[{kind: "image"|"video", url, caption}]`)에 기록한다. 대화 모델에는 이미지를 직접 넣지 않는다. 메시지를 저장한 뒤 비전 모델(`config.yaml.models.vision`, 일기와 같은 묘사 프롬프트)이 하나씩 묘사해 `caption` 을 채우고, 모델 입력에서는 본문 뒤에 `[사진: 묘사]`·`[동영상: 묘사]` 줄로 붙인다(요약에도 같은 형태로 들어간다). 크기 상한은 `server.upload_max_bytes`(사진)·`server.upload_video_max_bytes`(동영상).

SSE 이벤트: `status {state: "describing" | "summarizing"}` → `token {text}` × N → `done {message, user_message}` / `error {message}`. 스트림이 도중에 끊기면 그때까지 받은 답을 저장한다.

## 관리

### `GET /api/admin/stats`

요청자 IP 가 127.0.0.1 / localhost / ::1 / ai.kamoru.jk 가 아니면 403.

```json
{ "videos": 20818, "actresses": ..., "posters": ..., ... }
```

### `GET /healthz` — `{ "status": "ok" }`

### `GET /static/posters/{opus}` — 포스터 파일 직접 서빙

## 인증 / 보안 메모

- CORS: `config.yaml` 의 `server.cors_origins` 화이트리스트만 (기본 localhost:3000).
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
