# Flay-Ground

로컬 비디오 컬렉션(`K:\Crazy\*`)을 **관리·스트리밍·검색**하는 완전 로컬 개인 프로젝트 모노레포.
성격이 다른 세 컴포넌트가 같은 원본 데이터와 인증서를 공유하면서 독립적으로 동작한다.

| 컴포넌트 | 역할 | 스택 | 서비스 |
| --- | --- | --- | --- |
| [`flay-web/`](#flay-web) | 영화 콘텐츠 관리·스트리밍 웹 (이미지 갤러리·다이어리·금융 노트·Web Push 포함) | Node.js 22 · Express · Webpack + TS Web Components | `https://flay.kamoru.jk` |
| [`flay-mcp/`](#flay-mcp) | MCP AI 라우터 (Gemini / 외부 OpenAI 호환 API / 로컬 Ollama, Shuffle Bag 로드 밸런싱) | Node.js · TypeScript · Express | `:3002` (HTTP), MCP stdio |
| [`flay-ai/`](#flay-ai) | 로컬 LLM + RAG 자연어 검색, 얼굴·OCR·CLIP 인덱싱, 일기형 대화, 일상 대화 챗봇, 영상 안정화·화질 개선·자막 | Python 3.11 · FastAPI · Qdrant · Ollama · Next.js 16 | `https://flay.kamoru.jk:8443` (화면 — `/` Flay, `/ai` AI), `https://ai.kamoru.jk:8000` (AI API) |

## 저장소 구조

```
flayground/
├── flay-web/            # frontend/ (Webpack+TS) · backend/ (Express) · playwright/ (E2E)
├── flay-mcp/            # MCP AI 라우터
├── flay-ai/             # apps/{api,flay,web} · packages/{flay,indexer,rag,diary,talk,enhancer,stabilizer,subtitler,icogen} · tests · eval
├── bin/                 # 실행·운영 스크립트(PowerShell) — flay.ps1(전체) · common.ps1 · web/ · ai/ · backup/
├── docs/                # 문서 — plans/·design/(공용) · flay-web/ · flay-ai/
├── .claude/skills/      # Claude Code 스킬
├── .cert/               # kamoru.jk.{key,pem} 자체 서명 인증서 (gitignore, 세 컴포넌트 공유)
├── CLAUDE.md            # AI 지침 (루트 기본 + 각 폴더 CLAUDE.md 상세)
└── LICENSE, .gitignore, .editorconfig, .prettierrc, .eslintrc.js, .markdownlint.json
```

## 시스템 요구사항

- Windows 11, NVIDIA GPU 12GB+ (flay-ai, CUDA 12.4)
- Node.js 22 + **yarn 1.x** (`npm install -g yarn`) — 모든 Node 프로젝트 공통
- Python 3.11 + [uv](https://docs.astral.sh/uv/) (flay-ai, `.venv`)
- Docker Desktop (Qdrant), [Ollama](https://ollama.com/) (flay-ai)
- hosts 매핑: `flay.kamoru.jk`, `ai.kamoru.jk` → 127.0.0.1, 자체 서명 인증서 `.cert/kamoru.jk.{key,pem}`

## 빠른 시작

운영 모드(빌드 → 기동, 현재 터미널 백그라운드, 새 창 없음):

```powershell
bin\flay.ps1 start        # web + mcp + ai 전체 기동 (mcp·web·flay 는 빌드 후 기동)
bin\flay.ps1 status       # 포트·헬스 상태
bin\flay.ps1 stop         # 전체 종료
```

`-SkipBuild` 를 붙이면 기존 빌드 산출물로 바로 띄우고, `-AutoBuild` 를 붙이면 마지막 빌드 뒤로 소스가 바뀐 컴포넌트만 빌드한다. cmd.exe 에서는 `powershell -NoProfile -File bin\flay.ps1 start`.

모니터(도커 데스크톱 스타일 창 — 컴포넌트별 상태·헬스·CPU·RAM·업타임·로그, 시스템 CPU/RAM/GPU/디스크, start/stop/restart 버튼, 트레이 아이콘; `http://localhost:7777` 을 Edge `--app` 창으로 열고, 기동 시 전체 컴포넌트를 자동 기동하되 마지막 빌드 뒤로 소스가 바뀐 컴포넌트만 빌드한다 — 끄려면 `-NoAutoStart`):

```powershell
powershell -NoProfile -WindowStyle Hidden -File bin\monitor.ps1
```

컴포넌트별 운영 기동:

```powershell
bin\web\mcp.ps1 | web.ps1 <start|stop|restart|status> [-SkipBuild]                        # web = frontend(webpack)+backend(tsup) 빌드 후 기동
bin\ai\api.ps1 | flay.ps1 | qdrant.ps1 | ollama.ps1 <start|stop|restart|status> [-SkipBuild] # flay = next build 후 Flay 서버
bin\ai\reindex.ps1 <quick|sync|full|clean> # flay-ai 재인덱싱
```

개발 모드(핫리로드)는 `.vscode/launch.json` 의 구성으로 띄우거나, 각 Node 프로젝트(`flay-web/frontend`, `flay-web/backend`, `flay-mcp`, `flay-ai/apps/web`)에서 `yarn install` → `yarn dev`. 상세는 [`bin/ai/README.md`](bin/ai/README.md), [`docs/flay-ai/dev-guide.md`](docs/flay-ai/dev-guide.md).

---

## flay-web

Express 백엔드가 REST API 와 정적 프론트(`frontend/dist`, `frontend/public`)를 함께 서빙한다.

### frontend

Webpack 5 + TypeScript 멀티 엔트리 SPA, 프레임워크 없이 Web Components. SCSS, ECharts, D3 Hierarchy(메모 에디터는 라이브러리 없이 contenteditable 자체 구현).

| 명령 | 설명 |
| --- | --- |
| `yarn dev` | 개발 빌드 + 파일 감시 |
| `yarn build` | 프로덕션 빌드 (`dist/`) |
| `yarn type-check` / `yarn lint` / `yarn format` | 타입 검사 / ESLint / Prettier |

주요 모듈: `src/flay/`(핵심), `src/finance/`(금융 노트), `src/image/`, `src/movie/`, `src/pension/`, `src/ai/`(flay-mcp 연동), `src/view/`(페이지 진입점), `src/lib/`(공통 유틸·컴포넌트).

### backend

Express 4 + TypeScript(ESM), `tsx`(개발) / `tsup`(빌드). better-sqlite3(금융 노트·Web Push 구독), HTTP/2 + HTTPS(`:443`).

| 명령 | 설명 |
| --- | --- |
| `yarn dev` | tsx watch 개발 서버 |
| `yarn build` / `yarn start` | tsup 빌드 (`dist/`) / `node dist/index.js` |
| `yarn build:schema` | Swagger 스키마 생성 |

API: `/api/v1/{flay,actress,studio,tag,financial-note,stock-price,stream,push,sse}`. 설정 `config/default.json`, 데이터 `data/*.db`, 로그 `logs/`.

### playwright

E2E 테스트. dev 서버 기동 후 `https://flay.kamoru.jk/dist/page.*.html` 로 접근.

## flay-mcp

Google Gemini · 외부 OpenAI 호환 API(OpenRouter 등) · 로컬 Ollama 를 통합하는 MCP(Model Context Protocol) AI 라우터(package `mcp-nexus`). Shuffle Bag 방식으로 요청을 분산한다.

| 명령 | 설명 |
| --- | --- |
| `yarn dev` / `yarn start` | HTTP 서버 (`:3002`) |
| `yarn dev:stdio` / `yarn start:stdio` | MCP stdio 서버 |
| `yarn build` | tsup 빌드 |

환경 변수 `.env`: `GEMINI_API_KEY`, `OPENAI_COMPAT_BASE_URL`/`OPENAI_COMPAT_API_KEY`/`OPENAI_COMPAT_MODELS`, `LOCAL_AI_ENDPOINT`. 데이터 `data/model-stats.json`.

## flay-ai

로컬 비디오 컬렉션의 메타데이터·포스터를 로컬 LLM 챗봇으로 자연어 검색한다. 완전 로컬(외부 네트워크 노출 없음).

| 영역 | 기술 |
| --- | --- |
| 백엔드 | Python 3.11 + FastAPI + uvicorn (`apps/api/` AI·GPU `:8000`, `apps/flay/` 일상용 `:8443`) |
| 프론트 | Next.js 16 + React 19 + Tailwind 4 (`apps/web/`, 빌드한 화면은 `apps/flay` 가 서빙, 개발 서버 `:3000`) |
| 벡터 DB | Qdrant (Docker, `:6333`) — videos / posters_clip / faces / poster_ocr / poster_caption |
| 관계 DB | SQLite (`data/sqlite/flay.db`) + FTS5(trigram) |
| LLM | Ollama (`config.yaml.models.*`, `:11434`) — 검색·일기·대화·비전 캡션 |
| 임베딩 | BGE-M3 (1024d), OpenCLIP ViT-L/14 (768d), InsightFace buffalo_l (512d), RapidOCR, NLLB-200 |

디렉토리: `apps/`(API + 웹), `packages/`(indexer · rag · diary · talk · enhancer · stabilizer · subtitler · icogen · settings), `config.yaml`(경로·모델·포트), `data/`(SQLite·Qdrant·잡 산출물, gitignore), `tests/`, `eval/`, `scripts/`(파이썬 진단 스크립트).

```powershell
# cwd = flay-ai/
.\.venv\Scripts\python.exe -m pytest -q                       # 테스트
.\.venv\Scripts\python.exe -m ruff check .                    # 린트
.\.venv\Scripts\python.exe -m packages.indexer.cli <stage>    # 인덱서 단계 직접 실행
cd apps\web ; yarn build ; yarn lint                          # 프론트
```

문서: [`docs/flay-ai/README.md`](docs/flay-ai/README.md) (overview · architecture · indexing-pipeline · search-and-rag · api-reference · dev-guide · admin · diary · translate-api), 설계 명세 [`docs/flay-ai/AI_PLAN.md`](docs/flay-ai/AI_PLAN.md), 미해결 [`docs/flay-ai/TODO.md`](docs/flay-ai/TODO.md).

---

## 백업 (Windows 작업 스케줄러)

| 작업 | 스크립트 | 주기 |
| --- | --- | --- |
| Flay-Weekly-Backup | `bin\backup\flay-backup.ps1` (flay-web 인스턴스·아카이브 zip) | 주 1회 |
| flayAI Backup Tier1 | `bin\backup\backup-tier1.ps1` (SQLite·일기 자산·private 오버라이드) | 매일 |
| flayAI Backup Tier2 | `bin\backup\backup-tier2.ps1` (Qdrant 스냅샷) | 주 1회 |

등록: `bin\backup\register-schedule.ps1`.

## 문서

- [`docs/plans/`](docs/plans/) — 공용 계획 (모노레포 통합, 데스크톱 셸)
- [`docs/design/`](docs/design/) — 디자인 참고
- [`docs/flay-web/`](docs/flay-web/) — flay-web 문서·계획 (FlayPIP, TODO, codef · financial.note · web-push · dashboard 등)
- [`docs/flay-ai/`](docs/flay-ai/) — flay-ai 동작 설명서·설계·TODO

## 라이선스

MIT — [LICENSE](LICENSE) 참고. 개인 학습·사용 목적 프로젝트.
