# flayAI 문서

웹/JS 개발자를 위한 flayAI 가이드. 이 폴더의 문서들은 다음 순서로 읽으면 좋습니다.

| # | 파일 | 내용 |
|---|------|------|
| 1 | [overview.md](overview.md) | 무엇을 만드는가, 왜 만드는가, 큰 그림 |
| 2 | [architecture.md](architecture.md) | 컴포넌트 구조와 저장소 (SQLite / Qdrant / Ollama) |
| 3 | [indexing-pipeline.md](indexing-pipeline.md) | 데이터 → 검색 가능한 인덱스로 만드는 단계 (M1~M5) |
| 4 | [search-and-rag.md](search-and-rag.md) | "회사 배경 영상" 한 줄이 답으로 돌아오기까지 |
| 5 | [api-reference.md](api-reference.md) | REST 엔드포인트 목록 |
| 6 | [dev-guide.md](dev-guide.md) | 로컬 실행, 자주 쓰는 명령 |
| 7 | [admin.md](admin.md) | 관리자 모니터링 페이지 + 인덱서 작업 트리거 |
| 8 | [diary.md](diary.md) | 일기형 대화(`/ai/diary`) — 일상 챗 + 영구 일기 + 회상 |
| 9 | [translate-api.md](translate-api.md) | 일본어→한국어 번역 API — **외부 시스템 연동 가이드** |
| 10 | [studio-screens.md](studio-screens.md) | 사진 편집·지시 편집·합성·사진 → 영상·갤러리·인물 뽑기 화면의 동작 |

상위 문서로 [`AI_PLAN.md`](AI_PLAN.md) 가 있습니다. 거기는 전체 설계 명세이고,
이 폴더는 **이미 구현된 것을 기준으로 한 동작 설명서**입니다.
검토로 드러난 문서·구현 불일치와 남은 작업은 [`TODO.md`](TODO.md) 에 정리되어 있습니다.

**영상·이미지 도구**(`/ai/studio/*`) — 컬렉션 검색과 무관한 도구 화면. flayAI 헤더의 "영상 편집"·"사진 편집"·"지시 편집"·"ICO 만들기"
링크로 바로 진입하며, 옛 경로(`/stabilize`·`/enhance`·`/showcase`·`/ico`)는 영구 리다이렉트된다.

- **영상 스튜디오** `/ai/studio/video` — [`video-studio-plan.md`](video-studio-plan.md). 구간 추출(0.1초)·처리 구역(사각형
  핸들 + 설정 패널 % 수치 입력, 파일별 기억)·오디오 제거 → **② 안정화**(끔/배경/인물, 강도·여백·주인공 클릭·크기 고정·저fps
  보간; 인물 모드는 **중앙 고정(pin)** — 화면 정중앙을 목표로 이동 전체를 상쇄하고, 잘라내기와 함께 쓰면 고정 크기 창이
  주인공을 따라가는 **추적 크롭**) → **③ 화질 개선**(끔/켬, 업스케일·배속·AI 보간·60fps·실사/애니) → 결과(원본↔결과 비교,
  설정 명시 파일명)를 한 화면에서 단계별로 켜고 끈다. 출력 모드를 **베스트 사진 N장**으로 바꾸면 안정화·화질 대신
  구간의 모든 프레임을 가장 큰 얼굴의 선명도(라플라시안 분산 — 얼굴이 없는 프레임은 화면 전체로 재고 얼굴이 있는 프레임 다음 순위)로 점수 매겨 과노출을 제외하고 최소 간격 이상 떨어진 상위 N장을
  PNG(+ZIP)로 뽑아 Real-ESRGAN 으로 업스케일한다(`output=photos`, 구간 상한 `showcase.max_photo_seconds` 60초). 백엔드는 `packages/showcase` + `/api/showcase` — 단계 선택형 체인 잡으로, 아래 두 서브시스템을 서브 잡으로
  재사용한다(안정화만 = stabilizer, 화질만 = enhancer, 둘 다 = 연출 클립). 구간 상한은 화질 단계 켬 10초
  (`showcase.max_clip_seconds`), 끔 120초(`stabilize.max_input_seconds`).
  - 안정화 엔진 [`video-stabilization-plan.md`](video-stabilization-plan.md) — 배경(vidstab)/인물(클릭→추적 고정), 자동 강도, 여백 블러/크롭.
  - 화질 엔진 [`video-enhance-plan.md`](video-enhance-plan.md) — Real-ESRGAN 업스케일(4K) + 슬로모션 + RIFE 프레임 보간.
- **사진 편집** `/ai/studio/photo` — 사진에서 누른 사람·물건만 뽑아 배경이 투명한 PNG 로 저장하거나, 누르지 않고 사진
  전체의 화질만 개선해 저장(동기 처리,
  `POST /api/photo/cutout` — multipart `file` + 누른 위치 목록 `points`(JSON `[[x, y], ...]`, 0~1) + 경계 여유 `margin`(대상 크기 대비 %, 양수 = 바깥으로
  넓힘·음수 = 안쪽으로 깎음, 기본 0. 대상 크기 = 고른 영역 넓이의 제곱근이며 응답의 `size`) + 브러시 칠
  `strokes`(JSON `[{add, r, pts}, ...]` — `add` 더하기/빼기, `r` 붓 반지름(사진 긴 변 대비 비율), `pts` 붓이
  지나간 위치 `[[x, y], ...]`. 기본 `[]`) + 흰 모서리 채우기 `corners`(기본 false. 응답의 `corners` = 채운 모서리 수, 켜지 않았으면 null) + 밝게 `bright`(0 = 끔·1 = 조금·2 = 많이, 기본 0) + 화질 개선 `enhance`(0 = 끔·1·2·4 = 결과 배율, 기본 0. 응답의 `scale` 은 결과 배율이며 끄면 1) + 화질 개선 방식 `sharpen`(`esrgan`(기본)·`redraw` = 다시 그리기, 그 밖의 값은 400. `enhance` 가 0 이면 결과에 영향이 없다) + 얼굴 복원 `face`(쓸 모델의 이름 `gfpgan`·`gpen`, 빈 값 = 끔(기본). 응답의 `faces` =
  복원한 얼굴 수, 켜지 않았으면 null) + 결과로 남길 범위 `crop`(JSON `[왼쪽, 위, 오른쪽, 아래]` 원본 픽셀, 빈 값 = 자르지 않음(기본). 화질 개선·얼굴 복원과 그 크기 한도는 이 안쪽만) + 선택 범위 `part`(빈 값 = 누른 대상 전체(기본)·`upper` = 상반신·`face` = 얼굴(머리카락 포함)·`oval` = 얼굴만(이마·턱·목·머리카락을 뺀, 눈·코·입을 두르는 타원 안), 그 밖의 값은 400. 응답의 `whole` = 범위로 자르기 전의 대상 전체 `{image, box}`, 범위를 주지 않았으면 null)). YOLO11-seg 로
  클릭이 놓인 사람을 찾아 그 상자를 SAM2 에 주어 윤곽을 딴다(사람이 아니거나 사람 옆 물건이면 SAM2 점
  프롬프트만). 클릭 하나가 대상 하나(누른 자리와 이어진 덩어리만)이고 여러 곳을 누르면 합쳐서 뽑는다(사람 + 가방). 브러시 칠은
  그 위에 순서대로 더하거나 빼며(모델을 거치지 않는 덧칠), 더하는 칠이 있으면 `points` 는 비어도 된다. `points` 도
  더하는 칠도 없으면 사진 전체가 대상이다(모델을 쓰지 않으며, 화면은 이때 흰 모서리 채우기·밝게·화질 개선·얼굴 복원을 켰을 때만 요청한다). 경계 여유는
  누른 선택에만 적용되고(기준인 대상 크기도 누른 선택의 넓이), 칠한 자리는 칠한 그대로가 경계다. 선택 범위를 상반신·얼굴로
  주면 누른 선택(`points` 가 있을 때만, 경계 여유·칠보다 먼저)을 이어진 덩어리마다 그 안의 가장 큰 얼굴(얼굴 검색과 같은
  InsightFace 검출기, 사진 전체에서 한 번 찾는다)을 기준으로 가로로 잘라 위쪽만 남긴다 — 얼굴 상자의 아래 끝(턱)에서 얼굴
  높이의 0.25배(얼굴 — 목 조금까지)·2.7배(상반신 — 허리쯤) 아래가 절단선이다. 얼굴이 없는 덩어리(가방 등)는 그대로 두고,
  어느 덩어리에서도 얼굴을 못 찾으면 400 이다. 흰 모서리 채우기를 켜면
  사진 네 모서리에서 이어진 흰 부분(기울여 놓은 사진의 흰 삼각형, 둥근 모서리의 흰 바탕)을 맞닿은 사진을 경계에서 거울처럼 뒤집어 이어 그려 채운다 —
  모델 없이 계산만 한다(한 장에 0.3초 안팎). 얼굴이나 물건이 한 번 더 나타나지 않게 경계 가까이(사진 긴 변의 3%)만 비추고 바깥으로 갈수록 늘여 그린다. 맞닿은 밝은 벽이나 옷으로 번지지 않게 모서리에서
  멀어질수록 좁아지는 모양만 고르고, 한 모서리가 사진의 20%를 넘으면 흰 배경 사진으로 보고 채우지 않는다. 대상을 고르는 데는
  원래 사진을 쓰고, 밝게·화질 개선·얼굴 복원은 채운 사진으로 한다. 밝게를 켜면
  어두운 곳을 끌어올린다 — 모델 없이, 밝기를 조명(큰 덩어리의 밝기)과 세부로 나눠 조명에만 감마를 걸어 밝은 곳과 세부
  대비는 거의 그대로 둔다(많이 올린 곳은 채도를 덜어 색 잡음이 커지지 않게 한다. 사진 한 장에 0.5초 안팎). 대상을 고르는
  데는 원래 사진을 쓰고 화질 개선·얼굴 복원은 밝게 한 사진으로 하며(밝게 한 뒤에 키워야 어두운 곳이 뭉개지지 않는다),
  그늘의 경계선은 없애지 못한다. 화질 개선을 켜면
  잘라 낸 부분을 Real-ESRGAN(영상 화질 개선과 같은 `enhance.realesrgan_bin`·`enhance.esrgan_models.photo`)으로 4배 키운 뒤
  고른 배율로 줄여, 결과 PNG 가 `box` 크기의 `scale` 배가 된다(1배는 크기는 그대로 두고 윤곽만 또렷해진다. 잘라 낸
  부분이 900만 화소를 넘거나 결과가 3400만 화소를 넘으면 400 — 4K 사진 전체는 2배까지이고 30초쯤 걸린다). 수 초 걸리는 일이라 새 요청이 들어오면 앞선 요청의
  화질 개선은 그만두고 400 을 돌려주며, 마지막으로 4배 키운 결과 하나를 API 프로세스에 보관해 같은 대상에서 배율이나
  얼굴 복원만 바꾼 요청은 다시 키우지 않는다(밝게를 바꾸면 다시 키운다. 1초 안팎. 보관본은 4K 사진 전체일 때 약 400MB). `sharpen` 이 `redraw` 면
  Real-ESRGAN 대신 SeedVR2(없어진 세부를 추정해 다시 그리는 복원 확산 모델, 파일은 `photo.redraw`)가 지시 편집과 같은 ComfyUI 에서
  고른 배율로 바로 그린다. 줄여도 잃는 것이 없는 흐린 사진은 먼저 1/2·1/4 로 줄여 넣는다(그대로 넣으면 질감이 거칠어진다). 결과가 2000만 화소를
  넘으면 400 이고, 1920×1088 에 2~5초·5760×3264 에 18초쯤 걸린다(GPU 메모리 최대 9.3GB). 시작한 뒤에는 그만두지 않으며, 그동안 들어온
  요청은 끝나기를 기다린다. 마지막 결과 하나를 보관해 얼굴 복원만 바꾼 요청은 다시 그리지 않는다. 얼굴 복원을 켜면
  InsightFace 로 찾은 얼굴 가운데 뽑아낸 대상에 속한 것을 고른 모델(ONNX, `photo.face_restore_models` 의 이름 → 파일.
  `gfpgan` = GFPGAN 1.4(512, 화면의 "매끈하게" — 피부를 곱게 다듬는다), `gpen` = GPEN-BFR 1024(화면의 "또렷하게" —
  피부결과 원래 인상을 더 살린다). 파일은 `data/photo/_models/` 에 두며 facefusion-assets 릴리스 `models-3.0.0` 의
  `gfpgan_1.4.onnx`·`gpen_bfr_1024.onnx` 다)로 다시 그려
  붙인다(화질 개선을 함께 하면 4배로 키운 크기에서 복원한 뒤 줄인다. 얼굴 하나에 0.1초쯤이고, 모델마다 GPU 메모리를
  2GB 쯤 쓴다). 화면은 원래 화질로 먼저
  뽑아 보여 준 뒤 개선한 결과를 따로 요청해 결과에 보여 주고 저장하며, 원본 위에 겹쳐 보이는 것은 원래 화질 그대로다. 화면은 개선한 결과를 같은 선택 안에서 설정 조합별로 보관해, 이미 만든 조합을
  다시 고르면 요청하지 않는다. 결과 PNG 는 완전히
  투명한 곳의 색을 지워서 내보내고(투명도만 벗겨 배경을 되살릴 수 없게), 올린 사진에 투명한 곳이 있으면(뽑아낸 PNG 를
  다시 넣은 경우) 결과가 그보다 불투명해지지 않으며 투명한 곳은 고를 수 없다. 분할 모델은 영상 편집 인물
  모드와 같은 파일을 쓰며, 분할·얼굴 복원 모델은 첫 호출 때 API 프로세스에 올라 남는다. 본체
  `packages/photo/cutout.py`, 다시 그리기 `packages/photo/redraw.py`, 얼굴 복원 `packages/photo/face.py`, 밝게 `packages/photo/tone.py`, 흰 모서리 채우기 `packages/photo/corners.py`.
- **지시 편집** `/ai/studio/edit` — 사진과 지시문을 넣으면 편집 모델이 그 지시대로 새 사진을 그린다(배경 바꾸기·그늘 없애기·
  화풍 바꾸기 등). 지시형 편집 모델은 원본 사진을 참고 그림으로 함께 받아 지시문을 따르는 생성 모델이라, 결과는 원본을
  고친 것이 아니라 새로 그린 그림이다. 화면에서 원본 위의 경계 사각형(가로:세로 비율 고정 — 비율 · 자리 · 크기는 브라우저가 기억)을
  켜 두면 그 안만 잘라 `file` 로 보내고(경계를 사진 밖까지 늘렸으면 그 자리는 흰색으로 두고 여백으로 장면을 이어 그리라는
  문장을 `prompt` 끝에 붙인다), 끄면 사진 전체를 보낸다. `GET /api/photo/edit/models` → `{models: [{name, label, note, ready, multi, params}], save_dir}`(`save_dir` = 결과를 자동 저장하는 폴더, `ready` =
  그 모델의 파일이 모두 있음, `params` = 요청마다 바꿀 수 있는 값 `[{name, value(기본값), min, max, step}]` — 모델 계열마다
  다르다: `steps` 는 전부, `cfg` 는 longcat, `guidance` 는 longcat, `megapixels` 는 flux2·longcat). `POST /api/photo/edit` — multipart `file` + 지시문 중 바꿀 것 `prompt` + 지킬 것 `keep`(둘 중 한쪽은 비워도 된다 — 서버가 바꿀 것 · 지킬 것 순서로 합쳐 모델에 넘긴다 — 문장 부호 없이 끝나는 줄에는 마침표를 붙인다, 합쳐 1~2000자) + 모델 이름 `model` +
  `seed`(선택 — 비우면 무작위, 같은 시드면 같은 결과) + 그 모델의 `params` 에 있는 값(선택 — 비우면 설정값, 없는 값이나
  범위 밖이면 `error`) → SSE: `stage`(단계 이름 `label`) · `progress`(그리는 단계
  `value`/`max`) · `preview`(그리는 단계마다 지금까지 예측한 모습 — 작은 JPEG data URL `image`) · `done`(`image` PNG data URL, 저장한 파일 이름 `file`, `width`·`height`, `seed`, 전체 시간 `seconds`, 단계별 시간 `stages`) ·
  `error`(`message`). localhost 전용이고, 다른 GPU 잡이 돌고 있으면 409 로 거절하며, 편집이 도는 동안에는 사진 편집 요청이
  409 를 받는다. 편집 모델은 ComfyUI(`photo.edit.comfy_dir`)가 돌린다 — 첫 편집 때 전용 포트(`photo.edit.comfy_port`)로 띄우고
  편집이 끝나도 켜 두어, 이어지는 편집은 기동을(같은 모델이면 적재도) 건너뛴다. 편집 전에 API 가 올려 둔 다른 모델과 Ollama 모델을
  내려 GPU 메모리를 비운다(사진 합성은 다음 오려 내기에 쓸 얼굴 인식 모델만 남긴다). 켜 둔 엔진은 GPU 메모리를 쥐고 있어, `DELETE /api/photo/edit/engine`
  (화면의 "엔진 끄기", 상태는 `GET /api/photo/edit/engine` → `{on}`)으로 끄고, 다른 GPU 잡(사진 편집·영상 안정화·화질
  개선·연출)이 시작될 때와 API 가 뜨고 내려갈 때도 꺼진다. 모델마다 LoRA(본체에 덧붙이는 작은 보정 가중치 파일)를
  붙일 수 있다 — `GET /api/photo/edit/models` 가 LoRA 를 넣는 폴더 `lora_dir` 와 거기 있는 파일 `lora_files`(ComfyUI `models/loras` 의 `.safetensors`,
  하위 폴더 포함 — `[{name, tag, note, models, strength, prompt}]`: `photo.edit.loras` 에 파일 이름별로 적어 둔 한 단어 기능 이름 `tag`(화면의 LoRA 칸 제목 옆에 적용 중인 것을 이 이름으로 늘어놓는다)·용도 `note`, 쓸 수 있는
  모델 이름 `models`(없으면 null = 가리지 않음, 빈 목록이면 어느 모델에도 나오지 않음), 붙일 때의 세기 `strength`(없으면 1), 사진 합성 화면에서 켜면 지시문 끝에 붙일 문장 `prompt`(없으면 빈 문자열). 내려받을 LoRA 목록은
  [`edit-loras.md`](edit-loras.md))와 세기 범위 `lora_strength`(`[최소, 최대, 간격]`), 모델별 `lora`(설정에 고정된 파일)·`loras`(붙인 것
  `[{name, strength}]`)를 함께 주고, `PUT /api/photo/edit/loras/{model}`(`{loras: [{name, strength}]}` — 목록 전체, 빈
  목록이면 모두 뗀다, 10개까지, 없는 모델·파일이나 범위 밖 세기는 400)로 바꾼다. 목록은 `photo.edit.loras_file`(JSON)에
  모델 이름별로 두고, 그 모델로 편집할 때 본체 적재 바로 뒤에 순서대로 덧붙인다(붙여 둔 파일이 없어졌으면 `error`).
  `POST /api/photo/edit` 에 `loras`(선택 — JSON `[{name, strength}]`)를 주면 붙여 둔 목록 대신 이번 요청에만 그 목록을
  쓴다(저장하지 않는다, 빈 목록이면 아무것도 붙이지 않는다 — 사진 합성이 쓴다). JSON 이 아니거나 모양이 틀리거나 10개를 넘으면 400, 없는
  파일·같은 파일 두 번·범위 밖 세기는 `error`. 만든 정보의 `loras` 에는 실제로 쓴 목록을 적는다. 편집이 실패하거나 연결이 끊기면(화면의 중지) ComfyUI 를 꺼서
  그만둔다. 고를 수 있는 모델은 `photo.edit.models` 에 이름별로 적는다 — 계열
  `family`(flux2 · qwen · longcat)가 노드 그래프를 정하고, 파일은 ComfyUI `models/` 아래
  `diffusion_models`(본체 `unet`)·`text_encoders`(`clip`)·`vae`·`loras`(`lora`)에 둔다. GGUF(양자화) 본체는
  ComfyUI-GGUF 커스텀 노드로 읽는다. 편집 크기는 약 100만 화소(`photo.edit.megapixels`)이고 결과도 그 크기다. 결과는
  `photo.edit.save_dir` 에 `원본이름_s시드.png` 로 자동 저장한다(앞서 만든 결과를 원본으로 쓰면 이름은 그대로 두고 시드만 바꾸며, 같은 원본을
  같은 시드로 또 만들면 끝에 `-2`, `-3` … 을 붙인다). 결과마다 저장 폴더 아래 `info/` 의 같은 이름 `.json` 에 만든 정보(`model`·`label`·`change`·`keep`·`seed`·
  `options`(쓴 값)·`lora`·`loras`·`source`·`source_name`·`width`·`height`·`seconds`)를 적고, 원본 사진은 `photo.edit.save_dir` 아래
  `sources/` 에 내용 해시 이름(`SHA-256 앞 16자리.형식`)으로 둔다 — 내용이 같은 사진은 한 벌만 둔다. `file2` 를 받았으면 `source2`·`source2_name` 도 적는다.
  `POST /api/photo/edit` 에 `merge`(선택 — 사진 합성 화면의 상태, JSON 객체, 2,000,000자까지, 아니면 400)와 `merge_bg`(배경 원본)·`merge_target`(대상 원본)·`merge_cut`(오려 낸 대상 전체, 투명 PNG) 사진(선택, `merge` 가 있을 때만 받는다)을
  주면 만든 정보의 `merge` 에 상태를 해석 없이 그대로 적고, 사진은 `sources/` 에 두어 `bg`·`target`·`cut`(파일 이름)과 `bg_name`·`target_name`(올린 파일 이름)을
  함께 적는다(받은 상태에 같은 이름의 키가 있으면 서버 값이 이기고, 사진이 없는 키는 뺀다). 사진이 그림이 아니면 편집을 시작하지 않고 `error` 다.
  갤러리에서 합성 결과를 합성 화면으로 되살리는 데 쓴다.
  `GET /api/photo/edit/results` → `{results: [{file, created, favorite, bytes, …만든 정보}]}` 는 저장 폴더와 `favorite/` 의 결과 전부(최근 것부터 — 정보 파일이
  없거나 읽히지 않는 PNG 는 `file`·`created`·`favorite`·`bytes` 와 그림에서 읽은 `width`·`height` 만. `?limit=N` 을 주면 N 개만 주고 더 오래된 것이 남았는지 `more` 를 덧붙이며, `after=파일 이름` 은 그
  결과 다음부터, `origin=edit|merge` 는 그 화면에서 만든 것만 — 지시 편집의 만든 결과 목록이 10개씩 이어 받고, 갤러리 창은 새 결과 알림을 받으면 `?limit=20` 으로 최신 결과만 받아 합친다), `GET /api/photo/edit/used` → `{changes: [지시문, …]}` 는 지시 편집으로 만든 결과들의 지시문(바꿀 것)을 최근 것부터 겹치지 않게 준다(지시문 칸의 고르는 목록), `GET /api/photo/edit/similar` → `{groups: [[file, …], …]}` 는 지각 해시(dHash 256비트, AI 모델 없음)의 해밍 거리가 51(20%) 이하인 결과끼리 묶은 두 장 이상의 묶음만 준다(해시는 `save_dir` 의 `hashes.json` 에 캐시), `GET /api/photo/edit/results/{name}` 은 결과 PNG, `GET /api/photo/edit/sources/{name}` 은
  원본 사진을 준다(1년 캐시 헤더 `immutable` — 이름이 내용 해시라 바뀌지 않는다). `PUT /api/photo/edit/results/{name}/favorite`(`{on}`) → `{favorite}` 는 결과와 그 정보 파일을
  `photo.edit.save_dir` 아래 `favorite/` 로 옮기거나(`on: true`) 저장 폴더로 되돌린다(없으면 404). `DELETE /api/photo/edit/results/{name}` → `{deleted}` 는 결과 파일 하나와 그 정보 파일을 지우고, 그 원본(`source`·`source2`·`merge` 의 `bg`·`target`·`cut`)을
  쓰는 다른 결과가 없으면 원본도 지운다(없으면 404. 정보 파일을 읽지 못하는 다른 결과가 남아 있으면 원본은 지우지 않는다). 화면의 "갤러리"는 이 목록을 전부 보여 주는 팝업 창(`/ai/studio/gallery`, 지시 편집·사진 합성이 함께 쓰는 창 하나)을 열고, 고른 결과의 원본 사진·모델·
  값·시드·LoRA·지시문을 갤러리를 연 화면을 거쳐 편집 화면에 채워 다시 만들 수 있게 한다(올려 둔 사진이 있어도 묻지 않고 바꾼다). 결과의 생성·지우기·favorite 이동은 열려 있는 창 모두에 바로 반영된다. 편집 중의 원본·결과는 `photo.edit.work_dir` 에 잠시 두었다 지우고, 실행 기록 `comfy.log` 만 엔진을
  다시 띄울 때까지 남는다. 화면은 만든 결과를 20개까지 목록에 보관해 눌러서 크게 보고, x 로 지우며(파일도 지운다), 결과를 원본 자리로 옮겨
  이어서 편집할 수 있다. 자주 쓰는 지시문은 제목을 붙여 `photo.edit.prompts_file`(JSON)에 저장한다 —
  `GET /api/photo/edit/prompts` → `{prompts: [{title, change, keep}]}`, `PUT /api/photo/edit/prompts`(같은 모양의 목록 전체)
  로 통째로 바꿔 쓴다(제목 100자, 200개까지). `POST /api/photo/edit/translate`(`{change, keep}` 한글 메모) →
  `{change, keep}` 는 번역 모델(`models.translator_llm`, Ollama)에 작성 규칙과 예시를 함께 줘 영문 편집 지시문으로
  옮긴다(편집이 도는 중이면 409, 모델을 부르지 못하면 502 — `packages/photo/edit_translate.py`). 본체 `packages/photo/edit.py`.
- **사진 합성** `/ai/studio/merge` — 배경 사진(1번)과 대상 사진(2번, 보통 인물)을 한 장으로 합친다. 지시 편집과 같은 편집
  엔진·모델·저장 폴더를 쓰고(결과는 같은 갤러리 창에 함께 나온다), 결과는 배경의 비율을 따라 새로 그린 그림이다.
  위치를 정하는 방식은 세 가지다: **지시문**(두 사진을 `POST /api/photo/edit` 의 `file`·`file2` 로 그대로 보내고 위치·포즈를
  글로 적는다), **상자**(화면이 배경 위에 빨간 테두리 상자를 그린 사진을 `file` 로 보내고 그 안에 넣으라고 지시한다) —
  이 두 방식은 대상 사진 위에 상자를 그리면 화면이 그 안만 잘라 `file2` 로 보낸다,
  **오려 붙이기**(`POST /api/photo/cutout` 으로 대상을 오려 배경 위에 놓은 한 장만 `file` 로 보내고, 모델은 경계·조명·그림자만
  다듬는다 — 위치·크기·포즈는 놓은 그대로. 오려 낼 범위는 인물 전체·상반신·얼굴·얼굴만 중에서 골라 `part` 로 보낸다). 어느 방식에서나 배경 사진 위를 지우개로 지우면 화면이 그 자리를 흰색으로 칠한 사진을 `file` 로 보내고 빈 자리를 채우라는 지시를 덧붙인다. 배경 사진에 경계를 두면 화면이 그 안만 잘라 `file` 로 보내고, 경계를 사진 밖으로 늘린 자리는 흰색으로 두어 장면을 이어 그리라는 지시를 덧붙인다. `file2` 를 받는 모델은 참고 그림을 여러 장 받는 계열(flux2 · qwen)이고
  `GET /api/photo/edit/models` 의 `multi` 로 알린다 — 한 장만 받는 계열은 오려 붙이기에서만 고를 수 있다. LoRA 는 이
  화면에서 모델마다 따로 고르고(설정에 고정된 것은 늘 쓴다) 실행할 때마다 고른 목록을 `loras` 로 보내, 지시 편집에서 붙여 둔
  목록은 합성에 쓰이지 않는다. 둘째 사진은
  만든 정보에 `source2`·`source2_name` 으로 적고 원본 폴더에 함께 둔다. 지시문은 화면이 입력 칸(넣을 대상·위치·포즈·추가
  지시)으로 영어 문장을 조립해 보내고(첫째 사진은 image 1, 둘째는 image 2 로 가리킨다), 조립한 문장은 화면에서 직접 고칠 수 있다.
- **사진 → 영상** `/ai/studio/motion` — 사진 한 장으로 카메라만 조금 움직이거나(좌우 이동 · 확대 · 축소) 지시문·끝 사진대로 움직이는 2~5초 영상 만들기(SSE 진행, `/api/photo/motion*`). 화면 동작은 [`studio-screens.md`](studio-screens.md).
- **인물 뽑기** `/ai/studio/portrait` — 소스 폴더(`photo.portrait.source_dir`)에 직접 넣어 둔 라이브 포토(같은 이름의 사진 +
  영상)·영상·사진에서 누른 사람을 인물 전체가 들어오게 사각형으로 잘라 뽑는다(올리기 기능은 없다. 소스 목록은 JPG(사진이
  있는 소스) · MOV(영상이 있는 소스)로 거르고, 다 쓴 소스는 화면에서 지운다 — `DELETE /api/portrait/sources?name`, 라이브
  포토는 사진과 영상을 함께, 그 소스에서 뽑아 둔 것도 지운다). 장면(사진, 또는 영상의 한 시각)에서 사람을 **누르면**
  (`POST /api/portrait/extract` SSE) 사진 편집의 오려 내기와 같은 방법(사람 검출 + SAM2)으로 그 사람의 윤곽을 찾아 윤곽을
  감싸는 사각형에 여유를 두어 자르고(배경은 그대로 둔다), 얼굴 상자가 그 윤곽에 덮인 얼굴을 이 사람의 얼굴로 삼아 같은
  소스의 **영상 프레임**(영상의 장면을 눌렀으면 라이브 포토의 사진도)에서 닮은 얼굴을 찾은 뒤 그 얼굴의 주인인 사람
  상자로 잘라 함께 보여 준다. 프레임은 얼굴 화질 점수(크기 × 선명도 × 정면)가 높은 것을 `candidates` 장까지 서로
  `min_gap_sec`(라이브 포토는 `live_min_gap_sec`) 이상 떨어지게 고르며, 긴 영상은 초당 `scan_fps` 장만,
  `scan_all_under_sec` 이하의 짧은 영상(라이브 포토)은 모든 프레임을 본다. 닮음은 코사인 유사도 `match_threshold` 이상,
  얼굴 짧은 변은 `person_min_face` 이상(인물 전체를 뽑으므로 작은 얼굴도 본다). 누른 사람의 얼굴을 찾지 못하면 누른
  장면만 뽑고 그 사실을 알린다. 영상에서 뽑은 그림끼리는 사람 상자 안의 선명도(긴 변 384px 로 맞춘 라플라시안 분산)를
  견줘, 가장 선명한 것의 `blur_ratio` 에 못 미치면 흐린 것(초점이 나갔거나 흔들림 — `blurry`)으로 표시하고 화면은 그것만
  빼고 미리 골라 둔다(사진에서 뽑은 그림은 견줄 것이 없어 표시하지 않는다). 뽑은 그림 중 **고른 것만** 결과 폴더(`photo.portrait.result_dir`)에 저장한다
  (`POST /api/portrait/picks/keep` — 파일 이름은 `소스이름-그림 id-누른 자리.png`). 한 소스에서 다시 누르면 그 소스에서 앞서
  뽑아 둔 것은 지워지고(저장한 사진은 남는다), 소스를 다시 고르면 뽑아 둔 것을 되살린다(`GET /api/portrait/picks`). 새
  모델은 없다 — 얼굴 검출·임베딩은 얼굴 검색과 같은 InsightFace, 사람 고르기는 사진 편집의 오려 내기 모델. 모든 소스의
  고른 그림은 한 번에도 저장한다(`POST /api/portrait/picks/keep-all` — `chosen` 에 적어 보낸 소스는 그 그림들을, 나머지는
  흐리지 않은 것 전부). 저장한 사진(목록은 이름순)은 한 장씩 **화질 개선**한다(`POST /api/portrait/results/enhance` SSE): 사진 전체를 밝게 ×
  선명하게 × 얼굴 복원의 모든 조합으로 만들어(사진 편집과 같은 것을 같은 순서로, 얼굴 복원은 사진의 모든 얼굴에, 만든
  조합은 다시 만들지 않는다) 고른 것만 개선 폴더(`photo.portrait.enhanced_dir`)에 `저장한사진이름-조합.png` 로 저장한다
  (`POST /api/portrait/results/enhance/keep`). 저장한 사진을 지우거나 같은 이름으로 다시 저장하면 그 사진으로 만들어 둔
  조합은 지워지고 개선 폴더에 저장한 것은 남는다. 뽑기는 연결이
  끊기면 그만두며, 다른 무거운 GPU 잡이 도는 동안에는 409 로 거절한다.
  화면에 내놓지 않는 API 도 있다(화면 코드는 `page.tsx` 의 `LEGACY_UI` 로 숨겨 둔다): 장면의 얼굴을 **기준 얼굴**로
  삼고(`POST /api/portrait/faces` → `POST /api/portrait/references`), 소스를 **훑어**(`POST /api/portrait/scan` SSE) 기준
  인물이 나온 프레임을 얼굴 화질 점수순 후보로 받고(얼굴 짧은 변 `min_face` 이상), 후보 하나를 얼굴 중심으로 자르거나
  프레임 그대로 두어 밝게 × 선명하게 × 얼굴 복원의 **모든 조합**을 만들어(`POST /api/portrait/variants` SSE — 사진 편집과
  같은 것을 같은 순서로, 만든 조합은 다시 만들지 않는다) 고른 것만 보관한다(`POST /api/portrait/keep`). 엔드포인트
  목록은 `apps/api/routers/portrait.py` 머리 주석, 본체 `packages/photo/portrait.py`, 설정 `config.yaml` 의
  `photo.portrait`.
- **ICO 변환** `/ai/studio/ico` — 이미지 → 멀티 해상도 아이콘(동기 처리).

## 한 줄 요약

> 내 PC에 있는 비디오 컬렉션 메타데이터(JSON·CSV)와 포스터 이미지를 LLM 챗봇으로 자연어 검색하기.
> 로컬 전용. 외부 노출 없음.

## 기술 스택 (한눈에)

- **백엔드**: Python 3.11 + FastAPI (포트 8000)
- **프론트**: Next.js 16 + React 19 + Tailwind 4 (포트 3000)
- **벡터 DB**: Qdrant (Docker, 포트 6333) — 7 컬렉션
- **관계 DB**: SQLite (`data/sqlite/flay.db`) — 메타데이터 + FTS5
- **LLM**: Ollama 로 띄운 Qwen2.5 7B (`huihui_ai/qwen2.5-abliterate:7b`) — 한국어 + 도구 호출
- **임베딩**: BGE-M3 (1024d, 텍스트), OpenCLIP ViT-L/14 (768d, 이미지)
- **얼굴**: InsightFace buffalo_l (512d)
- **OCR**: RapidOCR (ONNX Runtime)

## 흐름 한 장 요약

```
사용자가 검색
   ↓
Next.js (SSE)
   ↓
FastAPI /api/search
   ↓
RAG 라우터 → Ollama LLM 에 "tool 써서 답해" 라고 요청
   ↓
LLM 이 search_videos(actress="alice", year=2023) 같은 도구 호출
   ↓
SQLite + Qdrant 하이브리드 검색 (FTS5 + 벡터)
   ↓
결과를 LLM 에 다시 넣어 자연어 답변 생성 (스트리밍)
   ↓
SSE 로 토큰 단위 전송
```

자세한 건 [search-and-rag.md](search-and-rag.md).
