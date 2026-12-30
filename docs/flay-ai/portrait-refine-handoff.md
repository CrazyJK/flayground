# 얼굴 개선 — 핸드오프 (집 PC 에서 완성할 것)

화면 `/ai/studio/portrait/refine` 과 그 서버 쪽을 실행 환경이 없는 PC 에서 작성했다. 이 문서는 집 PC 에서 실제로 돌려 완성할 때 볼 것을 적는다. 완성되면 이 문서를 지운다(화면 설명은 `studio-screens.md` 에 있다).

검증한 것: 화면의 `eslint` · `tsc --noEmit`, 파이썬 `py_compile`. 돌려 보지 못한 것: `ruff` · `mypy` · `pytest`, `yarn build`, 실제 OpenRouter 호출, 브라우저 확인.

## 이어서 할 일

1. `flay-ai/` 에서 `ruff check .` → `mypy apps packages` → `pytest tests/test_photo_portrait.py -q`, `apps/web` 에서 `yarn lint` · `yarn build`.
2. 아래 "준비"대로 키를 넣고 API 를 재시작한 뒤 화면에서 사진 한 장으로 돌려 본다.
3. 아래 가정이 틀린 곳을 고치고 값을 정한 뒤 이 문서를 지운다.

## 만든 것

고른 사진의 얼굴을 같은 인물의 다른 사진들을 참고해 외부 편집 모델(OpenRouter 의 Seedream 5.5)로 다시 그린다. 이 저장소에서 사진이 인터넷으로 나가는 유일한 기능이며, 화면에서 실행을 누를 때만 얼굴 둘레를 잘라 보낸다.

| 파일 | 내용 |
| --- | --- |
| `flay-ai/packages/photo/refine.py` | 처리 본체 — 얼굴 둘레 자르기, 요청 만들기(`build_request`), 모델 호출(`_call_model`), 원본에 붙이기(`paste_back`), 결과 보관 |
| `flay-ai/apps/api/routers/portrait.py` | `/api/portrait/refine*` 엔드포인트(파일 머리 주석) |
| `flay-ai/config.yaml` | `photo.portrait.refine` 절(모델, 키 위치, 보관 정책, 처음 지시문) |
| `flay-ai/tests/test_photo_portrait.py` | 붙이기 · 요청 본문 · 돌리기(얼굴 검출과 모델 호출은 가짜) |
| `flay-ai/apps/web/src/app/ai/studio/portrait/refine/page.tsx` | 화면 |

### 준비

1. OpenRouter API 키를 `flay-ai/.env.openrouter` 에 키만 한 줄로 넣는다(gitignore 대상 — `git status` 에 나오지 않는지 확인). 환경 변수 `OPENROUTER_API_KEY` 가 있으면 그것을 먼저 쓴다.
2. API 재시작 → `GET /api/portrait/refine` 의 `configured` 가 true 인지 본다.
3. 고칠 사진은 인물 뽑기에서 보관한 사진이거나 소스 폴더의 사진이다. 참조는 같은 인물이 또렷하게 찍힌 사진 2~4장부터 시작한다.

### 실행해 보지 못해 틀릴 수 있는 가정

OpenRouter 문서(이미지 API 안내, 모델 페이지, ZDR 안내)를 읽고 작성했고 실제 호출은 해 보지 못했다.

| # | 가정 | 위치 | 틀렸을 때 |
| --- | --- | --- | --- |
| R1 | `POST https://openrouter.ai/api/v1/images` 가 `model`·`prompt`·`n`·`response_format`·`resolution`·`aspect_ratio`·`output_format`·`input_references`·`provider` 를 받는다 | `refine.build_request` | 400 과 함께 오는 메시지대로 필드를 고친다. 모델 페이지 `https://openrouter.ai/bytedance-seed/seedream-5-5/api` 가 기준 |
| R2 | `input_references` 의 `image_url.url` 에 `data:image/jpeg;base64,…` 를 넣을 수 있고, 첫 장을 "첫 번째 사진"으로 본다 | 같음 | 413(본문이 큼)이면 `_REF_MAX`·`_SEND_MAX` 를 줄인다 |
| R3 | 응답은 `data[0].b64_json`(접두어 없는 base64) 또는 `data[0].url`, 든 돈은 `usage.cost`, 제공사는 응답 헤더 `X-Provider-Name` | `refine._call_model` | 응답 JSON 을 로그로 찍어 맞춘다 |
| R4 | `provider: {zdr: true}` 를 만족하는 Seedream 5.5 제공사가 있다 | `config.yaml` 의 `zdr` | 404 가 오면 없는 것이다. `GET https://openrouter.ai/api/v1/endpoints/zdr` 로 확인하고, 없으면 사용자에게 알린 뒤 `zdr: false` 로 둘지 정한다(끄면 보낸 사진을 제공사가 보관할 수 있다. 학습에 쓰는 제공사는 `data_collection: deny` 로 늘 뺀다) |
| R5 | `aspect_ratio: "1:1"` 로 정사각형이 돌아온다 | `refine.paste_back` | 정사각형이 아니면 붙인 그림이 찌그러진다. 돌아온 크기를 보고 맞춘다 |
| R6 | 모델이 구도를 거의 그대로 두어, 다섯 점을 맞춰 붙이면 경계가 보이지 않는다 | `refine.paste_back` | 경계가 보이면 섞는 범위를 얼굴 상자 둘레로 좁히거나(`_blend_mask` 대신 얼굴 상자 기준 마스크) 지시문에서 구도 유지를 더 강조한다 |
| R7 | 입력 사진의 최소·최대 크기 제한이 1024~2048 범위를 받는다 | `_SEND_MIN`·`_SEND_MAX`·`_REF_MAX` | `GET https://openrouter.ai/api/v1/images/models/bytedance-seed/seedream-5-5-20261112/endpoints` 의 제한 값에 맞춘다 |

### 실측으로 정할 것

- 처음 지시문(`photo.portrait.refine.prompt`) — 얼굴이 달라지거나 표정·조명이 바뀌면 문장을 고친다.
- 참조 장수와 고르는 기준 — 닮음 값(보내기 전 → 돌아온 뒤)이 가장 높게 나오는 조합을 찾는다.
- 여백(`margin`) — 좁으면 머리카락·턱선이 잘리고, 넓으면 얼굴에 쓰이는 화소가 준다.
- 결과 크기별 값과 차이.
