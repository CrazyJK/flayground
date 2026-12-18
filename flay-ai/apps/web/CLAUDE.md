# flay-ai/apps/web — 지침

Next.js 16 (App Router) + React 19 + Tailwind 4 + TypeScript. Prettier(2 space, printWidth 100), ESLint(`eslint-config-next`, `eslint.config.mjs`). 패키지 매니저 **yarn**.

## 페이지 구성 (App Router)

| 경로 | 파일 | 내용 |
| --- | --- | --- |
| `/` | `src/app/page.tsx` | 검색 (SSE 스트리밍) |
| `/image` | `src/app/image/page.tsx` | CLIP 텍스트/이미지 → 포스터 검색 |
| `/face` | `src/app/face/page.tsx` | 얼굴 사진 → 배우 매칭 → 출연작 |
| `/labels` | `src/app/labels/page.tsx` | 얼굴 클러스터 수동 라벨링 |
| `/studio/photo` | `src/app/studio/photo/page.tsx` | 사진 편집 — 사진에서 누른 사람·물건을 뽑아 투명 PNG 로 저장, 여러 곳을 누르면 함께 뽑고 사진 위의 점을 누르면 그 선택만 뺀다. 사진을 올리면 결과는 사진 전체에서 시작해(원본 아래에 파일 이름·사진 크기·파일 크기 표시), 누르지 않고 화질 개선·자르기만 해서 저장할 수도 있다. 경계 여유 슬라이더로 잘라내는 경계를 넓히거나 깎는다. 포함·제외 브러시로 원본 위에 칠해 선택에 더하거나 빼고("칠 되돌리기"로 마지막 칠 취소, 브러시 도구에서는 오른쪽 버튼 끌기로 이동). 결과의 자르기 테두리(마우스가 결과 위에 있을 때만 보임) 손잡이를 끌면 저장할 때 그 범위만 남긴다(화면에서 자르고 서버에는 보내지 않는다). PNG 저장은 저장 창을 직접 띄워(파일 형식 "모든 파일") 고른 자리에 쓰고, 그 기능이 없는 브라우저에서는 내려받는다. 흰 모서리 채우기(끔·채우기)는 기울어진 사진이나 둥근 모서리에 남은 흰 부분을 맞닿은 사진을 이어 그려 채운다(서버가 화질 개선과 함께 만들고, 채운 모서리 수를 결과 정보에 표시). 화질 개선은 따로 켜고 끄는 세 가지 — 밝게(끔·조금·많이 — 어두운 곳 끌어올리기), 선명하게(끔·크기 그대로·2배·4배), 얼굴 복원(끔·매끈하게·또렷하게 — 복원 모델 선택) — 이고, 어느 하나라도 켜면 서버가 개선한 결과를 따로 만들어 결과에 보여 주고 저장하며, 원본 위에 겹쳐 보이는 것은 원래 화질 그대로다. 개선한 결과는 선택이 바뀌기 전까지 설정 조합별로 화면이 보관해, 이미 만든 조합을 다시 고르면 서버에 묻지 않고 바로 보여 준다(그림 크기 합 256MB 까지, 넘으면 오래된 것부터 버림). 서버가 일하는 동안 결과 위에 작업 중 표시(하는 일 · 지난 시간)가 뜬다. 원본·결과는 휠로 확대·축소하고 확대한 뒤 끌어서 옮기며, 확대한 원본에서도 그대로 누른다 (헤더의 "사진 편집") |
| `/studio/edit` | `src/app/studio/edit/page.tsx` | 지시 편집 — 사진과 지시문을 넣고 모델을 골라 편집(`POST /api/photo/edit` SSE). 모델은 설정에 적힌 순서대로 버튼(글자는 저장 폴더와 같은 모델 이름)으로 고른다 — 모델 설명은 따로 적지 않고 버튼에 마우스를 올리면 툴팁으로 나온다. 모델 목록은 `GET /api/photo/edit/models`(파일이 없는 모델은 고를 수 없다). 고른 모델에서 바꿀 수 있는 값(목록의 `params` — 단계 수 등)과 시드 입력 칸은 그 아래 "바꿀 수 있는 값" 칸에 있다 — 처음에는 접혀 있고(제목 옆에 기본값에서 바꾼 개수, 제목을 누르면 펴고 접는다), 빈칸이면 기본값을 쓴다(값은 모델마다 따로 둔다). 그 아래 "LoRA" 칸은 처음에는 접혀 있고(제목 옆에 적용 중인 LoRA 를 기능 이름으로 — "기본, 제거 적용" 꼴: 설정에 고정된 것은 "기본", 붙인 것은 목록의 한 단어 이름 `tag`, 없으면 파일 이름. 제목을 누르면 펴고 접는다. 붙은 LoRA 도 그 모델에 붙일 파일도 없으면 제목 옆에 "없음" 만 나오고 펴지지 않는다) 펴면 고른 모델에 붙은 LoRA 를 보여 주고(설정에 고정된 기본 LoRA 는 이름만 — 뗄 수 없다는 안내는 이름 옆의 ? 를 눌러야 보인다) 서버 LoRA 폴더의 파일(목록의 `lora_files`)을 골라 붙이거나(새 파일은 폴더 `lora_dir` 에 직접 넣는다 — 올리기 기능은 없다. 폴더와 넣는 법은 추가 목록 옆의 ? 를 눌러야 보인다. 서버 설정에 용도를 적어 둔 파일은 추가 목록에서 이름 옆에 용도 `note` 가 나오고 붙인 뒤에는 이름 옆의 ? 를 눌러야 용도가 보이며, `models` 에 든 모델을 골랐을 때만 추가 목록에 나오고, 붙일 때 세기는 그 파일의 `strength`) 세기를 고치거나 뗀다 — 바꿀 때마다 그 모델의 목록 전체를 `PUT /api/photo/edit/loras/{model}` 로 보내고 서버가 모델별로 기억해 다음 편집부터 적용한다. 지시문 칸(`PromptFields.tsx`)은 정해 둔 항목을 체크박스로 켜고 끈다 — "바꿀 것"(배경·상의·하의·신발)은 `Change … to` 다음에 올 내용만 적고(꺼진 항목에 적으면 켜진다, 켰어도 비면 뺀다. 글을 적는 칸은 길게 적어도 한 줄로 보인다), "지킬 것"은 체크박스만 있으며(조명 항목은 배경을 켜고 끌 때 함께 켜지고 꺼진다), "바꿀 것" 끝에는 한 문장씩 자유롭게 적는 "추가" 칸들이 있다 — 이 칸도 체크박스로 켜고 끄며(꺼도 적은 내용은 칸에 남고, 꺼진 칸에 적으면 켜진다), "추가 칸 더하기" 버튼으로 칸을 더하고 칸이 둘 이상이면 옆의 x 로 지운다. 항목의 문장과 지시문 ↔ 항목 변환은 `promptForm.ts` 에 있다 — 서버에는 완성된 지시문만 저장하고(끈 항목과 끈 추가 칸에 적은 내용은 남지 않는다), 읽을 때 항목에 맞는 줄은 그 항목으로, 나머지 줄은 한 줄에 추가 칸 하나씩으로 나눈다(지킬 것에서 항목에 맞지 않는 줄도 바꿀 것의 추가 칸으로 옮긴다). 켠 것을 모아 `prompt`(바꿀 것)·`keep`(지킬 것)으로 따로 보내며 서버가 그 순서로 합친다(지킬 것은 비워도 된다, 합쳐 2000자까지 — 문장 부호 없이 끝나는 줄에는 서버가 마침표를 붙여 넘긴다). 지시문 칸과 실행 버튼은 스크롤과 상관없이 아래쪽에 붙어 있고(넓은 화면은 왼쪽 칸에서 설정이 내용만큼 — 높이의 45% 까지, 넘으면 그 안에서 스크롤 — 차지하고 남는 높이를 모두 지시문 칸이 쓰며 실행 버튼은 맨 아래에 둔다. 그 밖의 화면은 내용만큼 커지되 화면 높이의 84% 까지), 가로로 넓은 화면은 왼쪽 칸(설정 위·지시문 아래) · 가운데 칸(원본·결과) · 오른쪽 끝의 좁은 칸(만든 결과 목록)으로 나뉜다. 원본 사진 아래에는 파일 이름 · 가로×세로 픽셀 · 화소 수(만 화소)가 나오고, 화소 수는 100만보다 작으면 강조색으로 보인다(선명하게 하는 LoRA 를 붙일 만한 사진 — 마우스를 올리면 안내). 도는 동안 결과 자리에 단계 · 지난 시간과 그리는 도중의 모습(서버가 단계마다 보내는 작은 미리보기)을 보여 주고 중지할 수 있다. 실행 버튼 옆의 장수(1~8)를 2 이상으로 두면 같은 설정으로 한 장씩 이어서 요청해(시드를 적었으면 장마다 1씩 올린다) 나오는 대로 결과 자리에 보여 주고, 실패하거나 중지하면 남은 장은 만들지 않는다. 도는 중이 아닐 때 결과 위에서 휠을 굴리면 보이는 결과와 같은 요청으로 만든 결과끼리 이전·다음으로 넘겨 본다(휠 위 = 더 최근, 그쪽에 결과가 없으면 화면이 스크롤된다). 편집 엔진은 편집이 끝나도 켜져 있어(다음 편집이 바로 시작) "모델" 제목 옆에 "엔진 끄기" 버튼(`GET`·`DELETE /api/photo/edit/engine`)을 둔다 — 엔진이 꺼져 있으면 누를 수 없고, 자세한 설명은 버튼에 마우스를 올리면 툴팁으로 나온다. 결과는 서버가 저장 폴더 아래 모델 이름 폴더에 자동 저장하고(화면에서 내려받지 않는다 — 저장 폴더는 만든 결과 목록 위에 표시), 결과 아래에 "이 결과에 이어서 편집"(결과를 그 파일 이름으로 원본 자리에)·"설명 보기"·"favorite 로 이동"(갤러리의 것과 같다 — 파일을 `favorite` 폴더로 옮기고 다시 누르면 되돌린다) 버튼을 둔다 — 설명(모델 · 크기 · 걸린 시간(단계별) · 쓴 값 · 지시문 · 저장한 파일 이름)은 처음에는 가려져 있고 이 버튼으로 펴고 가린다. 결과 그림 귀퉁이의 작은 x 는 그 결과를 화면에서 빼고 저장된 파일도 지운다(`DELETE /api/photo/edit/results/{name}`). 만든 결과는 20개까지 목록에 쌓인다(최근 것이 위 — 넓은 화면은 오른쪽 끝에 세로 한 줄, 좁은 화면은 결과 아래). 목록의 그림(세로로 긴 칸, 위쪽 기준으로 잘라 보임)을 누르면 화면 가득 크게 보고 아무 곳이나 누르거나 Esc 로 닫는다 — 가운데에 보이는 결과는 새로 만든 것 그대로 둔다. 만든 결과 목록 위의 "갤러리" 버튼은 화면을 가득 덮는 갤러리(`Gallery.tsx` — 편집 화면의 입력은 그대로 남는다)를 연다: 서버 저장 폴더의 결과 전부(`GET /api/photo/edit/results`, 최근 것부터, 그림은 `GET /api/photo/edit/results/{name}`)를 격자로 보여 주고, 누르면 그 결과를 크게 놓고 만든 정보(모델·쓴 값·시드·LoRA·지시문)를 보여 준다(원본 사진은 보이지 않는다) — 그림 위의 휠과 방향키로 이전(← ↑ · 휠 위 = 더 최근)·다음 결과로 넘긴다. "이 설정으로 다시 만들기"는 원본 사진(`GET /api/photo/edit/sources/{name}`)·모델·값·시드·지시문을 편집 화면에 채우고 그 모델의 LoRA 를 그때의 목록으로 바꾼 뒤 갤러리를 닫는다 — 올려 둔 사진이 있으면 바꿀지 먼저 묻는다. 자세히 보기의 "favorite 로 이동"은 결과 파일을 서버의 `favorite` 폴더로 옮기고(목록에 ★ 표시) 다시 누르면 모델 폴더로 되돌린다(`PUT /api/photo/edit/results/{name}/favorite`). 갤러리 위의 "★ favorite 만" 버튼을 켜면 favorite 폴더의 결과만 보이고 장수와 이전·다음도 그 안에서 센다. 만든 정보가 없는 결과는 보고 옮기고 지울 수만 있다. Esc 는 자세히 보기 → 목록 → 닫기. 마지막으로 편집에 쓴 모델과 지시문 칸(바꿀 것·지킬 것 따로, 끈 항목과 끈 추가 칸에 적은 내용까지 입력한 그대로)은 브라우저가 기억해 다음에 열 때 되살린다. 자주 쓰는 지시문은 "저장한 지시문" 창에서 제목을 붙여 서버에 저장하고(`GET`·`PUT /api/photo/edit/prompts` — 목록 전체를 보낸다, 같은 제목은 덮어쓴다) 불러오거나 그 위에 뜨는 창에서 제목·내용을 같은 지시문 칸으로 고치거나(바꾼 제목이 다른 지시문과 겹치면 저장하지 않는다) 지금 지시문으로 덮어쓰거나 지운다. 불러올 때 저장 당시 비어 있던 칸은 지금 내용을 그대로 둔다. 같은 창의 "한글로 쓰기" 탭은 한글로 적은 바꿀 것·지킬 것을 영문 지시문으로 옮겨(`POST /api/photo/edit/translate`) 고친 뒤 새 제목을 붙이거나 목록에서 저장한 지시문을 골라(고르면 덮어쓴다) 저장한 지시문에 넣고, "임시 메모" 탭은 자유롭게 적는 칸 하나로 적는 대로 브라우저에 보관한다 (헤더의 "지시 편집") |
| `/studio/ico` | `src/app/studio/ico/page.tsx` | 이미지 → 멀티해상도 ICO 생성 (헤더의 "ICO 만들기") |
| `/diary` | `src/app/diary/page.tsx` | 일기형 대화 + 첨부 미디어(뷰 전환) |
| `/talk` | `src/app/talk/page.tsx` | 일상 대화 챗봇 (SSE 스트리밍, 대화 목록·설정 패널) |
| `/studio/video` | `src/app/studio/video/page.tsx` | 영상 편집 — 구간 추출 · 안정화 · 화질 개선 · 연출을 한 파이프라인으로 (헤더의 "영상 편집") |
| `/subtitle` | `src/app/subtitle/page.tsx` | 자막 생성 잡 |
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
