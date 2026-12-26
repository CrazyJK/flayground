# flay-web 리팩토링 — 구조와 남은 일

flay-web 소스를 문법·타입, 프론트·백엔드 경계, 공통화, 성능 관점에서 정리한 결과로 자리 잡은 공용 모듈과, 아직 하지 않은 일을 적는다. 원칙은 저장소 `CLAUDE.md` 의 "코드 구조 원칙"(단순함 > 변경 범위 최소화 > 함수 응집도)을 따른다.

## 검사 기준

| 항목 | 현재 |
| --- | --- |
| 백엔드 `tsc --noEmit` (`src`, `test/tsconfig.json`) | 0건 |
| 백엔드 테스트(`yarn test`, node:test) | 48개 통과, 1초 미만 |
| 프론트 `tsc --noEmit` | 0건 |
| 프론트 `yarn lint:check` | 오류 0건, 경고 9건(`view/page.flay-map.ts` 의 `any` 7 · `pension/pensionPlanner.ts` 의 `\|\|` 2 — 빈 이름도 기본 이름으로 바꾸려는 의도) |
| 프론트 테스트 | 없음(테스트 도구를 들이지 않는다) |
| 큰 파일(줄 수) | `flay/panel/FlayAll.ts` 1,160 · `view/page.crawling.ts` 954 · `flay/panel/FlayFlix.ts` 802 · `pension/pensionPlanner.ts` 769 · `view/page.statistics.ts` 632 · `view/page.flay-tag.ts` 617 · `flay/panel/FlayDashboard.ts` 599 · 백엔드 `services/batch.service.ts` 557 |

변경 전후로 위 검사를 돌린다. 백엔드는 실제 영상 파일을 옮기고 지우므로, 파일 이동·이름 변경 코드를 여러 번에 나눠 고칠 때는 개발 서버(`tsx watch`)를 내려 두고 고친 뒤 올린다.

## 공용 모듈 — 새로 만들기 전에 여기부터 찾는다

**백엔드(`flay-web/backend/src`)**

| 모듈 | 내용 |
| --- | --- |
| `services/flay-file-handler.ts` | 파일 이동(`moveFileToDirectory`) · 이름 변경(`renameFlay` — 다른 파일을 덮지 않고, 묶음 중 하나라도 실패하면 되돌린다. 파일명에 쓸 수 없는 문자는 400, 이름 충돌은 409) · 품번 정규식(`createOpusPattern`) |
| `sources/flay-file-resolver.ts` | 파일명 해석 · 정규화(`resolveFlayFile` — 대상 이름이 이미 있으면 바꾸지 않는다), `isSameFile`(장치 · 파일 번호 비교) |
| `sources/flay-source.ts` | Instance · Archive 적재(`loadFlaySource` — 새 맵을 다 만든 뒤 교체, 적재 중 다시 부르면 진행 중인 적재를 기다린다), `moveArchiveToInstance`, 조회 실패는 `HttpError(404)` |
| `services/flay-search.ts` | 목록 검색 `findByQuery` · `findByField`, 요청 쿼리 해석 `parseFieldQuery` — Instance · Archive 공용 |
| `sources/info-source.ts` | JSON 정보 파일 저장소 `InfoSource` — 키 인덱스, 못 찾으면 404 · 중복 생성 409, 임시 파일에 쓰고 이름 바꾸기 |
| `sources/open-db.ts` | SQLite 열기 `openDb(name)` |
| `services/stream-file.ts` | Range 해석(`parseRange`) · 파일 전송(`sendFileWithRange` — 200 · 206 · 416, `pipeFile`) |
| `middleware/error-handler.ts` · `cors-origin.ts` | `HttpError`, `/api/` 오류는 항상 JSON, CORS 허용 출처 판정 |
| `services/crawling.service.ts` | `buildCurlArgs`(http(s) 주소만, 셸 없이 실행) · `fetchPageHtml` |

**프론트(`flay-web/frontend/src`)**

| 모듈 | 내용 |
| --- | --- |
| `lib/services/ApiClient.ts` | 실패 응답은 서버 메시지(`message`, 없으면 `error`)를 담아 던지고, 본문에 메시지가 없으면 `API 요청 실패: <상태코드>`. 204 · 404 는 `null`. `getResponse` · `head` 는 `message` 만 읽는다(`view/page.crawling.ts` 가 `/download` 의 403 · 503 을 이 문구로 판별) |
| `lib/services/FlayAction.ts` | 변경 요청. 실패하면 메시지 바를 띄우고 `failCallback` 을 부른다(없으면 Promise 거부) |
| `lib/common/StringUtils.ts` | `escapeHtml` — 서버 · 사용자 · 외부 문자열을 `innerHTML` · 속성에 넣을 때 |
| `flay/panel/playTimeStore.ts` | 재생 위치 저장 · 조회(`savePlayTime` · `loadPlayTime`) — 저장할 품번과 위치를 호출 시점의 값으로 넘긴다 |
| `view/inc/popupFlayList.ts` | 배우 · 스튜디오 · 태그 팝업의 카드 목록(`appendFlayCards`) · rank 집계(`summarizeRank` — 평균은 rank 1 이상만) · 태그 체크박스 |
| `view/crawling/` | 크롤링 화면의 타입 · 설정 · `DOMManager` · `CacheManager` · HTML 파서 · 카드 템플릿 |
| `finance/domain/financial-note.ts` | 금융 타입(`@domain/financial-note` 재내보내기) · API 호출 · `groupAccountsByInstitution` · 기관 아이콘/라벨 |
| `lib/browser/windowAddEventListener.ts` | `addResizeListener` 등 — 돌려주는 해제 함수를 분리 때 부른다 |

컴포넌트가 `document` · `window` 에 거는 리스너와 타이머는 `connectedCallback` 에서 만든 `AbortController` 의 `signal` 로 걸고 `disconnectedCallback` 에서 `abort()` 한다. 비동기 응답을 받아 그리는 곳은 순번(또는 품번)을 비교해 늦게 온 응답을 버린다.

## 남은 일

**결정이 필요한 것**

| 내용 | 위치 |
| --- | --- |
| 안전자산 계획을 비우면 미배정 금액만큼 소계가 맞지 않는다("미배정" 행을 둘지) | `pension/pensionPlanner.ts` |
| 위험자산 비중이 한도를 넘으면 새 상품이 음수 "신규"로 나오고, 초과 경고는 수식상 나오지 않는다 | `pension/pensionPlanner.ts` |
| 위험자산 계획이 비어 있으면 현금 · 보유 자산을 고쳐도 저장되지 않는다 | `pension/pensionPlanner.ts` |
| 그날 첫 스냅샷 저장에서 금액을 입력하지 않은 계좌가 스냅샷에서 빠진다 | `finance/components/fn-asset-table.ts` |
| 연금 화면의 기본값 · 샘플 데이터에 구체적인 금액이 들어 있다 | `view/pension.planner.html`, `pension/pensionPlanner.ts` |
| 제목에 `]` 가 들어가면 파일명 해석이 틀어진다(금지 문자에 넣을지) | `services/flay-file-handler.ts` |
| 자막 존재 확인 경로가 백엔드에 없다(프론트는 호출하고 실패를 표시) | `lib/services/FlayAction.ts` 의 `/file/find/exists/subtitles` |
| 툴팁을 끄려는 것으로 보이는 옵션이 실제로는 없는 옵션이다 | `flay/panel/FlayMarkerSky.ts` |
| 쓰이지 않는 파일 · 의존성을 지울지 | 아래 "쓰이지 않는 코드" |

**백엔드**

| 내용 | 위치 | 비고 |
| --- | --- | --- |
| CORS 는 응답 읽기와 preflight 만 막는다 | `index.ts` | 다른 사이트의 단순 GET · 폼 POST 는 실행된다(`crawling/curl`, `open-folder`, `page-download`) |
| 내려받을 폴더를 검증하지 않는다 | `routes/image.routes.ts` 의 `page-download` | |
| 리다이렉트 주소가 잘못되면 콜백에서 예외가 난다 | `services/page-image-downloader.ts` | |
| 배우 이름 변경이 400 으로 끝나도 새 이름의 배우 정보는 남는다 | `services/actress-info.service.ts` | 정보를 파일보다 먼저 저장한다 |
| 적재 중에 이름을 바꾸면 적재가 끝날 때 옛 경로로 덮일 수 있다 | `sources/flay-source.ts` | |
| 확장자 없는 파일의 이름 정규화 | `sources/flay-file-resolver.ts` | |
| `group` 이 없는 태그 본문은 SSE 로 나가지 않는다 | `services/sse-emitters.ts` | |
| 모르는 배우가 섞이면 `expand=actress` 목록이 404 가 된다 | `routes/flay.routes.ts` | |
| 디렉터리 순회 · 확장자 상수가 여러 벌 | `sources/*`, `routes/todayis.routes.ts` | |

**프론트**

| 내용 | 위치 | 비고 |
| --- | --- | --- |
| 창 제목을 `innerHTML` 로 넣는다 | `lib/components/ModalWindow.ts` | `FlayMemoEditor` 는 마크업을, `FlayVideoViewPanel` 은 작품 제목을 보낸다 |
| `flay-video-player` 에 없는 속성을 읽어 TypeError, 뒤 요소의 갱신이 멈춘다 | `lib/browser/SseConnector.ts` 의 `emitStudio` · `emitActress` | |
| 재생 패널의 `play` · `volume` 리스너가 불리지 않는다 | `flay/panel/FlayVideoViewPanel.ts` | `FlayVideo` 가 버블링하지 않는 이벤트를 보낸다 |
| 중단 복구가 3초 뒤 무조건 다시 로드한다 | `flay/panel/FlayVideoElement.ts` | 그 사이 영상이 바뀌었는지 보지 않는다 |
| 멈췄다 다시 재생하면 60초 주기 저장이 재개되지 않는다, 태그명 `innerHTML` | `flay/panel/FlayFlix.ts` | 영상 교체 · 분리 때는 저장된다 |
| 탭에서 돌아온 뒤 폴더 클릭이 듣지 않는다, `ImageMask` 의 루프 중복 | `image/ImagePage.ts`, `image/ImageMask.ts` | |
| `notfound` 선택자 불일치, 카드가 항상 small 로 시작 | `flay/domain/FlayCard.ts` 와 SCSS | |
| 결과 메시지가 오지 않을 때의 타임아웃이 없다, 파서가 백엔드와 두 벌 | `view/page.crawling.ts`, `view/crawling/parser.ts` | |
| 삭제 뒤 서버가 번호를 다시 매겨 한 장을 건너뛸 수 있다 | `view/popup.image.ts` | |
| 길이를 모른 채 저장된 옛 재생 위치 기록 | 브라우저 IndexedDB `flay-play-time-db` | 재생 기록 화면은 건너뛰고 표시한다 |
| `any` 7건 | `view/page.flay-map.ts` | 차트 콜백 타입 |
| 줄바꿈이 CRLF 인 파일 | `flay/panel/FlayShotDailyPanel.ts` | |
| 큰 파일 분리 | `flay/panel/FlayAll.ts` | 고정해 둘 화면 확인 절차가 먼저 있어야 한다 |

**쓰이지 않는 코드(지우지 않고 둔 것)**

- 프론트: `attach/FlayAttach.ts`, `spa/*`, `svg/SvgProvider.ts` · `svg/all.ts`, `lib/storage/FlayDBCache.ts` 와 `flay/idb/ground/**`, `lib/components/BrowserPanel.ts` · `NotificationPermission.ts`, `finance/components/fn-institution-list.ts` · `fn-snapshot-panel.ts`, `view/page.flay-all-example.html`, `view/crawling/config.ts` 의 `SELECTORS` · `ITEMS_PER_PAGE`, `FlayFetch.existsFlay` · `getStudioAll`, `FlayAction.newTag` · `newTagOnOpus`
- 백엔드: `routes/candidates.routes.ts`, `services/batch.service.ts` 의 deprecated 백업 코드, 의존성 `archiver` · `@types/archiver` · `csv-parse` · `csv-stringify` · `open`

## 하지 않는 것

- 프론트에 테스트 도구 들이기, 프레임워크 도입.
- 베이스 클래스에 `AbortController` 를 넣어 일괄 해제하기 — 컴포넌트마다 거는 대상이 달라 각자 둔다.
- 커버 · 스트림 주소 조립을 한 곳으로 모으기, `FlayBasket` 저장소 분리 — 지금 구조로 문제가 없다.
- 이미지 화면들의 랜덤 뽑기 · 대표색 계산 모으기 — 벌마다 동작이 다르다.
