# flay-ai 리팩토링 — 구조와 남은 일

flay-ai 소스를 문법·타입, 프론트·백엔드 경계, 공통화, 성능 관점에서 정리한 결과로 자리 잡은 공용 모듈과, 아직 하지 않은 일을 적는다. 원칙은 저장소 `CLAUDE.md` 의 "단순함 > 변경 범위 최소화 > 함수 응집도" — 실제로 두 군데 이상 겹친 것만 합치고, 한 곳에서만 쓰는 코드는 추상화하지 않는다.

## 검사 기준

| 항목 | 현재 |
| --- | --- |
| 파이썬 테스트(`pytest -q`) | 464개 통과, 약 17초 |
| ruff(E,F,W,I,UP) | 0건 |
| mypy(`python -m mypy apps packages`, 설정은 `pyproject.toml [tool.mypy]`) | `apps/` 0건, `packages/` 69건(indexer 29 · stabilizer 17 · photo 11 · showcase 8 · subtitler 5 · icogen 3 · rag 2 · diary 2 — 대부분 numpy·OpenCV 타입 표기) |
| 웹 `tsc --noEmit` · `yarn lint` | 0건 |
| 웹 테스트 | 없음(테스트 도구를 들이지 않는다) |
| 웹 큰 화면(줄 수 · `useState`) | merge 2,101 · 49 / edit 1,648 · 35 / video 1,593 · 16 / talk 1,200 · 29 / portrait 1,178 · 27 / diary 855 · 16 |

변경 전후로 위 검사를 돌린다. 백엔드를 고치면 API 를 재시작한다.

## 공용 모듈 — 새로 만들기 전에 여기부터 찾는다

**백엔드**

| 모듈 | 내용 |
| --- | --- |
| `packages/jobstore.py` | 영상 잡(화질 개선 · 안정화 · 연출) 저장소 `JobStore` — 상태 읽기·쓰기 · 목록 · 오래된 잡 정리. 잡 ID 는 16자리 16진수만 받는다 |
| `apps/api/routers/_jobs.py` | 영상 잡 워커 띄우기 · 종료 감시(`Workers`), `quick_duration` |
| `apps/api/indexer_jobs.py` | 인덱서 잡의 정의(`ALLOWED_JOBS` · `PIPELINE_DEFS` · `GPU_JOBS`) · 상태 · 시작 · 일시정지 · 재개 |
| `apps/api/routers/_gpu.py` | `keep_only`(쓰는 모델만 남기기), `gpu_busy`(도는 GPU 잡 확인 — 영상 잡의 `running` 과 최근 60초 안의 `queued`, 사진 지시 편집, GPU 인덱서 잡) |
| `apps/api/deps.py` | 로컬 접속 검사 `require_local(request, 문구)` |
| `apps/api/sse.py` | `sse_frame` · `SSE_HEADERS` · `poll_stream` |
| `packages/ollama.py` | `ollama_url(path)`, `stream_chunks(resp)` |
| `packages/jsonfile.py` | `write_json_atomic` — 임시 파일에 쓰고 바꿔치기 |
| `packages/settings.py` | `load_config` · `repo_path` · `VENV_PYTHON`(워커 서브프로세스의 파이썬) |
| `packages/rag/retriever.py` | `sql_filter_conditions()` — FTS 검색과 메타 전용 검색이 함께 쓰는 SQL 조건 |

**프론트(`apps/web/src/app`)**

| 모듈 | 내용 |
| --- | --- |
| `_components/api.ts` | `API_BASE` · `FLAY_WEB` · `openFlayPopup` · `failure`(실패 응답 → 오류) · `api`(JSON 호출) · `readSse`(SSE 읽기) |
| `studio/ui.ts` | 스튜디오 화면이 함께 쓰는 클래스 상수(`SMALL_BUTTON` · `FIELD`) |
| `studio/edit/editApi.ts` | 지시 편집 · 사진 합성 · 갤러리가 함께 쓰는 타입 · 주소 · 상수와 `runEdit` · `deleteResult` · `fetchSource` · `fetchModels` · `useGalleryLink` · `isMerge` |
| `studio/merge/compose.ts` · `prompt.ts` | 사진 합성의 기하 · 캔버스 함수, 지시문 문장과 `buildPrompt` |

검색 SSE(`POST /api/search`)는 `apps/web` 말고도 `flay-web/frontend/src/ai/flayAiSearch.ts` 와 `eval/run_eval.py` 가 읽는다. 이 계약과 `hit` 필드는 세 곳을 함께 봐야 한다.

## 남은 일

**백엔드**

| 내용 | 위치 | 비고 |
| --- | --- | --- |
| 거의 동시에 낸 영상 잡 둘이 함께 통과할 수 있다 | 각 잡 라우터의 `gpu_busy` 확인과 잡 만들기 사이 | 확인과 생성을 한 잠금으로 묶어야 막힌다 |
| 자막의 음성 인식이 GPU 를 쓰지만 `gpu_busy` 가 보지 않는다 | `routers/subtitle.py` 의 드레인 | |
| 이벤트 루프에서 도는 동기 호출 | 일기의 회상 검색(임베딩) · 태그 추출 · 요약, 대화의 답변 중 저장(`packages/talk/chat.py`) | 라우트가 연 SQLite 연결을 받아 쓰는 구조라, 연결을 함수 안에서 열도록 바꿔야 스레드로 넘길 수 있다 |
| 포스터 응답에 캐시 헤더가 없다 | `main.py` 의 `/static/posters/{opus}` | 포스터가 바뀌어도 주소가 같아 길게 둘 수 없다 |
| 긴 함수 | `rag/router.py` 의 `route_search`, `stabilizer/engines/person.py` 의 `run_person` | 고정해 둘 테스트 · 평가가 먼저 있어야 한다 |
| 쓰이지 않는 코드 | `rag/router.py` 의 `SYSTEM_PROMPT` 끝 2차 생성용 지시문, `_call_chat` 의 `stream=True` 분기 | |
| mypy `packages/` 69건 | 위 표 | numpy · OpenCV 표기가 대부분이라 손이 많이 간다 |
| Windows 에서 `os.replace` 가 동시 읽기와 겹치면 `PermissionError` 가 날 수 있다 | `packages/jsonfile.py`, `packages/jobstore.py` | 재현하지 않았다 |
| 잡의 취소 · 삭제와 워커 종료 감시 사이의 짧은 경쟁 | `routers/_jobs.py` | |
| 결과가 어느 화면에서 만든 것인지 서버와 화면이 각자 판정한다 | 서버 `list_results` 의 `origin` 필터, 프론트 `isMerge` | 서버가 결과 항목에 `origin` 을 넣으면 한 곳이 되지만 응답 계약이 바뀐다 |
| 편집 `done` 이벤트가 저장한 그림을 base64 로도 내려보낸다 | `routers/photo.py` | 화면은 다음 결과가 오면 저장된 파일 주소로 바꿔 쓴다. 빼려면 계약이 바뀐다 |

**프론트**

| 내용 | 위치 | 비고 |
| --- | --- | --- |
| 큰 화면의 상태가 한 컴포넌트에 몰려 있다 | merge · edit · talk · portrait · video | 파일은 나눴고 상태는 그대로다. 나눌 때는 화면 동작 확인이 필요하다 |
| 입력할 때 다시 그려지는 것 | 일기의 오늘 대화 · `AssistantBlock` · `MediaPane`, 검색의 `UserBubble` | React Profiler 로 재고 체감이 있을 때만 |
| 토큰이 없는 원시 색 | 관리자의 일시정지 · 재개 표시(`sky`, `IndexerSection.tsx` · `JobControls.tsx`), 검색의 도구 칩(`cyan`) | 대응 토큰을 만들지부터 정한다 |
| 라이트 테마에서 `warning` · `success` 글자의 대비가 낮다 | 관리자의 작업 버튼 · 상태 배지 · 로그, 자막의 상태 배지 | 토큰 값(`globals.css`)을 조정할 일이다 |
| 키보드로 조작할 수 없는 요소 | 인물 뽑기의 장면(`img onClick`) | |
| 덮개의 초점 처리 | 여러 화면의 크게 보기 · 창이 열릴 때 초점을 옮기거나 가두지 않는다. 대화의 사진 크게 보기 · 설정 창은 Esc 로 닫히지 않는다 | |
| 갤러리가 탐색기에서 직접 지운 파일을 바로 알아채지 못한다 | `Gallery.tsx` — 새 결과 알림에는 최신 20건만 받는다 | 새로 고치면 맞춰진다 |

**문서**

| 내용 | 위치 |
| --- | --- |
| "허용된 job 값"에 `caption-posters` · `refresh` · `rebuild` 가 없다 | `docs/flay-ai/admin.md` |
| "4 컬렉션", "결과를 LLM 에 다시 넣어 답변 생성" | `docs/flay-ai/README.md` |
| 없는 화면(`app/enhance/` · `app/stabilize/`)을 가리키고, 구현된 60fps 가 남은 일에 있다 | `docs/flay-ai/video-enhance-plan.md` · `video-stabilization-plan.md` |
| "메서드는 GET/POST 만" | `.claude/skills/ai-add-api-endpoint/SKILL.md` |
| 머리 docstring 의 `tool_result.items` | `flay-ai/eval/run_eval.py` |

## 하지 않는 것

- **확대 · 이동 구현 4벌의 통합**(merge · Gallery · photo · portrait): 좌표계와 끌기 규칙이 달라 합쳐도 이득이 작다.
- **RRF 결합 3곳의 통합**: 후보의 타입이 서로 다르다.
- **OpenAPI 로 타입 생성**: 응답이 손으로 만든 dict 라 Pydantic 모델부터 만들어야 한다. 지금 규모에는 과하다.
- **프론트가 조립하는 지시문을 서버로 옮기기**: 미리보기와 직접 고치기에 지금 구조가 맞다.
- **쓰지 않는 라우트 삭제**(enhance · stabilize 전체, 검색 보조 라우트 등): 저장소 밖 호출자를 확인하지 못했다.
- **`LEGACY_UI` 로 숨긴 인물 뽑기 화면 삭제**: 숨겨 두기로 한 것이다.
- **목록용 줄인 그림 엔드포인트**: 보류 중이다.
- **웹 테스트 도구**: 의존성을 늘리지 않는다. 프론트는 타입 검사 · 린트와 화면 확인에 기댄다.
- **ruff 규칙 확대**: 확장 규칙은 379건이 나오고 대부분 매직 값 · 인자 수 · 복잡도라 얻는 것이 적다.
- **로컬 접속 검사를 일기 · 대화 · 얼굴 라벨 저장으로 넓히기**: 지금 범위를 유지한다.
- **GPU 모델 내리기(`keep_only`)를 검색 보조 · 요약 · 번역 경로에 더 넣기**: 모델을 더 자주 다시 올리게 된다.
- **화면을 떠날 때 진행 중인 편집 끊기**: 끝까지 돌아 저장되는 지금 동작을 유지한다.
