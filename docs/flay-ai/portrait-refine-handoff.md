# 얼굴 개선 — 핸드오프 (품질을 견줘 처음 값을 정할 것)

화면 `/ai/studio/portrait/refine` 과 서버 쪽, 모델 호출까지 동작한다. 남은 것은 실제 얼굴 사진으로 품질을 견줘 처음 값을 정하는 일이다. 정해지면 이 문서를 지운다(화면 설명은 `studio-screens.md` 에 있다).

검증한 것: `ruff` · `pytest tests/test_photo_portrait.py`, `yarn lint` · `tsc`, 화면에서 모델 · 사진 · 참조 · 결과 크기 고르기, 세 모델의 실제 OpenRouter 호출(사람이 아닌 도형 그림). 해 보지 못한 것: 실제 얼굴 사진으로 돌리기.

## 이어서 할 일

1. 같은 고칠 사진과 참조로 세 모델을 돌려 아래 "품질 견주기"의 항목을 본다.
2. 처음 모델(`photo.portrait.refine.models` 의 첫 번째) · 지시문 · 여백을 정하고 이 문서를 지운다.

## 모델 — 화면에서 고른다

| 모델 | 보관 정책 | 참조 상한 | 결과 크기 | 값(2K) | 제공사 |
| --- | --- | --- | --- | --- | --- |
| `google/gemini-nano-banana-3` (처음 값) | 보관하지 않음(`zdr: true`) | 9장 | 1K · 2K | $0.061 | Google |
| `krea/k3-edit` | 보관하지 않음(`zdr: true`) | 7장 | 1K · 2K | $0.10 | Krea |
| `bytedance-seed/seedream-5-5` | 보관함(`zdr: false`, 학습에는 쓰지 않음) | 9장 | 1K · 1.5K · 2K | $0.051 | Seed |

값과 제공사는 1024px 시험 그림 2장을 보내 2K 로 받은 실측이다. 세 모델 모두 2048×2048 정사각형이 돌아왔고 16~18초가 걸렸다. 참조를 늘리면 값이 달라질 수 있다.

## 만든 것

고른 사진의 얼굴을 같은 인물의 다른 사진들을 참고해 외부 편집 모델(OpenRouter, 화면에서 고른다)로 다시 그린다. 이 저장소에서 사진이 인터넷으로 나가는 유일한 기능이며, 화면에서 실행을 누를 때만 얼굴 둘레를 잘라 보낸다.

| 파일 | 내용 |
| --- | --- |
| `flay-ai/packages/photo/refine.py` | 처리 본체 — 얼굴 둘레 자르기, 요청 만들기(`build_request`), 모델 호출(`_call_model`), 원본에 붙이기(`paste_back`), 결과 보관 |
| `flay-ai/apps/api/routers/portrait.py` | `/api/portrait/refine*` 엔드포인트(파일 머리 주석) |
| `flay-ai/config.yaml` | `photo.portrait.refine` 절(고를 수 있는 모델과 모델별 보관 정책 · 참조 상한 · 결과 크기, 키 위치, 처음 값과 처음 지시문) |
| `flay-ai/tests/test_photo_portrait.py` | 붙이기 · 요청 본문 · 돌리기(얼굴 검출과 모델 호출은 가짜) |
| `flay-ai/apps/web/src/app/ai/studio/portrait/refine/page.tsx` | 화면 |

## 품질 견주기

고칠 사진은 인물 뽑기에서 보관한 사진이거나 소스 폴더의 사진이다. 참조는 같은 인물이 또렷하게 찍힌 사진 2~4장부터 시작한다.

| 볼 것 | 위치 | 어긋났을 때 |
| --- | --- | --- |
| 닮음 값(보내기 전 → 돌아온 뒤)이 가장 높게 나오는 모델 · 참조 장수와 고르는 기준 | 화면의 결과, `models` 의 순서 | 처음 모델을 바꾼다 |
| 표정 · 조명이 유지되는지, 얼굴이 달라지지 않는지 | `photo.portrait.refine.prompt` | 지시문의 문장을 고친다 |
| 첫 장을 "첫 번째 사진"으로 보는지 | `refine.build_request` | 지시문에서 순서를 더 분명히 적는다 |
| 구도를 거의 그대로 두어 붙인 경계가 보이지 않는지 | `refine.paste_back` | 섞는 범위를 얼굴 상자 둘레로 좁히거나(`_blend_mask` 대신 얼굴 상자 기준 마스크) 지시문에서 구도 유지를 더 강조한다 |
| 머리카락 · 턱선이 잘리지 않는지, 얼굴에 쓰이는 화소가 충분한지 | `photo.portrait.refine.margin` | 좁으면 잘리므로 넓히고, 넓으면 화소가 줄므로 좁힌다 |
| 결과 크기별 값과 차이 | `photo.portrait.refine.resolution` | 처음 크기를 바꾼다 |
| 참조를 여러 장 보낼 때 413(본문 크기 초과)이 오지 않는지 — 그림 2장까지만 확인했다 | `refine._REF_MAX` · `_SEND_MAX` | 값을 줄인다 |
