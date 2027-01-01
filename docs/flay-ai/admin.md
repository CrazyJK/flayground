# 관리자 모니터링 페이지

flayAI 시스템 상태를 한눈에 확인하고 인덱서 배치 작업을 시작할 수 있는 관리자 페이지.

## 접근 방법

- URL: `https://flay.kamoru.jk/ai/admin`
- 모든 페이지 우측 상단 네비게이션 **관리자** 링크

## 화면 구성

5개 섹션이 1열(세로)로 배치됩니다. 데이터 갱신은 **SSE push** 방식입니다:

- 페이지가 `GET /api/admin/events` 스트림 하나를 구독하면, 서버가 `monitor`(시스템 지표, 1초 격자)와 `services`(Qdrant·Ollama·GPU 모델·인덱서·작업, 평소 5초/작업중 2초/작업 제어 직후 즉시) 이벤트를 push 합니다. 브라우저 주기 폴링은 없습니다.
- 서버 샘플러는 **구독자(탭)가 있을 때만** 동작하고, 탭이 여러 개여도 수집은 1회만 하여 팬아웃합니다. 탭이 숨겨지면(`document.hidden`) 클라이언트가 연결을 닫아 수집이 완전히 멈춥니다.
- 무거운 SQLite 전체 집계는 `GET /api/admin/dashboard`(화면에 들어올 때 1회) 전용으로 유지됩니다.

---

### 1. Qdrant 벡터 DB

Qdrant 컬렉션별 현황을 카드 형태로 표시합니다.

| 필드        | 설명                                               |
| ----------- | -------------------------------------------------- |
| 컬렉션 이름 | `videos` / `posters_clip` / `faces` / `poster_ocr` / `poster_caption` |
| 설명        | 컬렉션 용도 (임베딩 모델 포함)                     |
| 포인트 수   | 저장된 벡터 포인트 수                              |
| 차원        | 벡터 차원 수 (조회 가능한 경우)                    |
| 상태        | Qdrant 내부 상태 (`green` / `yellow` 등)           |

> **오류 처리**: `vectors_count` 등 qdrant-client 버전 간 속성 불일치는 `getattr` 로 안전하게 처리합니다.

---

### 2. Ollama LLM

설치된 모델 목록과 현재 VRAM 로드 상태를 함께 표시합니다.

| 필드          | 설명                                      |
| ------------- | ----------------------------------------- |
| 모델 이름     | Ollama 레지스트리 이름                    |
| 파라미터 크기 | 7B / 14B 등                               |
| 양자화        | Q4_K_M 등 양자화 수준                     |
| 패밀리        | llama / qwen 등 기반 아키텍처             |
| 모델 크기     | 디스크 파일 크기                          |
| VRAM 로드 중  | 현재 메모리에 로드 여부 (초록 인디케이터) |
| VRAM 사용량   | 로드 중일 때만 표시                       |
| 만료 시각     | idle 후 자동 언로드 시각                  |

> **원리**: `/api/tags` (설치 목록) + `/api/ps` (실행 목록) 를 합쳐 모델별로 로드 상태를 표시합니다.

---

### 3. GPU 모델

GPU 메모리를 무엇이 쥐고 있는지 보여 줍니다(Ollama 모델은 Ollama 칸).

| 칸              | 내용                                                                                   |
| --------------- | -------------------------------------------------------------------------------------- |
| 사진 편집 엔진  | 지시 편집·사진 합성·사진 → 영상이 쓰는 ComfyUI — 켜짐/꺼짐, 편집 중/대기, 마지막으로 돌린 모델(GPU 에 올라가 있는 모델), VRAM |
| API 서버        | 서버 프로세스의 VRAM 합계와, 올려 둘 수 있는 모델(텍스트 임베딩·이미지 임베딩·얼굴 인식·번역 폴백·오려 내기·얼굴 복원)별 로드 여부 |
| 프로세스별 VRAM | VRAM 을 많이 쓰는 순으로 10개까지(32MB 이상) — API 서버와 편집 엔진은 이름 옆에 표시   |

> **원리**: 로드 여부는 서버가 스스로 아는 상태(`apps/api/routers/_gpu.py` 의 `loaded_models`, `packages/photo/edit.py` 의 `engine_info`)이고, 프로세스별 VRAM 은 Windows 성능 카운터 `GPU Process Memory`(작업 관리자의 "전용 GPU 메모리"와 같은 값)에서 읽습니다. 모델 하나하나의 사용량은 알 수 없어 프로세스 합계만 표시합니다.

**VRAM 비우기** 버튼(모니터링 제목 오른쪽)은 GPU 에 올라간 것을 한 번에 내립니다: Ollama 모델 전부, API 서버가 올려 둔 모델 전부, 쉬고 있는 사진 편집 엔진. 영상 잡·사진 편집·GPU 인덱서 작업이 도는 중이면 아무것도 내리지 않고 버튼 옆에 사유를 보여 줍니다. 내린 모델은 다음에 그 기능을 쓸 때 다시 올라가므로 첫 요청만 늦습니다. Windows 와 다른 프로그램이 쓰는 VRAM, API 서버의 CUDA 기본 사용분은 남습니다.

---

### 4. SQLite DB

테이블별 1줄 설명과 레코드 수를 표시합니다.

| 필드        | 설명                   |
| ----------- | ---------------------- |
| 테이블 이름 | SQLite 내 테이블명     |
| 설명        | 테이블 용도 한 줄 요약 |
| 레코드 수   | `COUNT(*)` 결과        |

헤더에 전체 테이블 수와 최근 24시간 쿼리 로그 건수도 표시합니다.

---

### 5. 인덱서

#### 집계 수치

영상 / 포스터 / 배우 / 얼굴 클러스터 / 라벨 완료 수를 뱃지로 표시합니다.

#### 파이프라인 진행률 + 시작 버튼 (통합)

각 단계가 하나의 카드로 묶여 있습니다:

- 단계 이름 + 1줄 설명
- 완료/전체 카운트 + 진행률 바 + 대기 수
- 해당 단계를 실행하는 **시작 버튼** (옆에 위치)
- 완료/실패 시 로그 확인 토글(▼/▲)

| 단계          | CLI 커맨드      | 대상           |
| ------------- | --------------- | -------------- |
| 번역          | `translate`     | 영상 수 기준   |
| 텍스트 임베딩 | `embed`         | 영상 수 기준   |
| 이미지 임베딩 | `embed-clip`    | 포스터 수 기준 |
| 포스터 OCR    | `ocr-posters`   | 포스터 수 기준 |
| 얼굴 추출     | `extract-faces` | 포스터 수 기준 |

#### 기타 작업

파이프라인 외 단독 작업 목록 (버튼 + 1줄 설명):

| 작업            | CLI             | 설명                                         |
| --------------- | --------------- | -------------------------------------------- |
| 정보 적재       | `load`          | 정보 DB(flay-info.db) → SQLite 증분 ETL      |
| 포스터 스캔     | `scan`          | 포스터 디렉토리 탐색 + instance/archive 분류 |
| 기록 적재       | `history`       | 정보 DB 의 재생·수정 기록 → SQLite           |
| FTS 재구축      | `fts`           | videos_fts5 전문 검색 인덱스 재생성          |
| 얼굴 클러스터링 | `cluster-faces` | mutual-kNN + Union-Find 로 얼굴 벡터 배우 단위 그룹화       |
| 페이로드 동기화 | `sync-payload`  | Qdrant payload를 SQLite 최신 데이터로 갱신   |

---

## API 엔드포인트 (FastAPI)

모든 엔드포인트는 localhost-only (127.0.0.1 / localhost / ai.kamoru.jk):

| 메서드 | 경로                           | 설명                                                |
| ------ | ------------------------------ | --------------------------------------------------- |
| `GET`  | `/api/admin/events`            | **SSE 스트림** — `monitor`(1초)·`services`(5초/작업중 2초) 이벤트 push. 화면 갱신의 기본 경로 |
| `GET`  | `/api/admin/dashboard`         | 전체 시스템 현황 (Qdrant·SQLite·Ollama·GPU 모델·인덱서) — 화면에 들어올 때 1회 |
| `GET`  | `/api/admin/monitor`           | 시스템 지표만 (SSE 의 monitor 와 동일 — curl 디버깅·폴백용) |
| `GET`  | `/api/admin/services`          | Qdrant·Ollama·GPU 모델·인덱서·작업 (SSE 의 services 와 동일 — 폴백용) |
| `POST` | `/api/admin/gpu/release`       | GPU 에 올라간 모델을 모두 내린다. GPU 잡이 도는 중이면 409(`detail` 에 사유) |
| `GET`  | `/api/admin/jobs`              | 실행 중·완료 작업 목록                              |
| `POST` | `/api/admin/jobs/{job}`        | 인덱서 CLI 작업 시작 (`packages.indexer.cli {job}`) |
| `POST` | `/api/admin/jobs/{job}/pause`  | 파이프라인 일시정지 (현재 단계 terminate)           |
| `POST` | `/api/admin/jobs/{job}/resume` | 일시정지된 파이프라인을 멈춘 단계부터 재개          |

작업 시작·재개가 409 로 거절되는 경우:

- 다른 파이프라인(`refresh`·`rebuild`)이 실행 중인데 파이프라인을 시작·재개할 때
- GPU 를 쓰는 작업(`indexer_jobs.GPU_JOBS` — 파이프라인·번역·캡션·임베딩·얼굴·OCR)인데 영상 잡·사진 지시 편집·다른 GPU 인덱서 작업이 돌고 있을 때(응답 `detail` 에 사유)

같은 작업이 이미 실행 중이면 409 가 아니라 `already_running` 을 돌려줍니다.

### SSE 이벤트 형식

프레임은 검색 SSE 와 동일한 `data: <JSON>\n\n` (타입은 JSON 안 `type` 필드), 유휴 시 15초 간격 코멘트 하트비트(`: ping`):

```json
{ "type": "monitor",  "ts": 1786100000.0, "system": { "cpu_percent": 12.3, "...": "..." } }
{ "type": "services", "ts": 1786100000.0, "qdrant": {}, "ollama": {}, "gpu": {}, "indexer": {}, "jobs": {} }
```

### 허용된 job 값

`load` `scan` `history` `fts` `all` `translate` `embed` `embed-clip` `extract-faces` `cluster-faces` `ocr-posters` `sync-payload`

### dashboard 응답 구조

```json
{
  "qdrant": {
    "available": true,
    "collections": [
      {
        "name": "videos",
        "points_count": 20818,
        "vectors_count": 20818,
        "dim": 1024,
        "status": "green"
      }
    ]
  },
  "sqlite": {
    "available": true,
    "tables": [{ "name": "videos", "count": 20818 }],
    "recent_queries_24h": 42
  },
  "ollama": {
    "available": true,
    "models": [
      {
        "name": "huihui_ai/qwen2.5-abliterate:7b",
        "size": 4700000000,
        "parameter_size": "7B",
        "quantization": "Q4_K_M",
        "family": "qwen2",
        "loaded": true,
        "size_vram": 5100000000,
        "expires_at": "2026-05-17T15:30:00Z"
      }
    ],
    "running_count": 1
  },
  "gpu": {
    "engine": { "on": true, "running": false, "model": "qwen", "vram": 11500000000 },
    "api": {
      "vram": 800000000,
      "models": [{ "name": "faces", "loaded": true }]
    },
    "processes": [{ "pid": 1234, "name": "python.exe", "vram": 11500000000, "role": "engine" }]
  },
  "indexer": {
    "available": true,
    "totals": {
      "videos": 20818,
      "posters": 20334,
      "actresses": 3434,
      "face_clusters": 2834,
      "labeled_clusters": 1839
    },
    "completed": {
      "translate": 2206,
      "embed_text": 2048,
      "embed_clip": 20334,
      "ocr_posters": 0,
      "extract_faces": 20305
    },
    "pending": {
      "translate": 18612,
      "embed_text": 18770,
      "embed_clip": 0,
      "ocr_posters": 20334,
      "extract_faces": 29
    }
  },
  "jobs": {
    "embed": {
      "status": "done",
      "returncode": 0,
      "started_at": 1747450000,
      "finished_at": 1747453600
    }
  }
}
```

---

## 구현 파일

| 파일                                                                  | 역할                                   |
| --------------------------------------------------------------------- | -------------------------------------- |
| [apps/api/routers/admin.py](../../flay-ai/apps/api/routers/admin.py)             | FastAPI 라우터 — 라우트·데이터 수집(통계) |
| [apps/api/indexer_jobs.py](../../flay-ai/apps/api/indexer_jobs.py)               | 인덱서 잡 정의(허용·파이프라인·GPU)·실행 상태·시작/일시정지/재개 |
| [apps/api/routers/admin_events.py](../../flay-ai/apps/api/routers/admin_events.py) | SSE 스트림 — 샘플러(1초/5초) + 팬아웃 + kick |
| [apps/api/sse.py](../../flay-ai/apps/api/sse.py)                                 | 공용 SSE 유틸 — Broadcaster·poll_stream·프레임 인코딩 |
| [apps/web/src/app/ai/admin/page.tsx](../../flay-ai/apps/web/src/app/ai/admin/page.tsx) | Next.js 관리자 페이지                  |
| [apps/web/src/app/ai/admin/](../../flay-ai/apps/web/src/app/ai/admin/)                 | 섹션 컴포넌트(`QdrantSection`·`OllamaSection`·`GpuSection`·`SqliteSection`·`IndexerSection`·`SystemSection`.tsx), 작업 버튼·진행 막대(`JobControls.tsx`), 파이프라인 단계 정의(`pipeline.ts`), 타입·표시 함수(`types.ts`·`format.ts`) |
| [apps/web/src/app/_components/useEventStream.ts](../../flay-ai/apps/web/src/app/_components/useEventStream.ts) | SSE 구독 공용 훅 (가시성 게이팅·자동 재연결) |

---

## 재시작

변경 사항 반영:

```powershell
bin\ai\api.ps1 restart
```
