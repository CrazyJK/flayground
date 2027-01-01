# flay-ai/apps/web — 지침

Next.js 16 (App Router) + React 19 + Tailwind 4 + TypeScript. Prettier(2 space, printWidth 100), ESLint(`eslint-config-next`, `eslint.config.mjs`). 패키지 매니저 **yarn**. Next.js 16 은 이전 버전과 API·규칙이 다르므로, 기억에 의존하지 말고 `node_modules/next/dist/docs/` 의 해당 문서를 먼저 읽는다.

## 페이지 구성 (App Router)

| 경로 | 파일 | 내용 |
| --- | --- | --- |
| `/ai` | `src/app/ai/page.tsx` | 검색 (SSE 스트리밍) |
| `/ai/image` | `src/app/ai/image/page.tsx` | CLIP 텍스트/이미지 → 포스터 검색 |
| `/ai/face` | `src/app/ai/face/page.tsx` | 얼굴 사진 → 배우 매칭 → 출연작 |
| `/ai/labels` | `src/app/ai/labels/page.tsx` | 얼굴 클러스터 수동 라벨링 |
| `/ai/studio/photo` | `src/app/ai/studio/photo/page.tsx` | 사진 편집 — 누른 사람·물건을 뽑아 투명 PNG 로 저장, 화질 개선 (헤더의 "사진 편집") |
| `/ai/studio/edit` | `src/app/ai/studio/edit/page.tsx` | 지시 편집 — 사진과 지시문으로 새 사진 만들기 (헤더의 "지시 편집") |
| `/ai/studio/merge` | `src/app/ai/studio/merge/page.tsx` | 사진 합성 — 배경 사진과 대상 사진을 한 장으로 (헤더의 "사진 합성") |
| `/ai/studio/motion` | `src/app/ai/studio/motion/page.tsx` | 사진 → 영상 — 사진 한 장으로 카메라만 조금 움직이거나 지시문대로 움직이는 짧은 영상 만들기 (헤더의 "사진 → 영상") |
| `/ai/studio/gallery` | `src/app/ai/studio/gallery/page.tsx` | 편집 결과 갤러리 창(팝업 전용 — 내용은 `studio/edit/Gallery.tsx`) |
| `/ai/studio/portrait` | `src/app/ai/studio/portrait/page.tsx` | 인물 사진 뽑기 — 서버 소스 폴더의 사진·영상에서 (헤더의 "인물 뽑기") |
| `/ai/studio/portrait/refine` | `src/app/ai/studio/portrait/refine/page.tsx` | 얼굴 개선 — 고른 사진의 얼굴을 같은 인물의 참조 사진을 근거로 외부 편집 모델(OpenRouter)이 다시 그린다. 사진이 인터넷으로 나가는 유일한 화면 (헤더의 "얼굴 개선") |
| `/ai/studio/ico` | `src/app/ai/studio/ico/page.tsx` | 이미지 → 멀티해상도 ICO 생성 (헤더의 "ICO 만들기") |
| `/ai/diary` | `src/app/ai/diary/page.tsx` | 일기형 대화 + 첨부 미디어(뷰 전환) |
| `/ai/talk` | `src/app/ai/talk/page.tsx` | 일상 대화 챗봇 (SSE 스트리밍, 대화 목록·설정 패널) |
| `/ai/studio/video` | `src/app/ai/studio/video/page.tsx` | 영상 편집 — 구간 추출 · 안정화 · 화질 개선 · 연출을 한 파이프라인으로 (헤더의 "영상 편집") |
| `/ai/subtitle` | `src/app/ai/subtitle/page.tsx` | 자막 생성 잡 |
| `/crawl` | `src/app/(flay)/(menu)/crawl/page.tsx` | "새 포스트 가져오기" 버튼으로 Flay 서버의 수집 잡 시작(끝날 때까지 상태 조회) + 안 본 포스트를 오래된 것부터 한 건씩 보기(띄운 포스트는 본 것으로 기록. 수집이 끝나 안 본 포스트가 있으면 보던 자리와 상관없이 가장 오래된 안 본 포스트로 다시 가서, 거기서 최근 쪽으로만 가면 모두 본다. 이동 버튼 옆에 보는 포스트의 번호 / 수집된 전체 건수가 나온다 — 가장 최근 포스트가 1번. ← · 휠 위 = 최근 쪽, → · 휠 아래 = 과거 쪽의 본 포스트. 상태 표시: 컬렉션에 있으면 주황 테두리 + 영상 정보 줄, 이전부터 본 것은 안쪽 초록 띠, 본 뒤에 다시 게시된 것은 안쪽 빨강 띠. 일본어 제목은 `POST /api/translate` 로 번역해 아래 줄에 표시하고, 다음 포스트의 커버·번역을 미리 준비한다. 포스트의 "영상 등록" 버튼은 품번·제목·제목 번역·배우(일본어 이름, 공백 구분)·출시일(yyyyMMdd)을 `/crawl/register` 창에 넘긴다) |
| `/crawl/register` | `src/app/crawl/register/page.tsx` | 영상 등록 창(팝업 전용 — 헤더·네비게이션 링크 없음). 품번으로 보유·보관 영상과 제작사 조회, 일본어 이름으로 배우 조회·저장, 제목·설명 번역(`POST /api/translate` — 입력란에서 Enter 로 검색할 때만. 포스트에서 넘어온 값은 함께 온 번역을 그대로 쓴다), 파일 이름 조합·복사, 품번 정보·DeepL·배우 검색·토렌트 검색 창 열기. 조회·저장은 Flay 서버(`/api/v1`)가 한다. 넘겨받는 값은 주소의 `#` 뒤(`opus`·`title`·`titleKo`·`actress`·`release`)에 실려 오고, 창이 떠 있는 동안 다시 받으면 페이지를 새로 불러오지 않고 입력란만 새로 채워 검색한다. 이때는 창에 사용자 입력이 없어, 브라우저에서 이 사이트의 팝업을 허용해 두어야 품번 정보·DeepL 창이 열린다 |
| `/ai/agent` | `src/app/ai/agent/page.tsx` | 로컬 에이전트(Hermes)에 일 시키기 — 상태 옆 버튼으로 Hermes 켜기·끄기, 지시 입력, 도구 호출·답변을 SSE 로 표시, 이어 보내는 지시는 같은 대화("새 대화" 로 끊음), 승인이 필요한 명령은 한 번 허용/거부, 실행 중 중지 |
| `/ai/admin` | `src/app/ai/admin/page.tsx` | 시스템 모니터링(SSE push) + 인덱서 작업 트리거 |

**사진 화면**(`studio/` 의 photo·edit·merge·motion·gallery·portrait)을 고칠 때는 먼저 [docs/flay-ai/studio-screens.md](../../../docs/flay-ai/studio-screens.md) 의 해당 절을 읽는다 — 화면끼리 주고받는 값과 브라우저에 저장하는 값이 적혀 있다. 동작을 바꾸면 그 문서를 고치고, 이 표에는 한 줄 요약만 둔다.

주소는 둘로 나뉜다 — `/` 는 Flay(작품을 보고 재생하고 정리·수집하는 화면, 왼쪽 메뉴, 아래 "Flay 화면"), `/ai` 는 GPU 서버(`apps/api`)를 쓰는 화면(위쪽 메뉴 `AppHeader`). 새 화면을 추가하면 `/ai` 쪽은 `AppHeader`, Flay 쪽은 `(flay)/_components/menu.ts` 에 링크도 추가한다. Flay 화면 이름으로 `admin`·`agent`·`diary`·`face`·`image`·`labels`·`studio`·`subtitle`·`talk` 은 쓰지 않는다 — `/ai` 가 붙지 않은 주소로 저장된 북마크를 `next.config.ts` 와 `apps/flay/web.py` 가 `/ai/<이름>` 으로 넘긴다.

## Flay 화면 (`src/app/(flay)/`)

작품을 보고 재생하고 정리하는 화면. 데이터는 일상용 서버(`apps/flay`, 주소는 `api.ts` 의 `FLAY_API`)에서 받는다. 세로 24인치(폭 1440)가 기준 화면이다.

- **폴더**: 왼쪽 메뉴가 있는 화면은 `(menu)/<이름>/`(주소 `/<이름>`), 작은 창은 `popup/<이름>/`. 첫 화면(`/`)은 왼쪽 메뉴만 있는 빈 화면이고, 대시보드는 `/dashboard` 다. 영상 등록 창(`src/app/crawl/register/`)은 이 폴더의 공통 스타일을 쓰지 않는 별도 화면이다. `page.tsx` 는 제목(`metadata`)만 내는 서버 컴포넌트이고 내용은 같은 폴더의 클라이언트 컴포넌트에 둔다. 한 화면에서만 쓰는 부품은 그 폴더에 둔다.
- **브라우저에서만 그린다**: `layout.tsx` 의 `ClientOnly` 덕분에 초기 상태에서 `localStorage`·창 크기·`useSearchParams` 를 바로 써도 된다. 실시간 알림 연결, 대화상자, 겹쳐 재생하는 영상도 이 레이아웃에 있다.
- **`_lib`**: `query`(조회) · `action`(변경 — `action.run(...)` 으로 감싸면 실패를 알림으로 보인다) · `events`(`useFlayEvent` — 여러 창 중 하나만 서버에 연결) · `popup`(창 열기·바깥 사이트 찾기) · `notify`(알림·대화상자) · `hooks` · `basket` · `playTime` · `videoController` · `layer`. 화면에서 `fetch` 를 직접 부르지 않는다.
- **`_components`**: `parts`(작품 정보 조각 — `FlayPage`·`FlayCard` 가 조합) · `FlayArticle` · `FlayMarker` · `Condition` · `Pagination` · `VideoPlayer` · `GridControl` · `Tabs` · `EChart`. 바깥에서는 `[data-part="…"]` 와 `className` 으로 크기를 조절한다.
- **값을 바꾼 뒤 화면을 직접 고치지 않는다** — 서버가 보내는 알림을 받아 다시 불러온다.
- **저장 이름**(localStorage·IndexedDB)과 값 형식은 사용자의 기존 자료와 이어지므로 바꾸지 않는다.
- 간단한 모양은 Tailwind, 복잡한 배치는 CSS Modules. `flay.css` 의 `--flay-*` 는 Flay 화면에서만 쓰는 토큰이다.
- 휠로 작품을 넘기는 화면에서 따로 스크롤할 곳에는 `data-nowheel` 을 붙인다.
- `flay.writable: false` 인 동안에는 값을 바꾸는 요청이 503 으로 실패하는 것이 정상이다.

## 디자인 — Apple 에디토리얼 스타일 **기본 적용**

화면을 새로 만들거나 고칠 때 별도 지시가 없어도 이 스타일을 기본으로 한다. 근거 디자인 시스템은 `.claude/skills/flayai-design/`(`SKILL.md`/`tokens/`/`components/*.prompt.md`), 적용 핸드오프는 `.claude/skills/flayai-design/HANDOFF-claude-code.md`.

- **색·폰트는 토큰으로**: `bg-background`·`text-foreground`·`bg-card`·`text-muted-foreground`·`border-border`·`bg-primary` 등 시맨틱 토큰만. 원시 색(`bg-neutral-*`, `text-blue-*`) 하드코딩 금지 — 단일 액센트는 **`primary` 토큰**. 팔레트 값은 `globals.css`(라이트 `:root`/다크 `.dark`) 한 곳에서만.
- **Primary 버튼 = Action-Blue 풀 pill**: `rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] active:scale-95 transition-transform`. **보조/유틸 버튼 = 8px**: `rounded-lg ... border border-border active:scale-95`.
- **입력**: 단일줄 = `rounded-full`, 멀티라인 composer·카드 = `rounded-[18px]`.
- **카드 = `rounded-[18px]`, 그림자 없음.** 깊이는 표면색 변화로. **그림자는 제품/포스터 이미지에만 1개**: `shadow-[3px_5px_30px_rgba(0,0,0,0.22)]`.
- **타입**: 헤드라인 `font-semibold`(600) + `tracking-tight`, 본문 `font-normal`. **weight 500(`font-medium`) 금지** — 300/400/600/700만.
- **그라데이션 배경·텍스처 금지.** (VideoCard 포스터 위 가독용 스크림 그라데이션만 예외.)
- **라이트/다크 둘 다 유지**(헤더 토글). 다른 창에서 바꾼 테마와 OS 의 다크/라이트 변경은 모든 화면이 새로고침 없이 따른다(루트 레이아웃의 `ThemeSync` — `_components/ThemeToggle.tsx`). 한국어 UI 유지.
- **예외**: `/ai/admin` 은 정보 밀도가 높아 여백·radius 를 절제해 적용. `/ai/diary`·`/ai/talk` 는 별도 무드(`.diary-mood` 손글씨체·슬레이트 색조, 강조색 `--diary-accent`) 유지 — Apple 토큰으로 덮지 말 것.

## ESLint 규칙

- 내부 페이지 링크에 `<a href="/...">` 금지 → `import Link from "next/link"` 후 `<Link>` (`@next/next/no-html-link-for-pages`).
- `useEffect` 내 동기 `setState` 는 데이터 로딩 reset 같은 정상 패턴일 때만 `// eslint-disable-next-line react-hooks/set-state-in-effect` 로 억제.
- `useEffect` 제어 흐름에서 로컬 변수 할당 후 미사용 금지.

## API 연동

- 백엔드 주소는 `src/app/_components/api.ts` 의 `API_BASE` 를 import 해 쓴다(Flay 서버는 `FLAY_API`). 주소 상수를 파일마다 다시 정의하거나 절대 URL 을 새로 하드코딩하지 말 것.
- JSON 호출은 같은 파일의 `api<T>()`, 실패 응답을 오류로 바꾸는 것은 `failure`, SSE 읽기는 `readSse` 를 쓴다.
- 검색은 `POST /api/search` SSE: `data:` 줄마다 JSON 1건, 이벤트 타입 `tool_call`/`tool_result`/`token`/`done`/`error`. 이 계약은 `packages/rag/router.py` 와 공유 — 한쪽만 바꾸지 말 것.
- 검색 결과 카드는 `hit` 구조(opus, title(ko 우선), studio, release_date, kind, actresses[], poster_path, playable, score?). 포스터 이미지는 `GET /static/posters/{opus}`.
- 관리자·잡 화면 갱신은 SSE push(`useEventStream.ts`) — `/dashboard` 는 화면에 들어올 때 한 번만 부른다.

## 실행 / HTTPS

- 개발: `yarn dev` → `next dev -H ai.kamoru.jk --experimental-https` (:3000, 인증서 `../../../.cert/`). 화면은 `https://flay.kamoru.jk` 에서 본다 — 개발 모드(`--reload`)의 Flay 서버가 요청과 핫리로드 연결을 3000 으로 넘긴다(`apps/flay/web_dev.py`). 이 주소는 `next.config.ts` 의 `allowedDevOrigins` 에 있어야 한다.
- 운영: `yarn build` 가 정적 파일(`out/`)을 만들고 Flay 서버(`apps/flay/web.py`)가 Flay API 와 같은 주소로 내준다(`bin\ai\flay.ps1` / `bin\flay.ps1` 이 호출). 이때 `FLAY_API` 는 빈 문자열이다(`next.config.ts`). 서버에서 실행되는 기능(route handler, 동적 렌더링)은 쓸 수 없다. `build` 는 먼저 `.next/dev`(개발 서버 캐시)를 지운다 — `tsconfig` 가 `.next/dev/types/**` 까지 타입 검사에 포함하므로, 개발 서버가 남긴 손상된 `routes.d.ts` 가 운영 빌드를 막지 않게 한다.
- 앱으로 설치(PWA): `public/manifest.webmanifest` 하나로 모든 화면이 Flay 앱이 된다. 아이콘은 `favicon.ico` 를 같이 쓰며, `type` 을 `image/png` 로 적어 둔다 — Chrome 은 `image/x-icon` 이면 설치를 제안하지 않는다. `id` 를 바꾸면 이미 설치한 앱과 다른 앱이 된다.
- `predev`/`prebuild` 가 `scripts/ensure-favicon.js` 로 개인 `favicon.ico`(gitignore) 없으면 기본값 복사.
