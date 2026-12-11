# flay-web/backend — 지침

Express 4 기반 REST API 서버. TypeScript(ESM)로 작성하며 `tsx`(개발) / `tsup`(빌드) 사용. `../frontend/{public,dist}` 를 정적 서빙하고 루트 `.cert/` 인증서로 `https://flay.kamoru.jk`(:443, HTTP/2) 에 기동한다.

## 기술 스택

- **런타임**: Node.js 22, TypeScript (ESM)
- **프레임워크**: Express 4
- **DB**: better-sqlite3 (금융 노트, Web Push 구독, 크롤링 기록·수집)
- **기타**: morgan, multer, web-push, cheerio, chokidar

## 디렉토리 구조

```
src/
├── config.ts         # 설정 (config/default.json 로드)
├── index.ts          # Express 앱 진입점 (정적 경로·인증서 경로는 __dirname 상대)
├── domain/           # 공유 타입 정의 (프론트엔드 @domain/* 과 공유)
├── middleware/       # 에러 핸들러, 로거
├── routes/           # 라우트 핸들러 (*.routes.ts)
├── services/         # 비즈니스 로직 서비스
└── sources/          # 데이터 소스 (파일 시스템, SQLite)
```

## 주요 API 도메인

| 경로 | 설명 |
| --- | --- |
| `/api/v1/flay` | Flay 영상 관리 |
| `/api/v1/actress`, `/api/v1/studio`, `/api/v1/tag` | 메타 정보 |
| `/api/v1/financial-note` | 금융 노트 |
| `/api/v1/stock-price` | 주식 현재가 |
| `/api/v1/stream` | 비디오 스트리밍 |
| `/api/v1/push` | Web Push |
| `/api/v1/sse` | Server-Sent Events |
| `/api/v1/crawling` | 외부 페이지 수집 — `curl` 로 받되 Cloudflare 챌린지 페이지면 실제 크롬(전용 프로필, `services/browser-fetch.service.ts`)으로 다시 받는다(`services/crawling.service.ts` 의 `fetchPageHtml`). `curl` 은 결과를 SSE(`CURL`)로 전달. `records/*` 는 본 기록(품번+본 시각) 조회·저장·가져오기, `collect` 는 목록 수집 잡(동시 1개, `collect/status` 로 상태 조회. 사이트의 커버 주소는 끝의 값이 일정 시간 뒤 만료되는 리다이렉트라, 수집할 때 리다이렉트 대상인 이미지 서버 주소로 바꿔 저장한다. 본문에 `refresh: true` 를 주면 이미 아는 항목을 만나도 멈추지 않고 `maxPages` 까지 다시 읽어 수집한 포스트의 내용을 새로 받는다), `posts` 는 수집한 포스트 목록 |

## 데이터 파일 경로 (항상 `flay-web/backend/` 기준)

| 파일 | 설명 |
| --- | --- |
| `config/default.json` | 경로·포트·SSL·백업·크롤링 대상 사이트(`crawling.domain`, `crawling.listPath`) 설정 |
| `data/financial-note.db` | 금융 노트 SQLite DB |
| `data/push-subscriptions.db` | Web Push 구독 SQLite DB |
| `data/crawling.db` | 크롤링 SQLite DB — `crawl_seen`(본 기록), `crawl_post`(수집 포스트), `crawl_meta`(미완료 수집 표시). WAL 모드. flay-ai API 도 같은 파일을 직접 읽고 쓴다 |
| `data/chrome-profile/` | 크롤링용 전용 크롬 프로필(gitignore) — Cloudflare 통과 쿠키 보관. 첫 요청(또는 쿠키 만료 후)에는 크롬 창이 뜨며 확인이 필요할 수 있다 |
| `logs/access.log` | HTTP 접근 로그 |

## 코딩 관행

- `domain/` 타입은 프론트엔드(`@domain/*`)와 공유되므로 변경 시 영향 범위 확인.
- 라우트는 `*.routes.ts`, 비즈니스 로직은 `services/`, 데이터 접근은 `sources/` 로 분리.
- HTTP 에러는 `middleware/error-handler.ts` 의 `HttpError` 사용.

## 스크립트

```bash
yarn dev           # tsx watch 개발 서버
yarn build         # tsup 프로덕션 빌드 (dist/)
yarn start         # node dist/index.js 실행
yarn build:schema  # Swagger 스키마 자동 생성
yarn crawl:collect [--max-pages N]  # 서버 없이 목록 수집 잡 실행(N 1~50, 기본 10). 크롬 프로필을 쓰므로 서버가 꺼져 있을 때만
```

빌드 결과는 단일 `dist/index.js` 로 번들된다 — 번들 뒤에는 모든 모듈의 `__dirname` 이 `dist/` 라서 하위 폴더(`services/`·`middleware/` 등) 모듈의 `__dirname` 상대 경로는 운영에서 틀어진다. 루트 기준 경로는 `config.ts` 의 `BACKEND_ROOT`(= `flay-web/backend`)에서 잡는다(`src/config.ts`·`src/index.ts` 처럼 루트 바로 아래 파일만 `__dirname` 상대가 양쪽에서 같다).
