# packages/flay · apps/flay — 지침

작품(Flay)을 다루는 로직(`packages/flay`)과 일상용 서버(`apps/flay`, `https://flay.kamoru.jk`). 작품 조회·재생·정리, 정보(영상·배우·제작사·태그), 기록을 맡는다. GPU 를 쓰는 기능은 `apps/api`(:8000)에 있다.

```powershell
.\.venv\Scripts\python.exe -m apps.flay.main --reload   # 저장하면 다시 뜬다
.\.venv\Scripts\python.exe -m pytest tests/flay -q
```

## 규칙

- **torch·numpy 등 무거운 모듈을 (간접으로도) import 하지 않는다.** `packages/indexer`·`packages/rag`·`packages/photo`, `apps/api` 를 import 하지 않는다. `tests/flay/test_app.py` 가 확인한다.
- **원본을 바꾸는 함수는 첫 줄에서 `ensure_writable()` 를 부른다.** 작품 파일의 이동·이름 변경·삭제, 정보·기록·첨부·메모 쓰기, 외부 프로그램 실행이 모두 해당한다. `flay.writable` 이 `false` 면 바꾸는 요청은 라우트에 닿기 전에 503 이 된다(`apps/flay/http.py` 의 `ReadOnlyGuard`).
- 주소와 응답의 키 이름은 화면(`apps/web`)과의 계약이다. 바꿀 때는 `(flay)/_lib/types.ts` 와 부르는 곳을 함께 고친다.
- 데이터는 클래스로 바꾸지 않고 dict 로 다룬다(`models.py` 의 TypedDict). `info_db.py` 의 표에 없는 키는 저장되지 않으므로, 키를 더할 때는 `models.py` 와 표(`_SCHEMA`·`COLUMNS`)를 함께 고친다.
- 정보와 기록의 원본은 정보 DB(`data_dir/flay-info.db`)다. DB 가 없으면 서버가 뜨지 않는다. 함께 저장해야 하는 것은 `with info_db.transaction():` 으로 묶고, 그 안에서 `await` 하지 않는다.
- 라우트는 `async def` 로 쓴다 — 메모리의 목록을 한 스레드에서만 바꾸기 위해서다. 파일 복사·네트워크처럼 오래 걸리는 부분만 `asyncio.to_thread` 로 넘기고, 그 안에서는 목록을 바꾸지 않는다.
- 작품 목록은 기동한 뒤 뒤에서 읽는다. 첫 적재가 끝날 때까지 요청은 `flay_source.wait_loaded` 에서 기다린다(`events` 를 뺀 모든 라우터에 `main.py` 가 건다) — 다 읽지 않은 목록을 보고 화면이 바구니·재생 기록을 지우지 않게 하기 위해서다.
- 라우트는 `Json(...)`·`no_content()` 로 응답하고 본문은 `await read_json(request)` 로 읽는다. 오류는 `HttpError(상태, 메시지)`.
- `/flays/{opus}` 처럼 변수가 있는 경로는 이름이 정해진 경로보다 나중에 등록한다(`main.py` 의 `_ROUTERS` 순서).
- 작품 파일의 이동·이름 변경·삭제는 `file_handler.py` 의 함수로만 한다. 다른 파일을 덮어쓰지 않고, 원본은 새 자리에 온전히 놓인 뒤에만 지운다.
- 외부 프로그램은 셸을 거치지 않고 인자 배열로 실행한다.

## 화면 서빙

`apps/web/out/`(정적 내보내기 결과)이 있으면 `apps/flay/web.py` 가 `/` 에 붙여 API 와 한 주소로 서빙한다. 없으면 API 만 뜬다. 개발 모드(`--reload`)에서는 `web_dev.py` 가 화면 요청을 Next.js 개발 서버(:3000)로 넘기고, 꺼져 있을 때만 빌드한 파일을 내준다. 옛 화면 주소(`/dist/page.<이름>.html`·`/dist/popup.<이름>.html`)와 `/ai` 가 붙지 않은 AI 화면 주소(`/studio/video` 등)는 지금 화면으로 넘긴다.

## 모듈

| 모듈 | 내용 |
| --- | --- |
| `settings.py` | `flay_config()`·`info_path()`·`data_dir()`·`ensure_writable()` |
| `info_db.py` | 정보 DB 의 표와 읽기·쓰기, 서버가 쓰는 연결 하나(`open_shared`·`shared`), `transaction` |
| `info_source.py` | 정보 저장소 `InfoSource`(`videos`·`actresses`·`tags`·`studios`·`tag_groups`) — 표를 메모리에 올려 두고 바뀐 항목만 쓴다. `find`·`get`(404)·`get_or_new`·`create`(409)·`update`·`delete`·`save(항목들)` |
| `history.py` | 재생·수정 기록 — 메모리에 두지 않고 DB 에서 찾는다 |
| `info_convert.py` | 정보 폴더의 JSON·CSV ↔ 정보 DB 변환과 비교(`python -m packages.flay.info_convert import\|export\|compare`) |
| `flay_file.py` | 파일 이름 해석·정리(`resolve`), 종류 판별, `is_same_file` |
| `flay_source.py` | 적재, `instance`·`archive` 목록, `get_flay`, `move_archive_to_instance`, `compute_meta` |
| `search.py`·`score.py` | 검색·정렬·묶기, 점수 |
| `file_handler.py` | 작품 파일 이동·이름 변경·삭제(휴지통) |
| `flay_service.py`·`action.py` | 재생·이름 변경·후보·보관 복원, 외부 프로그램 실행 |
| `batch.py` | 배치(Instance·Archive·백업·다시 읽기) |
| `info_service.py`·`attach.py` | 정보 수정에 따르는 처리(기록·알림·이름 변경), 첨부 |
| `image_source.py`·`today.py` | 이미지 목록과 폴더 감시, 오늘의 선택 |
| `crawling.py`·`browser_fetch.py`·`downloader.py` | 외부 목록 수집(`crawl.db_path`), 크롬으로 받기(playwright 필요), 내려받기 |
| `web_push.py` | 브라우저 푸시(pywebpush 와 `data_dir/webpush.json` 필요, 없으면 꺼짐) |
| `events.py` | 화면 알림(SSE) `send(obj)` — 작업 스레드에서도 부를 수 있다 |
| `text.py` | `locale_key`(한국어 정렬), `parse_int` |

## 테스트

- 파일은 `tmp_path` 안에서만 만들고 지운다. `config.yaml` 의 실제 경로(`K:\`, `J:\`, `C:\kamoru\Pictures` 등)와 실제 DB·외부 프로그램·네트워크를 쓰지 않는다.
- `tests/flay/conftest.py` 의 `config` 픽스처가 설정을 임시 폴더로 바꾸고 빈 정보 DB 를 만들고 쓰기를 허용한다. 설정을 읽는 테스트는 반드시 이 픽스처를 쓴다.
