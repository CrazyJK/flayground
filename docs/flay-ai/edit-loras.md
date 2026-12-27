# 지시 편집 LoRA — 내려받을 목록과 절차

지시 편집(`/ai/studio/edit`)에 붙일 LoRA 를 구동 PC 에 내려받아 두는 작업 지침이다. LoRA 는 편집 모델 본체에 덧붙이는
작은 보정 가중치 파일로, 화풍·조명·각도 같은 특정 성향을 더한다.

## 넣는 곳과 이름

- 폴더: ComfyUI 의 `models/loras` — `config.yaml` 의 `photo.edit.comfy_dir` 아래 `ComfyUI/models/loras`
  (화면의 LoRA 칸에 "LoRA 폴더" 로 전체 경로가 나온다).
- 모델별 하위 폴더에 **아래 표의 "저장 이름" 그대로** 둔다. 원본 파일 이름이 달라도 이 이름으로 바꿔 저장한다 —
  `config.yaml` 의 `photo.edit.loras` 가 이 이름으로 용도·대상 모델·세기를 적어 두었고, 화면은 그 설명을 보여 준다.
- 확장자는 `.safetensors` 만 쓴다. `.ckpt`·`.pt`·`.bin` 은 받지 않는다(임의 코드를 실을 수 있는 형식).

## 작업 절차

1. 표의 출처 페이지를 열어 **대상 모델이 맞는지** 확인한다(Qwen-Image-Edit 2511 / FLUX.2 klein 9B).
   아래 "제외한 모델"용이면 받지 않는다. 다른 판(예: Qwen-Image-Edit 2509, FLUX.1 dev, klein 4B)용이면 받지 않고 보고한다.
2. 그 페이지의 `.safetensors` 파일을 받아 표의 저장 이름으로 둔다. 한 저장소에 파일이 여럿이면 최신판(또는 페이지가
   권하는 판)을 고르고 어떤 파일을 골랐는지 보고에 적는다.
3. 페이지에 **트리거 문구**(지시문에 넣어야 하는 정해진 말)나 권장 세기가 있으면 `config.yaml` 의 그 항목
   `note`·`strength` 에 반영한다. `note` 는 한국어로 "용도 — 트리거: `문구`" 꼴로 적는다.
4. "묶음" 항목은 파일마다 `photo.edit.loras` 에 항목을 새로 더한다(키 = 저장 이름, `tag`·`note`·`models` 필수 — `tag` 는 기능을 한 단어로).
5. Civitai 는 로그인이나 API 키를 요구할 수 있다. 받지 못한 항목은 건너뛰고 사유와 함께 보고한다 — 키를 임의로
   만들거나 다른 미러에서 받지 않는다.
6. 끝나면 확인한다(cwd = `flay-ai/`):
   - `.\.venv\Scripts\python.exe -m pytest tests/test_photo_edit.py -q` — 설정 항목이 실제 모델 이름을 가리키는지 검사한다.
   - API 재시작(`..\bin\ai\api.ps1 restart`) 후 `/ai/studio/edit` 에서 모델을 바꿔 가며 LoRA 추가 목록에 파일과 용도가
     나오는지 본다. `config.yaml` 은 API 가 뜰 때 한 번 읽으므로 고친 뒤에는 재시작해야 한다.
   - 모델마다 LoRA 하나를 붙여 편집이 끝까지 도는지 한 번씩 돌려 본다. 실패하는 LoRA 는 떼고 보고한다.
7. 보고: 받은 파일(저장 이름 · 원본 파일 이름 · 크기), 건너뛴 항목과 사유, `config.yaml` 에서 고친 항목.

## 목록

수치는 조사 시점(2026-12)에 각 페이지에 적혀 있던 값으로, 집계 기준이 서로 달라 순위는 아니다.

### Qwen-Image-Edit 2511 — `models: [qwen, qwen8]`

4단계·8단계 Lightning LoRA 는 모델 설정(`lora`)에 이미 고정돼 있다 — 다시 받거나 붙이지 않는다. `photo.edit.loras` 에
`models: []` 로 적혀 있어 추가 목록에도 나오지 않는다.

| 저장 이름 | 용도 | 출처 | 참고 |
| --- | --- | --- | --- |
| `qwen/multiple-angles.safetensors` | 카메라 각도 바꾸기 | <https://huggingface.co/fal/Qwen-Image-Edit-2511-Multiple-Angles-LoRA> | 권장 세기 0.8~1.0. 지시문은 `<sks> 방향 높이 거리` 꼴 — `note` 에 적혀 있다 |
| `qwen/systms-action.safetensors` | 피사체를 액션 피규어·장난감처럼 | <https://huggingface.co/systms/SYSTMS-ACTION-LoRA-Qwen-Image-Edit-2511> | 월 다운로드 7,264 |
| `qwen/icedit.safetensors` | 예시 사진 한 쌍의 변화를 다른 사진에 적용 | <https://civitai.com/models/2257887/qwen-image-edit-2511-icedit-lora> | 받지 않는다 — 사진 3장(전·후 예시와 대상)을 넣어야 하고, Civitai 로그인이 필요하다 |
| `qwen/photo-to-anime.safetensors` | 실사를 애니풍으로 | <https://huggingface.co/autoweeb/Qwen-Image-Edit-2509-Photo-to-Anime> | 받지 않는다 — Qwen-Image-Edit 2509 용 |
| `qwen/anime-v2.safetensors` | 실사를 애니풍으로(V2) | <https://huggingface.co/prithivMLmods/Qwen-Image-Edit-2511-Anime> | |
| `qwen/manga-tone.safetensors` | 흑백 만화 톤으로 | <https://huggingface.co/nappa114514/Qwen-Image-Edit-2509-Manga-Tone> | 받지 않는다 — Qwen-Image-Edit 2509 용 |
| `qwen/anything2real.safetensors` | 그림·애니를 실사로 | <https://huggingface.co/lrzjason/Anything2Real_2601> | `anything2real_2601_A_final_patched.safetensors`(2601 A). `f2k_` 로 시작하는 파일은 FLUX.2 klein 용이라 받지 않는다 |
| `qwen/upscaler.safetensors` | 흐린 사진을 선명하게 | <https://huggingface.co/starsfriday/Qwen-Image-Edit-2511-Upscale2K> | |
| `qwen/object-remover.safetensors` | 지시한 물체 지우기 | <https://huggingface.co/tori29umai/QwenImageEdit2511_LoRA> | `Qwen-Image-Edit-2511-Object-Remover_dim1.safetensors` 만 받는다. `QIE2511_ObjectRemove_V3` 은 지울 곳을 사진에 칠해 두어야 해 받지 않는다 |

애니·실사·선명하게 LoRA 의 저장소는 <https://huggingface.co/spaces/prithivMLmods/Qwen-Image-Edit-2511-LoRAs-Fast> 의 `app.py` 가
적어 둔 것이다. 그 Space 의 Light-Migration · Any-Pose · Style-Transfer 는 참고 사진이 한 장 더 필요하다. 지시 편집은 사진 한 장만
받으므로 받지 않는다.

### FLUX.2 klein 9B — `models: [klein9]` (4B 용 LoRA 는 쓸 수 없다)

| 저장 이름 | `models` | 용도 | 출처 | 참고 |
| --- | --- | --- | --- | --- |
| `klein9/consistence-edit.safetensors` | `[klein9]` | 원본 일관성 유지 | <https://civitai.com/models/1939453/consistence-edit-lora> | 9B 판을 받는다. 권장 세기 0.45~0.5. Civitai 로그인이 필요하다 |

얼굴 바꾸기 LoRA(9B)는 얼굴 참고 사진을 따로 넣어야 해 받지 않는다.

### LongCat-Image-Edit

공개된 LoRA 가 없다.

## 제외한 모델 — 다시 설치하지 않는다

사용자 결정으로 지시 편집에서 뺀 모델이다. 새 편집 모델이나 LoRA 를 찾을 때 후보에서 빼고, 이 모델용 LoRA 도 받지
않는다. 사용자가 이름을 들어 다시 넣으라고 할 때만 되돌린다.

| 모델 | 뺀 날 | 뺀 것 |
| --- | --- | --- |
| FLUX.1 Kontext dev (`flux1-kontext-dev-*.gguf`) | 2026-12-18 | `photo.edit.models` 의 `kontext` 항목, `kontext` 계열 실행 구성(`packages/photo/edit.py`), `photo.edit.loras` 의 `kontext/*` 항목 43개, 디스크의 본체 파일(`models/diffusion_models/`)과 LoRA 폴더(`models/loras/kontext/`) |
| FLUX.2 klein 4B (`flux-2-klein-4b-*`) | 2026-12-18 | `photo.edit.models` 의 `klein4` 항목, `photo.edit.loras` 의 `klein4/*` 항목 2개, 디스크의 본체 파일·전용 텍스트 인코더(`qwen_3_4b.safetensors`)·LoRA 폴더(`models/loras/klein4/`), 결과 폴더 `klein4` — 9B 판(`klein9`)은 계속 쓴다 |
| Qwen-Image-Edit 2511 의 Q3 양자화 (`qwen-image-edit-2511-Q3_K_M.gguf`) | 2026-12-18 | `photo.edit.models` 의 `qwen_q3` 항목, 디스크의 본체 파일, 결과 폴더 `qwen_q3` — Q4 판(`qwen`·`qwen8`)은 계속 쓴다 |
| LongCat-Image-Edit 본판 (`longcat_image_edit_bf16.safetensors`) | 2026-12-18 | `photo.edit.models` 의 `longcat` 항목, 디스크의 본체 파일, 결과 폴더 `longcat` — Turbo 판(`longcat_turbo`)은 계속 쓴다 |
| klein9 용 LoRA `klein9/consistency.safetensors` (<https://huggingface.co/dx8152/Flux2-Klein-9B-Consistency>) | 2026-12-18 | `photo.edit.loras` 의 항목, 디스크의 파일(`models/loras/klein9/`) — 모델 `klein9` 은 계속 쓴다 |

텍스트 인코더 `clip_l.safetensors`·`t5xxl_fp8_e4m3fn_scaled.safetensors`(`models/text_encoders/`)는 다른 모델도 쓰는 범용 파일이라
남겨 두었다 — 지시 편집 설정에서는 쓰지 않는다.
