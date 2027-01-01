# Flay-Ground

로컬 비디오 컬렉션(`K:\Crazy\*`)을 **관리·스트리밍·검색**하는 완전 로컬 개인 프로젝트.
화면과 API 는 모두 `flay-ai` 가 맡는다.

| 컴포넌트 | 역할 | 스택 | 서비스 |
| --- | --- | --- | --- |
| [`flay-ai/`](#flay-ai) | 로컬 LLM + RAG 자연어 검색, 얼굴·OCR·CLIP 인덱싱, 일기형 대화, 일상 대화 챗봇, 영상 안정화·화질 개선·자막 | Python 3.11 · FastAPI · Qdrant · Ollama · Next.js 16 | `https://flay.kamoru.jk` (화면 — `/` Flay, `/ai` AI), `https://ai.kamoru.jk:8000` (AI API) |

## 저장소 구조

```
flayground/
├── flay-ai/             # apps/{api,flay,web} · packages/{flay,indexer,rag,diary,talk,enhancer,stabilizer,subtitler,icogen} · tests · eval
├── bin/                 # 실행·운영 스크립트(PowerShell) — flay.ps1(전체) · common.ps1 · ai/ · backup/
├── docs/                # 문서 — plans/·design/(공용) · flay-ai/
├── .claude/skills/      # Claude Code 스킬
├── .cert/               # kamoru.jk.{key,pem} 자체 서명 인증서 (gitignore)
├── CLAUDE.md            # AI 지침 (루트 기본 + 각 폴더 CLAUDE.md 상세)
└── LICENSE, .gitignore, .gitattributes, .editorconfig, .prettierrc, .markdownlint.json
```

## 시스템 요구사항

- Windows 11, NVIDIA GPU 12GB+ (flay-ai, CUDA 12.4)
- Node.js 22 + **yarn 1.x** (`npm install -g yarn`) — `flay-ai/apps/web`
- Python 3.11 + [uv](https://docs.astral.sh/uv/) (flay-ai, `.venv`)
- Docker Desktop (Qdrant), [Ollama](https://ollama.com/) (flay-ai)
- hosts 매핑: `flay.kamoru.jk`, `ai.kamoru.jk` → 127.0.0.1, 자체 서명 인증서 `.cert/kamoru.jk.{key,pem}`

## 빠른 시작

운영 모드(빌드 → 기동, 현재 터미널 백그라운드, 새 창 없음):

```powershell
bin\flay.ps1 start        # 전체 기동 (flay 는 화면을 빌드한 뒤 기동)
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
bin\ai\api.ps1 | flay.ps1 | qdrant.ps1 | ollama.ps1 <start|stop|restart|status> [-SkipBuild] # flay = next build 후 Flay 서버
bin\ai\reindex.ps1 <quick|sync|full|clean> # flay-ai 재인덱싱
```

개발 모드(핫리로드)는 `bin\dev.ps1`(전체 재기동)이나 `.vscode/launch.json` 의 구성으로 띄우거나, 화면은 `flay-ai/apps/web` 에서 `yarn install` → `yarn dev`. 두 서버(Flay 서버 `--reload`, `yarn dev`)가 떠 있으면 `https://flay.kamoru.jk` 에서 저장 즉시 반영된다. 상세는 [`bin/ai/README.md`](bin/ai/README.md), [`docs/flay-ai/dev-guide.md`](docs/flay-ai/dev-guide.md).

---

## flay-ai

로컬 비디오 컬렉션의 메타데이터·포스터를 로컬 LLM 챗봇으로 자연어 검색한다. 완전 로컬(외부 네트워크 노출 없음).

| 영역 | 기술 |
| --- | --- |
| 백엔드 | Python 3.11 + FastAPI + uvicorn (`apps/api/` AI·GPU `:8000`, `apps/flay/` 일상용 `:443`) |
| 프론트 | Next.js 16 + React 19 + Tailwind 4 (`apps/web/`, 빌드한 화면은 `apps/flay` 가 서빙, 개발 서버 `:3000`) |
| 벡터 DB | Qdrant (Docker, `:6333`) — videos / posters_clip / faces / poster_ocr / poster_caption |
| 관계 DB | SQLite (`data/sqlite/flay.db`) + FTS5(trigram) |
| LLM | Ollama (`config.yaml.models.*`, `:11434`) — 검색·일기·대화·비전 캡션 |
| 임베딩 | BGE-M3 (1024d), OpenCLIP ViT-L/14 (768d), InsightFace buffalo_l (512d), RapidOCR, NLLB-200 |

디렉토리: `apps/`(API + 웹), `packages/`(indexer · rag · diary · talk · enhancer · stabilizer · subtitler · icogen · settings), `config.yaml`(경로·모델·포트), `tests/`, `eval/`, `scripts/`(파이썬 진단 스크립트). 런타임 데이터(SQLite·첨부·잡 산출물)는 저장소 밖 `config.yaml` 의 `data_root`(`C:\kamoru\Flay\data`)에 두며, 문서의 `data/…` 는 이 폴더를 뜻한다.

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
| Flay-Weekly-Backup | `bin\backup\flay-backup.ps1` (정보 DB·인스턴스·아카이브 zip → iCloud) | 주 1회 |
| flayAI Backup Tier1 | `bin\backup\backup-tier1.ps1` (SQLite·일기 자산·private 오버라이드) | 매일 |
| flayAI Backup Tier2 | `bin\backup\backup-tier2.ps1` (사진 결과물 zip·Qdrant 스냅샷) | 주 1회 |

등록: `bin\backup\register-schedule.ps1`.

## 문서

- [`docs/plans/`](docs/plans/) — 공용 계획 (모노레포 통합, 데스크톱 셸)
- [`docs/design/`](docs/design/) — 디자인 참고
- [`docs/flay-ai/`](docs/flay-ai/) — flay-ai 동작 설명서·설계·TODO

## 라이선스

MIT — [LICENSE](LICENSE) 참고. 개인 학습·사용 목적 프로젝트.
