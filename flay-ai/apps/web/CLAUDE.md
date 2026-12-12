# flay-ai/apps/web — 지침

Next.js 16 (App Router) + React 19 + Tailwind 4 + TypeScript. Prettier(2 space, printWidth 100), ESLint(`eslint-config-next`, `eslint.config.mjs`). 패키지 매니저 **yarn**.

## 페이지 구성 (App Router)

| 경로 | 파일 | 내용 |
| --- | --- | --- |
| `/` | `src/app/page.tsx` | 검색 (SSE 스트리밍) |
| `/image` | `src/app/image/page.tsx` | CLIP 텍스트/이미지 → 포스터 검색 |
| `/face` | `src/app/face/page.tsx` | 얼굴 사진 → 배우 매칭 → 출연작 |
| `/labels` | `src/app/labels/page.tsx` | 얼굴 클러스터 수동 라벨링 |
| `/ico` | `src/app/ico/page.tsx` | 이미지 → 멀티해상도 ICO 생성 |
| `/diary` | `src/app/diary/page.tsx` | 일기형 대화 + 첨부 미디어(뷰 전환) |
| `/talk` | `src/app/talk/page.tsx` | 일상 대화 챗봇 (SSE 스트리밍, 대화 목록·설정 패널) |
| `/stabilize`, `/enhance`, `/subtitle` | 각 `page.tsx` | 영상 안정화 · 화질 개선 · 자막 생성 잡 |
| `/crawl` | `src/app/crawl/page.tsx` | "새 포스트 가져오기" 버튼으로 flay-web 수집 잡 시작(브라우저에서 flay-web API 직접 호출, 끝날 때까지 상태 조회) + 안 본 포스트를 오래된 것부터 한 건씩 보기(띄운 포스트는 본 것으로 기록. ← · 휠 위 = 최근 쪽, → · 휠 아래 = 과거 쪽의 본 포스트. 상태 표시는 flay-web 크롤링 화면과 같다: 컬렉션에 있으면 주황 테두리 + 영상 정보 줄, 이전부터 본 것은 안쪽 초록 띠, 본 뒤에 다시 게시된 것은 안쪽 빨강 띠. 일본어 제목은 `POST /api/translate` 로 번역해 아래 줄에 표시하고, 다음 포스트의 커버·번역을 미리 준비한다. 포스트의 "영상 등록" 버튼은 품번·제목·제목 번역·배우(일본어 이름, 공백 구분)·출시일(yyyyMMdd)을 `/crawl/register` 창에 넘긴다) |
| `/crawl/register` | `src/app/crawl/register/page.tsx` | 영상 등록 창(팝업 전용 — 헤더·네비게이션 링크 없음). flay-web 의 영상 등록 폼(`flay-register`)과 같은 기능: 품번으로 보유·보관 영상과 제작사 조회, 일본어 이름으로 배우 조회·저장, 제목·설명 번역(`POST /api/translate` — 입력란에서 Enter 로 검색할 때만. 포스트에서 넘어온 값은 함께 온 번역을 그대로 쓴다), 파일 이름 조합·복사, 품번 정보·DeepL·배우 검색·토렌트 검색 창 열기. 조회·저장은 브라우저에서 flay-web API(`/api/v1`)를 직접 호출한다. 넘겨받는 값은 주소의 `#` 뒤(`opus`·`title`·`titleKo`·`actress`·`release`)에 실려 오고, 창이 떠 있는 동안 다시 받으면 페이지를 새로 불러오지 않고 입력란만 새로 채워 검색한다. 이때는 창에 사용자 입력이 없어, 브라우저에서 이 사이트의 팝업을 허용해 두어야 품번 정보·DeepL 창이 열린다 |
| `/agent` | `src/app/agent/page.tsx` | 로컬 에이전트(Hermes)에 일 시키기 — 상태 옆 버튼으로 Hermes 켜기·끄기, 지시 입력, 도구 호출·답변을 SSE 로 표시, 이어 보내는 지시는 같은 대화("새 대화" 로 끊음), 승인이 필요한 명령은 한 번 허용/거부, 실행 중 중지 |
| `/admin` | `src/app/admin/page.tsx` | 시스템 모니터링(SSE push) + 인덱서 작업 트리거 |

새 페이지 추가 시 우측 상단 네비게이션 링크(`AppHeader`)도 함께 추가.

## 디자인 — Apple 에디토리얼 스타일 **기본 적용**

화면을 새로 만들거나 고칠 때 별도 지시가 없어도 이 스타일을 기본으로 한다. 근거 디자인 시스템은 `.claude/skills/flayai-design/`(`SKILL.md`/`tokens/`/`components/*.prompt.md`), 적용 핸드오프는 `.claude/skills/flayai-design/HANDOFF-claude-code.md`.

- **색·폰트는 토큰으로**: `bg-background`·`text-foreground`·`bg-card`·`text-muted-foreground`·`border-border`·`bg-primary` 등 시맨틱 토큰만. 원시 색(`bg-neutral-*`, `text-blue-*`) 하드코딩 금지 — 단일 액센트는 **`primary` 토큰**. 팔레트 값은 `globals.css`(라이트 `:root`/다크 `.dark`) 한 곳에서만.
- **Primary 버튼 = Action-Blue 풀 pill**: `rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] active:scale-95 transition-transform`. **보조/유틸 버튼 = 8px**: `rounded-lg ... border border-border active:scale-95`.
- **입력**: 단일줄 = `rounded-full`, 멀티라인 composer·카드 = `rounded-[18px]`.
- **카드 = `rounded-[18px]`, 그림자 없음.** 깊이는 표면색 변화로. **그림자는 제품/포스터 이미지에만 1개**: `shadow-[3px_5px_30px_rgba(0,0,0,0.22)]`.
- **타입**: 헤드라인 `font-semibold`(600) + `tracking-tight`, 본문 `font-normal`. **weight 500(`font-medium`) 금지** — 300/400/600/700만.
- **그라데이션 배경·텍스처 금지.** (VideoCard 포스터 위 가독용 스크림 그라데이션만 예외.)
- **라이트/다크 둘 다 유지**(헤더 토글). 한국어 UI 유지.
- **예외**: `/admin` 은 정보 밀도가 높아 여백·radius 를 절제해 적용. `/diary`·`/talk` 는 별도 무드(`.diary-mood` 손글씨체·슬레이트 색조, 강조색 `--diary-accent`) 유지 — Apple 토큰으로 덮지 말 것.

## ESLint 규칙

- 내부 페이지 링크에 `<a href="/...">` 금지 → `import Link from "next/link"` 후 `<Link>` (`@next/next/no-html-link-for-pages`).
- `useEffect` 내 동기 `setState` 는 데이터 로딩 reset 같은 정상 패턴일 때만 `// eslint-disable-next-line react-hooks/set-state-in-effect` 로 억제.
- `useEffect` 제어 흐름에서 로컬 변수 할당 후 미사용 금지.

## API 연동

- 백엔드 베이스 URL 은 `process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000"` 패턴을 따른다(기존 페이지 참고). 절대 URL 을 새로 하드코딩하지 말 것.
- 검색은 `POST /api/search` SSE: `data:` 줄마다 JSON 1건, 이벤트 타입 `tool_call`/`tool_result`/`token`/`done`/`error`. 이 계약은 `packages/rag/router.py` 와 공유 — 한쪽만 바꾸지 말 것.
- 검색 결과 카드는 `hit` 구조(opus, title(ko 우선), studio, release_date, kind, actresses[], poster_path, playable, score?). 포스터 이미지는 `GET /static/posters/{opus}`.
- 관리자·잡 화면 갱신은 SSE push(`useEventStream.ts`) — `/dashboard` 는 초기·수동 전용.

## 실행 / HTTPS

- 개발: `yarn dev` → `next dev -H ai.kamoru.jk --experimental-https` (인증서 `../../../.cert/`).
- 운영: `yarn build` → `node server.js` (커스텀 HTTPS 서버, `bin\ai\web.ps1` / `bin\flay.ps1` 이 호출). `build` 는 먼저 `.next/dev`(개발 서버 캐시)를 지운다 — `tsconfig` 가 `.next/dev/types/**` 까지 타입 검사에 포함하므로, 개발 서버가 남긴 손상된 `routes.d.ts` 가 운영 빌드를 막지 않게 한다.
- `predev`/`prebuild` 가 `scripts/ensure-favicon.js` 로 개인 `favicon.ico`(gitignore) 없으면 기본값 복사.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
