# 인물 사진 뽑기 — 핸드오프 (집 PC 에서 완성할 것)

실행 환경이 없는 PC 에서 코드만 작성한 상태다. **한 번도 실행하지 않았다** — 파이썬 문법 검사(`py_compile`)만 통과했고, pytest · ruff · `yarn build` · `yarn lint` · 실제 모델 · 브라우저 확인은 모두 남아 있다. 이 문서는 집 PC(RAM 32GB, VRAM 12GB)의 클로드가 이어서 완성하기 위한 것이며, 완성되면 지운다.

## 목적

여러 개의 아이폰 라이브 포토(같은 이름의 JPG + MOV)와 유튜브 영상 1개(약 40분)에서, 지정한 인물의 얼굴이 좋은 화질로 나온 장면을 사진으로 뽑는다.

1. 소스 파일을 한 폴더(`flay-ai/data/photo/portrait/sources`)에 모아 둔다.
2. 화면에서 소스를 하나씩 열어, 장면의 얼굴을 눌러 **기준 얼굴**로 삼는다(여러 개 가능).
3. "훑기" — 기준 인물이 나온 프레임을 자동으로 찾아 얼굴 화질 점수순 후보를 받는다.
4. 후보 하나를 골라 밝게 × 선명하게 × 얼굴 복원의 **모든 조합**을 만든다(범위: 얼굴 중심 자르기 / 프레임 전체).
5. 여러 장을 골라 결과 폴더(`flay-ai/data/photo/portrait/results`)에 보관한다.

새 모델은 없다. 얼굴 검출·임베딩은 InsightFace `buffalo_l`(얼굴 검색과 같은 인스턴스), 밝게는 `packages/photo/tone.py`, 선명하게는 Real-ESRGAN(`packages/photo/cutout.py` 의 `upscale`), 얼굴 복원은 GFPGAN·GPEN(`packages/photo/face.py`)을 그대로 쓴다.

## 만든 파일

| 파일 | 내용 |
| --- | --- |
| `flay-ai/packages/photo/portrait.py` | 처리 본체 — 소스 묶기, 기준 얼굴, 훑기(`scan`), 조합(`make_variants`), 보관 |
| `flay-ai/apps/api/routers/portrait.py` | `/api/portrait/*` 라우터(엔드포인트 목록은 파일 머리 주석). 훑기·조합은 SSE |
| `flay-ai/apps/api/main.py` | 라우터 등록 한 곳 |
| `flay-ai/config.yaml` | `photo.portrait` 절(폴더, 훑는 간격, 닮음 기준, 후보 수 등) |
| `flay-ai/tests/test_photo_portrait.py` | 순수 계산 + 조합 만들기(모델은 가짜로 바꿔 끼움) |
| `flay-ai/apps/web/src/app/studio/portrait/page.tsx` | 화면 `/studio/portrait` |
| `flay-ai/apps/web/src/app/_components/AppHeader.tsx` | 헤더 링크 "인물 뽑기" |
| `flay-ai/apps/web/CLAUDE.md` | 페이지 표에 한 줄 |

## 이어서 할 일 (순서대로)

cwd = `flay-ai/`.

1. **정적 검증** → 통과할 때까지 고친다.
   ```powershell
   .\.venv\Scripts\python.exe -m ruff check packages/photo/portrait.py apps/api/routers/portrait.py tests/test_photo_portrait.py
   .\.venv\Scripts\python.exe -m pytest tests/test_photo_portrait.py -q
   cd apps\web ; yarn lint ; yarn build
   ```
2. **소스 넣기** — `data/photo/portrait/sources` 에 라이브 포토 한 쌍과 짧은 영상 하나를 먼저 넣어 작게 시험한다(40분 영상은 그다음).
3. **API 재시작**(새 라우터라 필수) 후 엔드포인트를 차례로 확인: `GET /api/portrait/sources` → `GET /frame` → `POST /faces` → `POST /references` → `POST /scan` → `POST /variants` → `POST /keep`.
4. **브라우저 확인** — `https://ai.kamoru.jk:3000/studio/portrait` 에서 전체 흐름, 라이트/다크, 크게 보기(← → · Space · Esc).
5. **값 조정** — 아래 "실측으로 정할 값".
6. 문서 정리 — 이 파일을 지우고, 필요하면 `docs/flay-ai/api-reference.md` 에 `/api/portrait` 절을 더한다(지금은 사진 편집 절도 없어 넣지 않았다).

## 실행해 보지 못해 틀릴 수 있는 가정

확인한 것이 아니라 예상해서 쓴 부분이다. 문제가 나면 여기부터 본다.

| # | 가정 | 위치 | 틀렸을 때 |
| --- | --- | --- | --- |
| 1 | InsightFace 에서 `from insightface.app.common import Face`, `app.models["recognition"].get(bgr, face)` 가 `face.normed_embedding` 을 채운다 | `portrait.detect_faces` | `app.models` 의 키·`get` 시그니처를 설치본에서 확인. 안 되면 `app.get(bgr)`(느리지만 확실)로 바꾼다 |
| 2 | `cv2.VideoCapture` 가 한글·공백이 든 경로를 연다 | `_video_info`, `read_frame`, `scan` | 소스 파일 이름을 영문으로 두거나, 임시 영문 이름으로 복사해 연다 |
| 3 | 같은 영상을 `grab()` 으로 두 번 풀면 프레임 번호가 같다(1차 = 점수, 2차 = 추출) | `scan` | 후보 그림의 얼굴 위치가 상자와 어긋나면 이것이다. 1차에서 후보 프레임을 메모리에 보관하는 방식으로 바꾼다 |
| 4 | 아이폰 MOV 의 회전 정보를 OpenCV 가 자동으로 반영한다 | 영상 읽는 곳 전부 | 장면이 누워 보이면 `CAP_PROP_ORIENTATION_AUTO` 를 켜거나 `CAP_PROP_ORIENTATION_META` 로 직접 돌린다 |
| 5 | OpenCV 내장 ffmpeg 이 아이폰 HEVC(HDR 포함)와 유튜브 코덱(AV1·VP9)을 푼다 | 같음 | 열지 못하면 ffmpeg 으로 H.264 로 바꿔 소스 폴더에 넣는다. HDR 영상은 색이 바래 보일 수 있다(톤 매핑 없음) |
| 6 | `CAP_PROP_POS_MSEC` 로 옮긴 장면이 `POST /faces` 와 `POST /references` 에서 같다(같은 t 면 같은 프레임) | `read_frame` | 기준에 더한 얼굴이 누른 얼굴과 다르면, 얼굴 찾기 결과의 임베딩을 서버가 잠깐 보관했다 쓰게 한다 |
| 7 | Tailwind 4 의 `aria-pressed:` 변형이 동작한다 | `page.tsx` 의 `SWITCH_BUTTON` | 고른 쪽이 강조되지 않으면 조건부 클래스로 바꾼다 |
| 8 | Starlette 가 스레드에서 도는 일을 SSE 로 잇는 방식(`_stream` — `call_soon_threadsafe` + 큐)과 연결이 끊길 때 `finally` 에서 중지 신호 | `routers/portrait._stream` | 중지를 눌러도 훑기가 계속 돌면 여기다 |

## 실측으로 정할 값

모두 예상값이다. 실제 소스로 돌려 보고 고친다.

- `photo.portrait.match_threshold`(0.35) — 기준과 같은 인물로 보는 코사인 유사도. 다른 사람이 후보에 섞이면 올리고, 옆얼굴이 빠지면 내리거나 기준 얼굴을 더 넣는다. 화면의 장면 상자 아래 숫자로 실제 값을 볼 수 있다.
- 화질 점수(`portrait.quality_score`) — `크기항 × 선명도항 × 정면항`. 상수 `_FULL_SIZE`(400px), `_SHARP_HALF`(150), 정면 가중(0.4 + 0.6×정면)은 근거 없는 출발값이다. 후보 순서가 눈으로 본 화질과 맞는지 확인한다. 선명도는 얼굴을 192px 로 맞춘 뒤 라플라시안 분산이라, 크고 살짝 흔들린 얼굴이 실제보다 높게 나올 수 있다.
- `scan_fps`(2) · `candidates`(40) · `min_gap_sec`(2.0) — 40분 영상이면 약 4,800 프레임을 본다. 예상 소요는 풀기 + 검출로 5~10분이고 추출을 위해 한 번 더 푼다(수 분). 너무 느리면 `scan_fps` 를 1 로.
- `min_face`(80px) — 유튜브 영상 해상도가 낮으면 후보가 안 나올 수 있다. 그때 내린다.

## 알아 둘 동작

- 조합의 연산 순서는 사진 편집과 같다: 밝게 → 4배 키우기 → 얼굴 복원 → 고른 배율로 줄이기. 4배 키우기는 밝기 단계마다 한 번, 얼굴 복원은 (밝기, 모델)마다 키운 것·안 키운 것에 한 번씩만 한다.
- 얼굴 복원은 기준 인물의 얼굴 상자 안에 코가 든 얼굴에만 한다(프레임 전체 범위에서 다른 사람 얼굴은 그대로).
- 선명하게는 `cutout.MAX_UPSCALE_IN`(900만 화소) 제한을 그대로 따른다 — 라이브 포토의 사진(1,200만 화소)을 **프레임 전체**로 선명하게 하면 그 조합만 오류로 표시된다(얼굴 중심 범위는 문제없다). 필요하면 한도를 올리되 4배 중간 결과의 메모리를 확인한다.
- 소스를 다시 훑으면 그 소스의 이전 후보와 만든 조합(`_work/<소스>/`)은 지워진다. 보관한 사진과 기준 얼굴(`_work/refs.json`)은 남는다.
- GPU: 얼굴 찾기·훑기·조합은 시작할 때 `gpu_busy(...)` 를 보며(다른 무거운 잡이 돌면 409), 이때 이 화면이 쓰는 모델(얼굴 인식 `faces`, 조합은 얼굴 복원 `restore` 도)만 GPU 에 남기고 나머지는 내려간다. Real-ESRGAN 은 따로 도는 프로그램이라 해당 없다.
- 소스 올리기 기능은 없다 — 파일을 소스 폴더에 직접 넣는다.
