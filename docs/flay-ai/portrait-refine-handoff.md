# 얼굴 개선 — 핸드오프 (집 PC 에서 완성할 것)

화면 `/ai/studio/portrait/refine` 과 그 서버 쪽에서 실제 모델 호출만 남아 있다. 이 문서는 그것을 마칠 때 볼 것을 적는다. 완성되면 이 문서를 지운다(화면 설명은 `studio-screens.md` 에 있다).

검증한 것: `ruff` · `mypy`(이 기능의 파일에 오류 없음) · `pytest tests/test_photo_portrait.py`, `yarn lint` · `tsc` · `yarn build`, 화면에서 사진·참조 고르기, 문서의 응답 형식을 돌려주는 가짜 서버로 모델 호출부(`_call_model`). 해 보지 못한 것: 실제 OpenRouter 호출.

## 이어서 할 일

1. 아래 "데이터 정책"에서 모델과 `zdr` 을 정한다.
2. 아래 "준비"대로 키를 넣고 화면에서 사진 한 장으로 돌려 본다.
3. 아래 "실제로 돌려 봐야 아는 것"을 확인하고 값을 정한 뒤 이 문서를 지운다.

## 데이터 정책 — 정해야 할 것

지금 설정(`bytedance-seed/seedream-5-5` + `zdr: true`)으로는 요청이 404 로 실패한다. 이 모델의 제공사는 Seed(BytePlus, 싱가포르) 하나뿐인데, 보낸 그림을 학습에 쓰지는 않지만 보관하는 것으로 표시되어 있어 보관하지 않는 제공사 목록(`GET /api/v1/endpoints/zdr`)에 없다.

| 선택 | 바꿀 것 | 참고 |
| --- | --- | --- |
| Seedream 5.5 를 쓰고 보관을 받아들임 | `zdr: false` | 결과 1장 $0.02~0.079 + 보내는 그림 1장당 $0.008 |
| 보관하지 않는 모델로 바꿈 | `model: google/gemini-nano-banana-3` | 참조 14장까지. 결과 크기 1K·2K·4K·8K(1.5K 없음) |
| 같음 | `model: krea/k3-edit`, `max_refs: 7` | 보내는 그림이 모두 8장까지. 결과 크기 1K·2K(1.5K 없음). 보내는 그림값이 1장당 $0.02~0.07 |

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
2. `GET /api/portrait/refine` 의 `configured` 가 true 인지 본다(키는 부를 때마다 읽으므로 API 재시작은 필요 없다. `config.yaml` 을 고쳤으면 재시작한다).
3. 고칠 사진은 인물 뽑기에서 보관한 사진이거나 소스 폴더의 사진이다. 참조는 같은 인물이 또렷하게 찍힌 사진 2~4장부터 시작한다.

### 실제로 돌려 봐야 아는 것

요청 필드, 참조 10장, 응답 형식, 제공사 헤더, 1:1 비율은 OpenRouter 의 공개 규격(`https://openrouter.ai/openapi.json`, `GET /api/v1/images/models/<모델>/endpoints`)과 맞는다. 이 모델에는 입력 그림의 크기 제한이 적혀 있지 않다.

| 볼 것 | 위치 | 어긋났을 때 |
| --- | --- | --- |
| 본문 크기 — 413 이 오지 않는지 | `refine._REF_MAX`·`_SEND_MAX` | 값을 줄인다 |
| 첫 장을 "첫 번째 사진"으로 보는지 | `refine.build_request` | 지시문에서 순서를 더 분명히 적는다 |
| 정사각형이 돌아오는지 | `refine.paste_back` | 정사각형이 아니면 붙인 그림이 찌그러진다. 돌아온 크기를 보고 맞춘다 |
| 구도를 거의 그대로 두어 붙인 경계가 보이지 않는지 | `refine.paste_back` | 섞는 범위를 얼굴 상자 둘레로 좁히거나(`_blend_mask` 대신 얼굴 상자 기준 마스크) 지시문에서 구도 유지를 더 강조한다 |

### 실측으로 정할 것

- 처음 지시문(`photo.portrait.refine.prompt`) — 얼굴이 달라지거나 표정·조명이 바뀌면 문장을 고친다.
- 참조 장수와 고르는 기준 — 닮음 값(보내기 전 → 돌아온 뒤)이 가장 높게 나오는 조합을 찾는다.
- 여백(`margin`) — 좁으면 머리카락·턱선이 잘리고, 넓으면 얼굴에 쓰이는 화소가 준다.
- 결과 크기별 값과 차이.
