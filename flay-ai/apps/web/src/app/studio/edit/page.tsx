"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import AppHeader from "../../_components/AppHeader";
import { DropOverlay, useImageDropPaste } from "../../_components/useImageDropPaste";
import {
  EDIT_REDO_KEY,
  GALLERY_CHANNEL,
  type GalleryMessage,
  MERGE_REDO_KEY,
  notifyGallery,
  openGallery,
  PARAM_TEXT,
  POPUP_BLOCKED,
  REDO_MESSAGE,
  REDO_REPLY,
  type RedoMessage,
  type RedoReply,
  runEdit,
} from "./editApi";
import { resultUrl, type StoredResult, WHEEL_GAP_MS } from "./Gallery";
import PromptFields from "./PromptFields";
import {
  type ChangeForm,
  changeText,
  FRAMING,
  KEEP_ITEMS,
  type KeepForm,
  keepText,
  LIGHTING,
  matchChange,
  parseChange,
  parseKeep,
  parsePrompt,
  restoreChange,
  restoreKeep,
  SHARP,
  storeForm,
  usedValues,
  WIDE,
} from "./promptForm";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";
const RESULT_PAGE = 10; // 만든 결과 목록이 서버에서 한 번에 받는 수
const MAX_COUNT = 8; // 한 번에 이어서 만드는 장수의 상한
// 마지막으로 편집에 쓴 모델·지시문 — 다음에 화면을 열 때 되살린다
const MODEL_STORAGE_KEY = "flayai-edit-model";
const PROMPT_STORAGE_KEY = "flayai-edit-prompt"; // 바꿀 것 — 끈 항목까지 입력한 그대로
const KEEP_STORAGE_KEY = "flayai-edit-keep"; // 지킬 것 — 끈 항목까지 입력한 그대로
const SMALL_SOURCE = 1_000_000; // 원본의 화소 수가 이보다 작으면 강조해 보인다(편집 크기 약 100만 화소)
const MEMO_STORAGE_KEY = "flayai-edit-memo"; // 임시 메모 — 적는 대로 브라우저에 둔다
const CROP_STORAGE_KEY = "flayai-edit-crop"; // 원본의 경계 — 쓰는지 · 비율 · 사각형의 자리와 크기
const MAX_SIDE = 2048; // 경계 안만 잘라 보낼 때 긴 변의 상한(픽셀) — 사진 합성과 같다
const THUMB_WIDTH = 320; // 복수 입력의 격자에 보이는 작은 그림의 가로(픽셀)
const MIN_CROP = 0.05; // 경계 사각형 가로의 하한(사진 가로 대비)
const CROP_PAD = 0.5; // "사진 밖까지"를 켰을 때 경계가 사진 밖으로 나갈 수 있는 한도(사진 가로·세로 대비) — 사진 합성과 같다
const CROP_SNAP = 0.015; // 경계의 변이 사진 가장자리에서 이 안(사진 대비 비율)이면 가장자리에 붙인다
// 경계가 사진 밖으로 나가 있으면 지시문 끝에 붙이는 문장 — 사진 합성과 같은 문장
const FILL_MARGIN =
  "Extend the scene naturally into the blank white margins around the photo so the whole image looks like one continuous photo.";
const MARGIN_COLOR = "#ffffff"; // 사진 밖의 자리를 칠하는 색 — 화면과 모델에 보내는 그림을 같게 하려고 토큰 색 대신 쓴다
const CORNERS = [
  ["-1,-1", "left-0 top-0 cursor-nwse-resize"],
  ["1,-1", "right-0 top-0 cursor-nesw-resize"],
  ["-1,1", "bottom-0 left-0 cursor-nesw-resize"],
  ["1,1", "bottom-0 right-0 cursor-nwse-resize"],
]; // 경계 사각형 모서리 손잡이 — [가로·세로 방향(-1 = 왼쪽·위), 자리와 포인터 모양]

/**
 * 원본의 경계 — on 은 쓰는지, out 은 사진 밖까지 나갈 수 있는지, rw·rh 는 가로:세로 비율(입력한 글자 그대로),
 * cx·cy 는 사각형 가운데, w 는 사각형 가로(셋 다 사진 대비 비율이라 크기가 다른 사진에도 같은 자리에 놓인다).
 */
type Crop = {
  on: boolean;
  out: boolean;
  rw: string;
  rh: string;
  cx: number;
  cy: number;
  w: number;
};
const DEFAULT_CROP: Crop = { on: true, out: false, rw: "2", rh: "3", cx: 0.5, cy: 0.5, w: 1 };

/**
 * 기억한 경계를 이 사진 위의 사각형으로 바꾼다 — 비율을 지키며 갈 수 있는 범위(사진 안, "사진 밖까지"를 켰으면
 * 사진 둘레로 CROP_PAD 만큼 더) 안에 들어오게 줄이고 밀어 넣는다. 비율 칸이 비었거나 0 이면 2:3 으로 본다.
 * @param crop 기억한 경계
 * @param size 사진 크기 [가로, 세로](픽셀)
 * @returns 사각형 [왼쪽, 위, 가로, 세로](사진 픽셀 — 사진 밖은 음수이거나 사진 크기를 넘는다)
 */
function cropRect(crop: Crop, [W, H]: [number, number]): [number, number, number, number] {
  const r = Number(crop.rw) / Number(crop.rh);
  const ratio = Number.isFinite(r) && r > 0 ? Math.min(Math.max(r, 0.1), 10) : 2 / 3;
  const pad = crop.out ? CROP_PAD : 0;
  const span = 1 + 2 * pad;
  const w = Math.min(Math.max(crop.w, MIN_CROP) * W, span * W, span * H * ratio);
  const h = w / ratio;
  return [
    Math.min(Math.max(crop.cx * W - w / 2, -pad * W), (1 + pad) * W - w),
    Math.min(Math.max(crop.cy * H - h / 2, -pad * H), (1 + pad) * H - h),
    w,
    h,
  ];
}

/**
 * 사진에서 사각형 안만 잘라 PNG 파일로 만든다 — 사각형이 사진 밖으로 나간 자리는 흰색으로 두고,
 * 긴 변은 MAX_SIDE 로 줄인다.
 * @param img 화면에 떠 있는 사진
 * @param rect 잘라 낼 사각형 [왼쪽, 위, 가로, 세로](사진 픽셀)
 * @param name 사진의 파일 이름 — 확장자만 png 로 바꿔 쓴다
 * @returns 잘라 낸 사진
 */
async function cutPhoto(
  img: HTMLImageElement,
  [x, y, w, h]: [number, number, number, number],
  name: string
): Promise<File> {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = MARGIN_COLOR;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, -x * scale, -y * scale, img.naturalWidth * scale, img.naturalHeight * scale);
  }
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
  if (!ctx || !blob) throw new Error("경계 안을 잘라 내지 못했습니다");
  return new File([blob], `${name.replace(/\.[^.]+$/, "")}.png`, { type: "image/png" });
}
const MAX_PROMPT = 2000; // 서버가 받는 지시문 길이 상한(바꿀 것과 지킬 것을 합친 길이)

/** 요청마다 바꿀 수 있는 값 하나 — value 는 서버 설정의 기본값 */
type Param = { name: string; value: number; min: number; max: number; step: number };

/** 모델에 붙인 LoRA 하나 — name 은 서버 LoRA 폴더 기준 파일 이름, strength 는 세기(1 = 만든 그대로) */
type Lora = { name: string; strength: number };

/** LoRA 파일 이름을 화면에 적을 이름으로 — 확장자를 뗀다. */
const loraLabel = (name: string) => name.replace(/\.safetensors$/, "");

/**
 * 서버 LoRA 폴더에 있는 파일 하나 — tag 는 기능을 한 단어로 적은 이름(없으면 빈 문자열), note 는 용도,
 * models 는 쓸 수 있는 모델 이름(null = 가리지 않음), strength 는 붙일 때의 세기
 */
type LoraFile = {
  name: string;
  tag: string;
  note: string;
  models: string[] | null;
  strength: number;
};

/**
 * 고를 수 있는 편집 모델 — ready 는 서버에 모델 파일이 모두 있는지,
 * lora 는 설정에 고정된 LoRA 파일(없으면 빈 문자열), loras 는 화면에서 붙인 LoRA
 */
type Model = {
  name: string;
  label: string;
  note: string;
  ready: boolean;
  params: Param[];
  lora: string;
  loras: Lora[];
};

/** 제목을 붙여 저장한 지시문 — 바꿀 것과 지킬 것 중 한쪽은 비어 있어도 된다 */
type SavedPrompt = { title: string; change: string; keep: string };

/**
 * 복수 입력의 원본 한 장 — id 는 칸의 키, thumb 은 격자에 보이는 작은 그림의 주소(만드는 중이거나 못 만들면 빈 문자열),
 * state 는 이번 편집에서의 진행(빈 문자열 = 아직, running = 도는 중, done = 끝남)
 */
type Source = { id: number; file: File; thumb: string; state: "" | "running" | "done" };

/**
 * 사진을 격자에 보일 작은 그림으로 줄인다 — 큰 원본을 그대로 작게 보이면, 화면의 다른 곳이 바뀌어 다시 그릴 때마다
 * 브라우저가 원본들을 통째로 다시 풀어(장당 0.1초 안팎) 체크박스 하나를 눌러도 화면이 멈춘다.
 * @param file 원본 사진
 * @returns 줄인 그림(PNG)의 object URL
 */
async function makeThumb(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file, {
    resizeWidth: THUMB_WIDTH,
    resizeQuality: "medium",
  });
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done));
  if (!blob) throw new Error("작은 그림을 만들지 못했습니다");
  return URL.createObjectURL(blob);
}

/** 편집 결과 하나 — 어떤 모델·지시문·값으로 만들었는지와 걸린 시간을 함께 둔다 */
type Result = {
  id: number;
  batch: number; // 한 번의 요청으로 함께 만든 결과끼리 같은 값
  file: string; // 서버가 저장 폴더에 쓴 파일 이름 — 원본이름_s시드.png
  favorite: boolean; // 서버의 favorite 폴더로 옮겼는지
  image: string;
  width: number;
  height: number;
  seconds: number;
  stages: [string, number][];
  model: string;
  settings: string; // 쓴 값 요약(단계 수·시드 등)
  prompt: string;
};

/**
 * 서버에 저장된 결과를 이 화면의 결과로 바꾼다 — 그림은 서버 주소로 보이고, 단계별 시간은 남아 있지 않다.
 * @param r 서버의 결과
 * @param id 이 화면에서 줄 번호
 * @returns 화면의 결과(같은 요청으로 묶이는 결과는 없다)
 */
const fromStored = (r: StoredResult, id: number): Result => ({
  id,
  batch: -id, // 편집할 때 주는 묶음 번호(양수)와 겹치지 않게 한다
  file: r.file,
  favorite: r.favorite,
  image: resultUrl(r.file),
  width: r.width ?? 0,
  height: r.height ?? 0,
  seconds: r.seconds ?? 0,
  stages: [],
  model: r.label ?? r.model ?? "",
  settings: [
    ...Object.entries(r.options ?? {}).map(
      ([name, value]) => `${PARAM_TEXT[name]?.label ?? name} ${value}`
    ),
    `시드 ${r.seed}`,
    ...(r.loras ?? []).map((l) => `LoRA ${loraLabel(l.name)} ${l.strength}`),
  ].join(" · "),
  prompt: [r.change, r.keep].filter(Boolean).join(" "),
});

const SMALL_BUTTON =
  "rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform disabled:cursor-not-allowed disabled:opacity-40";
// 도움말 표시(?) — 누르면 그 자리의 설명을 펴고 접는다
const HELP_MARK =
  "inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border text-xs text-muted-foreground aria-expanded:border-primary aria-expanded:text-primary";
const FIELD =
  "rounded-full border border-border bg-card text-sm outline-none focus:border-primary disabled:opacity-40";
const PHOTO = "w-full object-contain max-h-[70vh] landscape:lg:max-h-[calc(100vh-17rem)]";
const PROMPT_BOX =
  "w-full resize-y rounded-[18px] border border-border bg-card px-4 py-3 text-sm outline-none focus:border-primary";
const TIDYING = "정리하는 중"; // 결과를 받은 뒤 서버가 뒷정리를 마칠 때까지의 단계 이름

/**
 * 편집 엔진이 켜져 있는지 서버에 묻는다. 묻지 못하면 꺼진 것으로 본다.
 * @returns 켜져 있으면 true
 */
async function fetchEngineOn(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/api/photo/edit/engine`);
    return res.ok && ((await res.json()) as { on: boolean }).on;
  } catch {
    return false;
  }
}

/**
 * 지시 편집 — 사진과 지시문을 넣으면 편집 모델이 그 지시대로 새 사진을 그린다.
 * 모델을 고르면 그 모델에서 바꿀 수 있는 값(단계 수 등)이 아래의 접히는 칸에 나오고, 지시문 칸은 늘 아래쪽에 붙어 있다.
 * 모델마다 LoRA(본체에 덧붙이는 작은 보정 가중치 파일)를 서버의 LoRA 폴더에서 골라 붙이고, 세기를 고치고, 뗀다.
 * 서버 설정에 용도를 적어 둔 LoRA 는 이름 옆·아래에 용도가 나오고, 그 LoRA 를 쓸 수 있는 모델에서만 고를 수 있다.
 * 붙여 둔 LoRA 는 서버가 모델별로 기억해 그 모델로 편집할 때마다 적용한다.
 * 지시문은 "바꿀 것"과 "지킬 것"의 정해 둔 항목을 체크박스로 켜고 끄고(바꿀 것은 바꿀 내용만 적는다), 각각 끝의 칸에
 * 자유롭게 더 적는다. 요청할 때 켠 것만 모아 바꿀 것 · 지킬 것 순서로 합쳐 보낸다.
 * 자주 쓰는 지시문은 제목을 붙여 서버에 저장해 두고 "저장한 지시문" 창에서 불러온다.
 * 같은 창의 "한글로 쓰기" 탭은 한글로 적은 것을 서버의 번역 모델로 영문 지시문으로 옮겨 저장하고,
 * "임시 메모" 탭에는 다듬는 중인 지시문을 자유롭게 적어 둔다(브라우저에 보관).
 * 편집은 수십 초에서 수 분이 걸려, 그동안 결과 자리에 그리는 도중의 모습과 지금 단계를 보여 주고 중지할 수 있다.
 * 장수를 2 이상으로 두면 같은 설정으로 한 장씩 이어서 만들고(시드를 적었으면 1씩 올린다) 나오는 대로 결과에 보여 준다.
 * "복수 입력"을 켜면 원본 여러 장을 올려(원본 자리에 격자로 보인다) 같은 지시로 올린 순서대로 한 장씩 이어서 편집한다
 * — 경계는 쓰지 않고 사진 전체를 보낸다.
 * 도는 중이 아닐 때 결과 위에서 휠을 굴리면 보이는 결과와 같은 요청으로 만든 결과를 이전·다음으로 넘겨 본다.
 * 편집 엔진은 첫 편집 때 켜져 편집이 끝나도 켜져 있고(다음 편집이 바로 시작), 왼쪽 칸 아래의 버튼으로 끈다.
 * 결과는 서버가 만든 정보·원본 사진과 함께 저장 폴더에 자동 저장한다. 마음에 안 드는 결과는 x 로 지우고(파일도 지운다),
 * 만든 결과는 오른쪽 목록에 쌓이고 누르면 결과 자리에 보이며, 결과를 원본 자리로 옮겨 그 위에 이어서 편집할 수 있다.
 * "갤러리"는 저장 폴더의 결과를 전부 보여 주는 팝업 창을 열고, 거기서 고른 결과의 설정(원본 사진·모델·값·시드·LoRA·
 * 지시문)을 이 화면에 채워 다시 만들 수 있다 — 올려 둔 사진이 있으면 바꿀지 먼저 묻는다.
 * 결과가 생기거나 지워지거나 favorite 로 옮겨지면 다른 창에 알리고, 다른 창이 알린 지우기·favorite 이동을 반영한다.
 */
export default function PhotoEditPage() {
  const router = useRouter();
  const [models, setModels] = useState<Model[] | null>(null);
  const [saveDir, setSaveDir] = useState(""); // 서버가 결과를 자동 저장하는 폴더
  const [loraDir, setLoraDir] = useState(""); // 서버에서 LoRA 파일을 넣는 폴더
  const [loraFiles, setLoraFiles] = useState<LoraFile[]>([]); // 서버 LoRA 폴더에 있는 파일
  const [loraStrength, setLoraStrength] = useState([0, 2, 0.05]); // LoRA 세기의 [최소, 최대, 간격]
  const [paramsOpen, setParamsOpen] = useState(false); // 바꿀 수 있는 값 칸을 펴 두었는지 — 처음에는 접혀 있다
  const [loraOpen, setLoraOpen] = useState(false); // LoRA 칸을 펴 두었는지 — 처음에는 접혀 있다
  // LoRA 칸에서 펴 둔 설명 — LoRA 의 이름(붙인 것은 그 용도, 기본은 뗄 수 없다는 안내) 또는 "folder"(LoRA 넣는 법), 없으면 null
  const [loraHelp, setLoraHelp] = useState<string | null>(null);
  const [infoOpen, setInfoOpen] = useState(false); // 결과 아래의 설명을 펴 두었는지 — 처음에는 가려 둔다
  const [engineOn, setEngineOn] = useState(false); // 편집 엔진이 켜져 있는지(GPU 메모리를 쥐고 있다)
  const [model, setModel] = useState("");
  // 모델 이름 -> 값 이름 -> 입력한 값. 빈칸이면 서버 기본값을 쓴다
  const [tweaks, setTweaks] = useState<Record<string, Record<string, string>>>({});
  const [seed, setSeed] = useState(""); // 빈칸이면 무작위
  const [count, setCount] = useState("1"); // 한 번에 만들 장수
  const [file, setFile] = useState<File | null>(null);
  const [srcUrl, setSrcUrl] = useState("");
  const [srcSize, setSrcSize] = useState<[number, number] | null>(null); // 원본 크기 [가로, 세로](픽셀)
  const [crop, setCrop] = useState<Crop>(DEFAULT_CROP); // 원본의 경계 — 브라우저가 기억한다
  // 지금 사진은 경계 없이 전체를 쓴다 — 이미 잘라 보낸 원본이나 결과를 다시 올렸을 때
  const [whole, setWhole] = useState(false);
  const [multi, setMulti] = useState(false); // 복수 입력 — 원본 여러 장을 같은 지시로 차례로 편집한다
  const [sources, setSources] = useState<Source[]>([]); // 복수 입력의 원본들(올린 순서)
  const [changeForm, setChangeForm] = useState(() => parseChange("")); // 지시문 중 바꿀 것
  const [keepForm, setKeepForm] = useState(() => parseKeep("")); // 지시문 중 지킬 것 — 비면 바꿀 것만 보낸다
  const [saved, setSaved] = useState<SavedPrompt[]>([]); // 제목을 붙여 저장한 지시문(서버 보관)
  const [usedChanges, setUsedChanges] = useState<string[]>([]); // 이전에 결과를 만들 때 쓴 지시문(바꿀 것) — 최근 것부터
  const [libraryOpen, setLibraryOpen] = useState(false); // 저장한 지시문 창이 열려 있는지
  const [saveTitle, setSaveTitle] = useState(""); // 저장할 때 붙일 제목
  // 창에서 고치는 중인 저장 지시문 — origin 은 고치기 전 제목(목록에서 그 항목을 찾는 데 쓴다)
  const [editing, setEditing] = useState<{
    origin: string;
    title: string;
    change: ChangeForm;
    keep: KeepForm;
  } | null>(null);
  const [libraryTab, setLibraryTab] = useState<"saved" | "translate" | "memo">("saved"); // 창에서 보는 탭
  const [koChange, setKoChange] = useState(""); // 한글로 적은 바꿀 것
  const [koKeep, setKoKeep] = useState(""); // 한글로 적은 지킬 것
  const [enChange, setEnChange] = useState(""); // 영문으로 옮긴 바꿀 것(고칠 수 있다)
  const [enKeep, setEnKeep] = useState(""); // 영문으로 옮긴 지킬 것(고칠 수 있다)
  const [translating, setTranslating] = useState(false); // 번역이 도는 중인지
  const [memo, setMemo] = useState(""); // 임시 메모 — 다듬는 중인 지시문을 적어 두는 곳
  const [results, setResults] = useState<Result[]>([]); // 오래된 것부터 — 목록은 뒤집어 보인다
  const [more, setMore] = useState(true); // 서버에 더 오래된 결과가 남았는지
  const loadingOlder = useRef(false); // 더 오래된 결과를 받는 중인지 — 겹쳐 받지 않게 한다
  const listEnd = useRef<HTMLDivElement>(null); // 만든 결과 목록의 끝 — 보이면 더 받는다
  // 가운데에 보이는 결과 — 새로 만들면 그것, 만든 결과 목록에서 누르면 그것
  const [shownId, setShownId] = useState<number | null>(null);
  const [running, setRunning] = useState(false); // 편집이 도는 중인지
  const [stage, setStage] = useState(""); // 지금 단계
  const [turn, setTurn] = useState(""); // 여러 장을 만들 때 지금 몇 번째인지("2/4") — 한 장이면 빈 문자열
  const [elapsed, setElapsed] = useState(0); // 편집을 시작한 뒤 지난 시간(초) — 여러 장이면 첫 장부터
  const [preview, setPreview] = useState(""); // 그리는 도중의 모습(data URL) — 도는 동안만 있다
  const [error, setError] = useState("");
  const aborter = useRef<AbortController | null>(null);
  const nextId = useRef(1);
  const nextSource = useRef(1); // 복수 입력의 원본에 줄 다음 번호
  const fileRef = useRef<HTMLInputElement>(null);
  const srcImg = useRef<HTMLImageElement>(null); // 원본 그림 — 경계 안을 잘라 낼 때 쓴다
  // 경계를 끄는 중 — 누른 자리 · 그때의 사각형 · 화면 1px 의 사진 픽셀 수 · 잡은 모서리(없으면 옮기기) · 마지막 값
  const cropDrag = useRef<{
    px: number;
    py: number;
    rect: [number, number, number, number];
    k: number;
    corner: number[] | null;
    last: Crop | null;
  } | null>(null);
  const resultBox = useRef<HTMLDivElement>(null); // 결과 그림 자리 — 휠로 결과를 넘긴다
  const wheeledAt = useRef(0); // 휠로 마지막에 결과를 넘긴 때

  const shown = results.find((r) => r.id === shownId) ?? null;
  const cropping = crop.on && !whole; // 이 사진에 경계를 쓰는지
  const rect = cropping && srcSize ? cropRect(crop, srcSize) : null; // 경계 사각형(사진 픽셀)
  const pad = cropping && crop.out ? CROP_PAD : 0; // 원본 칸이 사진 둘레에 보이는 빈 자리(사진 대비)
  // 경계가 사진 밖으로 나가 있는지 — 그 자리는 흰색으로 보내고 지시문에 이어 그리라는 문장을 붙인다
  const padded =
    !!rect &&
    !!srcSize &&
    (rect[0] < -0.5 ||
      rect[1] < -0.5 ||
      rect[0] + rect[2] > srcSize[0] + 0.5 ||
      rect[1] + rect[3] > srcSize[1] + 0.5);
  // 모델에 보내는 화소 수 — 경계가 있으면 그 안만
  const srcArea = rect ? rect[2] * rect[3] : srcSize ? srcSize[0] * srcSize[1] : 0;
  const picked = models?.find((m) => m.name === model) ?? null;
  const change = changeText(changeForm); // 켠 항목과 자유 문장을 모은 지시문
  // 지시문 칸마다 고를 수 있는 이전 내용 — 화면이 붙인 여백 문장은 뺀다
  const usedByField = useMemo(() => usedValues(usedChanges, [FILL_MARGIN]), [usedChanges]);
  const keep = keepText(keepForm);
  // 적용 중인 LoRA 를 기능 이름으로 — 설정에 고정된 것은 "기본", 붙인 것은 한 단어 이름(없으면 파일 이름)
  const appliedLoras = picked
    ? [
        ...(picked.lora ? ["기본"] : []),
        ...picked.loras.map(
          (l) =>
            loraFiles.find((f) => f.name === l.name)?.tag ||
            loraLabel(l.name).replace(/^.*[\\/]/, "")
        ),
      ]
    : [];
  // 고른 모델에 더 붙일 수 있는 LoRA 파일 — 이미 붙은 것과 다른 모델용은 뺀다
  const addableLoras = picked
    ? loraFiles.filter(
        (f) =>
          f.name !== picked.lora &&
          !picked.loras.some((l) => l.name === f.name) &&
          (f.models?.includes(picked.name) ?? true)
      )
    : [];
  // 붙은 것도 붙일 것도 없는 모델은 LoRA 칸을 펴지 않고 "없음" 만 보인다
  const noLora = appliedLoras.length === 0 && addableLoras.length === 0;
  // 기본값에서 바꾼 값의 수(시드 포함)
  const tweaked = [...Object.values(tweaks[model] ?? {}), seed].filter((v) => v.trim()).length;

  /**
   * 서버에 저장된 지시 편집 결과 중 목록의 가장 오래된 것 다음부터 RESULT_PAGE 개를 받아 목록에 잇는다.
   * 목록이 비어 있으면 가장 최근 것부터 받는다. 받지 못하면 알리고 더 받지 않는다.
   */
  async function loadOlder() {
    if (loadingOlder.current || !more) return;
    loadingOlder.current = true;
    try {
      const query = new URLSearchParams({ limit: String(RESULT_PAGE), origin: "edit" });
      if (results[0]) query.set("after", results[0].file);
      const res = await fetch(`${API_BASE}/api/photo/edit/results?${query}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = (await res.json()) as { results: StoredResult[]; more: boolean };
      const older = j.results.map((r) => fromStored(r, nextId.current++)).reverse();
      // 받는 사이에 만든 결과와 겹치는 것은 뺀다
      setResults((list) => [...older.filter((o) => !list.some((x) => x.file === o.file)), ...list]);
      setMore(j.more);
    } catch (e) {
      setMore(false);
      setError(`만든 결과를 받지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      loadingOlder.current = false;
    }
  }
  const onListEnd = useEffectEvent(() => void loadOlder());

  // 사진 합성 화면에서 넘겨받은 결과를 화면이 뜰 때 채운다
  const redoOnOpen = useEffectEvent((item: StoredResult, list: Model[]) => void redo(item, list));

  // 다른 창(갤러리·다른 탭)이 알린 지우기·favorite 이동을 이 화면의 결과에 반영한다 — 새 결과 알림은 넘긴다
  const onGalleryMessage = useEffectEvent((msg: GalleryMessage) => {
    if (msg.type === "deleted") {
      const rest = results.filter((x) => x.file !== msg.file);
      if (rest.length === results.length) return;
      setResults(rest);
      if (shown?.file === msg.file) setShownId(rest[rest.length - 1]?.id ?? null);
    } else if (msg.type === "favorite")
      setResults((list) => list.map((x) => (x.file === msg.file ? { ...x, favorite: msg.on } : x)));
  });

  // 모델 목록 — 마지막에 쓴 모델을 고르고, 없거나 파일이 없으면 준비된 첫 모델을 고른다.
  // 지시문 칸도 마지막에 쓴 그대로(끈 항목까지) 되살린다(마운트 후 — SSR 하이드레이션 불일치 방지)
  useEffect(() => {
    // 사진 합성 화면에서 넘겨받은 결과 —새로 고침 때 다시 채워지지 않게 읽자마자 지운다
    const redoText = window.sessionStorage.getItem(EDIT_REDO_KEY);
    window.sessionStorage.removeItem(EDIT_REDO_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setChangeForm(restoreChange(window.localStorage.getItem(PROMPT_STORAGE_KEY) ?? ""));
    // 처음 쓰는 브라우저에서는 배경을 바꿀 때만 쓰는 조명 항목, 화면을 넓힐 때만 쓰는 항목, 선명하게 항목을 빼고 모두 켜 둔다
    const lastKeep = window.localStorage.getItem(KEEP_STORAGE_KEY);
    setKeepForm(
      lastKeep === null
        ? { on: KEEP_ITEMS.map((_, i) => i !== LIGHTING && i !== WIDE && i !== SHARP) }
        : restoreKeep(lastKeep)
    );
    setMemo(window.localStorage.getItem(MEMO_STORAGE_KEY) ?? "");
    try {
      const last = JSON.parse(window.localStorage.getItem(CROP_STORAGE_KEY) ?? "null");
      if (last && typeof last === "object") setCrop({ ...DEFAULT_CROP, ...last });
    } catch {
      // 읽지 못하면 처음 값으로 둔다
    }
    fetch(`${API_BASE}/api/photo/edit/models`)
      .then((r) => r.json())
      .then(
        (j: {
          models: Model[];
          save_dir: string;
          lora_dir: string;
          lora_files: LoraFile[];
          lora_strength: number[];
        }) => {
          setModels(j.models);
          setSaveDir(j.save_dir);
          setLoraDir(j.lora_dir);
          setLoraFiles(j.lora_files);
          setLoraStrength(j.lora_strength);
          const last = window.localStorage.getItem(MODEL_STORAGE_KEY);
          const usable = j.models.filter((m) => m.ready);
          setModel((usable.find((m) => m.name === last) ?? usable[0] ?? j.models[0])?.name ?? "");
          if (redoText) redoOnOpen(JSON.parse(redoText) as StoredResult, j.models);
        }
      )
      .catch(() => setError("모델 목록을 가져오지 못했습니다(API 서버 확인)"));
    void fetchEngineOn().then(setEngineOn);
    onListEnd(); // 만든 결과 목록의 첫 묶음
    fetch(`${API_BASE}/api/photo/edit/prompts`)
      .then((r) => r.json())
      .then((j: { prompts: SavedPrompt[] }) => setSaved(j.prompts))
      .catch(() => {});
    fetch(`${API_BASE}/api/photo/edit/used`)
      .then((r) => r.json())
      .then((j: { changes: string[] }) => setUsedChanges(j.changes))
      .catch(() => {});
  }, []);

  // 만든 결과 목록의 끝이 보이면 더 오래된 결과를 받는다 — 받은 뒤에도 끝이 보이면 이어서 받게 결과가 바뀔 때마다 다시 건다
  useEffect(() => {
    const end = listEnd.current;
    if (!end || !more) return;
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) onListEnd();
    });
    seen.observe(end);
    return () => seen.disconnect();
  }, [more, results]);

  // 도는 동안 지난 시간을 센다
  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(id);
  }, [running]);

  // 결과 위의 휠 — 보이는 결과와 같은 요청으로 만든 결과끼리 이전·다음으로 넘긴다(휠 위 = 더 최근,
  // 오른쪽 목록의 순서와 같다).
  // 그쪽에 넘길 결과가 없으면 화면이 그대로 스크롤된다. 넘길 때는 화면 스크롤을 막아야 해서
  // (React 의 onWheel 로는 막지 못한다) 직접 건다
  useEffect(() => {
    const box = resultBox.current;
    if (!box || running) return;
    const onWheel = (e: WheelEvent) => {
      const batch = results.find((r) => r.id === shownId)?.batch;
      const group = results.filter((r) => r.batch === batch);
      const at = group.findIndex((r) => r.id === shownId);
      const next = group[at + (e.deltaY > 0 ? -1 : 1)];
      if (!next) return;
      e.preventDefault();
      if (e.timeStamp - wheeledAt.current < WHEEL_GAP_MS) return;
      wheeledAt.current = e.timeStamp;
      setShownId(next.id);
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, [results, shownId, running, srcUrl, multi]);

  // 저장한 지시문 창은 Esc 로 닫는다 — 지시문을 고치는 창이 떠 있으면 그 창만 닫는다
  useEffect(() => {
    if (!libraryOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (editing) {
        setEditing(null);
        return;
      }
      setLibraryOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [libraryOpen, editing]);

  /**
   * 원본 사진을 바꾼다.
   * @param f 새 사진(없으면 그대로 둔다)
   * @param cut 이미 잘라 보낸 원본이나 결과인지 — 그러면 이 사진에는 경계를 쓰지 않는다
   */
  const onPick = useCallback((f: File | null, cut = false) => {
    if (!f) return;
    setMulti(false); // 한 장을 올리는 길(이어서 편집·다시 만들기 포함)은 복수 입력을 끈다
    setFile(f);
    setWhole(cut);
    setSrcUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return URL.createObjectURL(f);
    });
    setSrcSize(null);
    setError("");
  }, []);

  /**
   * 복수 입력의 원본 목록 끝에 사진들을 더한다 — 격자에 보일 작은 그림은 한 장씩 차례로 만들어 채운다(큰 사진 여러 장을
   * 한꺼번에 풀면 메모리를 많이 쓴다). 작은 그림을 못 만든 사진은 이름만 보이고 편집에는 그대로 쓴다.
   * @param files 더할 사진들
   */
  function addSources(files: File[]) {
    const added = files.map((f): Source => ({
      id: nextSource.current++,
      file: f,
      thumb: "",
      state: "",
    }));
    setSources((list) => [...list, ...added]);
    setError("");
    void (async () => {
      for (const a of added) {
        const thumb = await makeThumb(a.file).catch(() => "");
        if (thumb) setSources((list) => list.map((x) => (x.id === a.id ? { ...x, thumb } : x)));
      }
    })();
  }

  /**
   * 복수 입력의 원본 목록에서 사진을 뺀다.
   * @param id 뺄 사진의 번호 — 주지 않으면 전부 비운다
   */
  function dropSources(id?: number) {
    for (const x of sources) if (x.thumb && (!id || x.id === id)) URL.revokeObjectURL(x.thumb);
    setSources(id ? sources.filter((x) => x.id !== id) : []);
  }

  // 끌어다 놓거나 붙여 넣은 사진 — 복수 입력이면 전부 목록에 더하고, 아니면 첫 장을 원본으로 쓴다
  const { dragOver, dragReject, dropProps } = useImageDropPaste((f, all) =>
    multi ? addSources(all) : onPick(f)
  );

  /**
   * 경계를 바꾸고 브라우저에 기억한다.
   * @param next 새 경계
   */
  function storeCrop(next: Crop) {
    setCrop(next);
    window.localStorage.setItem(CROP_STORAGE_KEY, JSON.stringify(next));
  }

  /**
   * 고른 모델로 편집을 장수만큼 한 장씩 이어 돌려 진행을 화면에 반영하고, 나오는 대로 결과를 목록에 더해
   * 보여 준다. 시드를 적었으면 장마다 1씩 올려 서로 다른 결과가 나오게 한다. 실패하거나 중지하면 남은 장은
   * 만들지 않는다.
   */
  async function run() {
    const m = picked;
    // 편집할 사진들 — 복수 입력이면 올린 순서대로 전부, 아니면 올려 둔 한 장
    const photos = multi ? sources.map((s) => s.file) : file ? [file] : [];
    const ids = sources.map((s) => s.id); // 복수 입력에서 진행을 표시할 칸
    if (photos.length === 0 || (!change && !keep) || !m?.ready || running) return;
    // 복수 입력은 경계를 쓰지 않아 여백 문장도 붙이지 않는다
    const asked = !multi && padded ? [change, FILL_MARGIN].filter(Boolean).join("\n") : change;
    // 서버가 바꿀 것 · 지킬 것 순서로 합쳐 모델에 넘긴다 — 여기서는 길이 확인과 결과 표시에 쓴다
    const text = [asked, keep].filter(Boolean).join(" ");
    if (text.length > MAX_PROMPT) {
      setError(`바꿀 것과 지킬 것을 합쳐 ${MAX_PROMPT}자를 넘습니다(지금 ${text.length}자)`);
      return;
    }
    window.localStorage.setItem(MODEL_STORAGE_KEY, m.name);
    window.localStorage.setItem(PROMPT_STORAGE_KEY, storeForm(changeForm));
    window.localStorage.setItem(KEEP_STORAGE_KEY, storeForm(keepForm));
    const total = Math.min(Math.max(Math.floor(Number(count)) || 1, 1), MAX_COUNT);
    // 이 모델에 입력해 둔 값만 보낸다 — 빈칸은 서버 기본값
    const typedParams: [string, string][] = [];
    const used: string[] = [];
    for (const p of m.params) {
      const typed = tweaks[m.name]?.[p.name]?.trim() ?? "";
      if (typed) typedParams.push([p.name, typed]);
      used.push(`${PARAM_TEXT[p.name]?.label ?? p.name} ${typed || p.value}`);
    }
    // 붙여 둔 LoRA 는 서버가 적용한다 — 여기서는 결과에 적어 둘 요약만 만든다
    for (const l of m.loras) used.push(`LoRA ${loraLabel(l.name)} ${l.strength}`);
    const controller = new AbortController();
    aborter.current = controller;
    setError("");
    setElapsed(0);
    setPreview("");
    setRunning(true);
    setSources((list) => list.map((s) => ({ ...s, state: "" })));
    const batch = nextId.current; // 이번 요청의 묶음 — 첫 결과가 받을 번호
    let failed = false;
    try {
      let sent = photos[0];
      // 사진마다 장수만큼 — 한 줄로 이어 센다
      for (let k = 0; k < photos.length * total && !failed; k++) {
        const n = Math.floor(k / total); // 몇 번째 사진인지
        const i = k % total; // 그 사진의 몇 번째 장인지
        if (i === 0) {
          // 한 장일 때 경계가 있으면 그 안만 잘라 보낸다 — 복수 입력은 사진 전체를 보낸다
          sent =
            !multi && rect && srcImg.current
              ? await cutPhoto(srcImg.current, rect, photos[n].name)
              : photos[n];
          // 복수 입력의 격자 — 앞 사진은 끝났고 이 사진을 시작한다
          if (multi)
            setSources((list) =>
              list.map((s) =>
                s.id === ids[n]
                  ? { ...s, state: "running" }
                  : s.id === ids[n - 1]
                    ? { ...s, state: "done" }
                    : s
              )
            );
        }
        const form = new FormData();
        form.append("file", sent);
        form.append("prompt", asked);
        form.append("keep", keep);
        form.append("model", m.name);
        if (seed.trim()) form.append("seed", String(Number(seed) + i));
        for (const [name, typed] of typedParams) form.append(name, typed);
        setTurn(
          [
            photos.length > 1 ? `사진 ${n + 1}/${photos.length}` : "",
            total > 1 ? `${i + 1}/${total}` : "",
          ]
            .filter(Boolean)
            .join(" · ")
        );
        setStage("요청하는 중");
        await runEdit(
          form,
          (ev) => {
            if (ev.type === "stage") setStage(ev.label);
            else if (ev.type === "progress") setStage(`그리는 중 ${ev.value}/${ev.max}`);
            else if (ev.type === "preview") setPreview(ev.image);
            else if (ev.type === "error") {
              setError(ev.message);
              failed = true;
            } else {
              const id = nextId.current++;
              const { image, file, width, height, seconds, stages } = ev;
              const made = {
                id,
                batch,
                file,
                favorite: false,
                image,
                width,
                height,
                seconds,
                stages,
                model: m.label,
                settings: [...used, `시드 ${ev.seed}`].join(" · "),
                prompt: text,
              };
              // 그림을 통째로 들고 있는 것은 방금 만든 결과 하나뿐이게, 앞서 만든 것은 서버 주소로 바꾼다
              setResults((list) => [
                ...list.map((r) =>
                  r.image.startsWith("data:") ? { ...r, image: resultUrl(r.file) } : r
                ),
                made,
              ]);
              setShownId(id);
              if (change) setUsedChanges((list) => [change, ...list]);
              notifyGallery({ type: "added", file });
              // 서버가 뒷정리를 마칠 때까지 미리보기를 치워 결과가 바로 보이게 한다
              setPreview("");
              setStage(TIDYING);
            }
          },
          controller.signal
        );
      }
      // 끝까지 갔으면 마지막 사진도 끝난 것으로 표시한다
      if (!failed)
        setSources((list) =>
          list.map((s) => (s.state === "running" ? { ...s, state: "done" } : s))
        );
    } catch (e) {
      setError(
        controller.signal.aborted ? "중지했습니다" : e instanceof Error ? e.message : String(e)
      );
    } finally {
      setRunning(false);
      setPreview("");
      // 실패·중지로 끝내지 못한 사진은 아직인 것으로 되돌린다
      setSources((list) => list.map((s) => (s.state === "running" ? { ...s, state: "" } : s)));
      // 끝까지 갔으면 엔진이 켜져 있고, 실패·중지면 서버가 꺼 둔다
      setEngineOn(await fetchEngineOn());
    }
  }

  /**
   * 지시문 칸에서 Ctrl+Enter 를 누르면 편집을 시작한다.
   * @param e 키 이벤트
   */
  function onPromptKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void run();
  }

  /** 편집 엔진을 꺼서 GPU 메모리를 돌려준다 — 다음 편집 때 다시 켜진다. */
  async function stopEngine() {
    try {
      const res = await fetch(`${API_BASE}/api/photo/edit/engine`, { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setEngineOn(false);
    } catch (e) {
      setError(`엔진을 끄지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * 모델 하나에 붙일 LoRA 목록을 서버에 통째로 바꿔 쓰고 화면에 반영한다(다음 편집부터 적용).
   * @param name 모델 이름
   * @param next 새 목록 전체(빈 목록이면 모두 뗀다)
   */
  async function storeLoras(name: string, next: Lora[]) {
    try {
      const res = await fetch(`${API_BASE}/api/photo/edit/loras/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loras: next }),
      });
      const j = (await res.json()) as { loras: Lora[]; detail?: unknown };
      if (!res.ok) throw new Error(typeof j.detail === "string" ? j.detail : `HTTP ${res.status}`);
      setModels(
        (list) => list && list.map((m) => (m.name === name ? { ...m, loras: j.loras } : m))
      );
      setError("");
    } catch (e) {
      setError(`LoRA 를 바꾸지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * 저장한 지시문 목록을 서버에 통째로 바꿔 쓰고 화면에 반영한다.
   * @param next 새 목록 전체
   * @returns 저장했으면 true
   */
  async function storePrompts(next: SavedPrompt[]): Promise<boolean> {
    try {
      const res = await fetch(`${API_BASE}/api/photo/edit/prompts`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompts: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSaved(((await res.json()) as { prompts: SavedPrompt[] }).prompts);
      setError("");
      return true;
    } catch (e) {
      setError(`지시문을 저장하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  /**
   * 지시문을 적어 둔 제목으로 저장한다 — 같은 제목이 있으면 물어본 뒤 그 자리에 덮어쓴다.
   * @param changeText 바꿀 것
   * @param keepText 지킬 것
   * @returns 저장했으면 true(제목·내용이 비었거나 덮어쓰기를 거절하면 false)
   */
  async function savePrompt(changeText: string, keepText: string): Promise<boolean> {
    const item = { title: saveTitle.trim(), change: changeText.trim(), keep: keepText.trim() };
    if (!item.title || (!item.change && !item.keep)) return false;
    const exists = saved.some((p) => p.title === item.title);
    if (exists && !window.confirm(`"${item.title}" 에 덮어쓸까요?`)) return false;
    await storePrompts(
      exists ? saved.map((p) => (p.title === item.title ? item : p)) : [...saved, item]
    );
    setSaveTitle("");
    return true;
  }

  /** 한글로 적은 바꿀 것·지킬 것을 서버의 번역 모델로 영문 지시문으로 옮긴다. */
  async function translateNotes() {
    if (translating || (!koChange.trim() && !koKeep.trim())) return;
    setTranslating(true);
    setError("");
    try {
      const res = await fetch(`${API_BASE}/api/photo/edit/translate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ change: koChange, keep: koKeep }),
      });
      const j = (await res.json()) as { change: string; keep: string; detail?: string };
      if (!res.ok) throw new Error(j.detail ?? `HTTP ${res.status}`);
      setEnChange(j.change);
      setEnKeep(j.keep);
    } catch (e) {
      setError(`번역하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setTranslating(false);
    }
  }

  /**
   * 저장해 둔 지시문 하나를 지금 두 칸의 내용으로 덮어쓴다(제목과 자리는 그대로).
   * @param title 덮어쓸 지시문의 제목
   */
  async function overwritePrompt(title: string) {
    const item = { title, change, keep };
    if (!item.change && !item.keep) return;
    if (!window.confirm(`"${title}" 을(를) 지금 지시문으로 덮어쓸까요?`)) return;
    await storePrompts(saved.map((p) => (p.title === title ? item : p)));
  }

  /** 창에서 고친 저장 지시문을 그 자리에 저장한다 — 바꾼 제목이 다른 지시문과 겹치면 저장하지 않는다. */
  async function saveEditing() {
    if (!editing) return;
    const item = {
      title: editing.title.trim(),
      change: changeText(editing.change),
      keep: keepText(editing.keep),
    };
    if (!item.title || (!item.change && !item.keep)) return;
    if (item.title !== editing.origin && saved.some((p) => p.title === item.title)) {
      setError(`"${item.title}" 제목의 지시문이 이미 있습니다`);
      return;
    }
    if (await storePrompts(saved.map((p) => (p.title === editing.origin ? item : p))))
      setEditing(null);
  }

  /**
   * 저장한 지시문을 두 칸에 넣고 창을 닫는다 — 저장할 때 비어 있던 쪽은 지금 칸을 그대로 둔다.
   * @param p 불러올 지시문
   */
  function loadPrompt(p: SavedPrompt) {
    const form = parsePrompt(p.change, p.keep);
    if (changeText(form.change)) setChangeForm(form.change);
    if (keepText(form.keep)) setKeepForm(form.keep);
    setLibraryOpen(false);
  }

  /** 보이는 결과를 원본 자리로 옮긴다 — 그 위에 이어서 편집한다. */
  async function continueFromResult() {
    if (!shown) return;
    const blob = await (await fetch(shown.image)).blob();
    onPick(new File([blob], shown.file, { type: "image/png" }), true);
    if (fileRef.current) fileRef.current.value = "";
  }

  /**
   * 갤러리에서 고른 결과를 만들 때의 설정을 이 화면에 채운다 — 원본 사진, 모델, 바꿀 수 있는 값, 시드, 지시문,
   * 그 모델에 붙일 LoRA. 올려 둔 사진이 있어도 묻지 않고 바꾼다(갤러리 창이 앞에 있는 동안에는 브라우저가 이 창의
   * 확인 창을 띄우지 않고 거절로 처리한다).
   * 지시문 칸의 바꿀 것은 지금 칸을 지우지 않고 그 결과의 문장과 같은 것만 켜며, 없는 문장은 추가 칸으로 더한다
   * (matchChange). 지킬 것은 그 결과에서 켠 항목대로 켜고 끈다.
   * 사진 합성으로 만든 결과(merge 나 source2 가 있다)는 이 화면을 건드리지 않고 그 항목을 sessionStorage 에 담아
   * 사진 합성 화면으로 옮겨 간다 — 그 화면이 넘겨받아 되살린다.
   * @param item 갤러리에서 고른 결과(만든 정보가 있는 것)
   * @param list 모델 목록 — 화면이 뜨자마자 부를 때는 방금 받은 목록을 준다
   */
  async function redo(item: StoredResult, list: Model[] | null = models) {
    if (item.merge || item.source2) {
      if (running) return;
      window.sessionStorage.setItem(MERGE_REDO_KEY, JSON.stringify(item));
      router.push("/studio/merge");
      return;
    }
    const m = list?.find((x) => x.name === item.model);
    if (running || !m || !item.source) {
      if (!m) setError(`이 결과를 만든 모델이 지금 설정에 없습니다: ${item.model}`);
      return;
    }
    try {
      const url = `${API_BASE}/api/photo/edit/sources/${encodeURIComponent(item.source)}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      onPick(new File([blob], item.source_name ?? item.source, { type: blob.type }), true);
    } catch (e) {
      setError(`원본 사진을 가져오지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    if (fileRef.current) fileRef.current.value = "";
    setModel(m.name);
    const values = Object.entries(item.options ?? {}).map(([k, v]) => [k, String(v)]);
    setTweaks((t) => ({ ...t, [m.name]: Object.fromEntries(values) }));
    setSeed(String(item.seed ?? ""));
    const form = parsePrompt(item.change ?? "", item.keep ?? "");
    setChangeForm((current) => matchChange(current, form.change));
    setKeepForm(form.keep);
    await storeLoras(m.name, item.loras ?? []);
  }

  // 갤러리 창의 다시 만들기 — 받았다고 답하고 이 창을 앞으로 가져와 채운다
  const onRedoMessage = useEffectEvent((e: MessageEvent<RedoMessage>) => {
    const reply: RedoReply = {
      type: REDO_REPLY,
      note: running ? "지시 편집이 도는 중이라 다시 만들기를 하지 않았습니다" : "",
    };
    (e.source as Window | null)?.postMessage(reply, e.origin);
    if (running) return;
    window.focus();
    void redo(e.data.item);
  });

  // 다른 창의 알림(GALLERY_CHANNEL)과 갤러리 창의 다시 만들기(postMessage)를 받는다
  useEffect(() => {
    const channel = new BroadcastChannel(GALLERY_CHANNEL);
    channel.onmessage = (e: MessageEvent<GalleryMessage>) => onGalleryMessage(e.data);
    const onMessage = (e: MessageEvent<RedoMessage>) => {
      if (e.origin === window.location.origin && e.data?.type === REDO_MESSAGE) onRedoMessage(e);
    };
    window.addEventListener("message", onMessage);
    return () => {
      channel.close();
      window.removeEventListener("message", onMessage);
    };
  }, []);

  /**
   * 결과 하나를 지운다 — 저장 폴더의 파일도 함께 지운다(되돌릴 수 없다).
   * @param r 지울 결과
   */
  async function remove(r: Result) {
    try {
      const url = `${API_BASE}/api/photo/edit/results/${encodeURIComponent(r.file)}`;
      const res = await fetch(url, { method: "DELETE" });
      // 404 = 파일이 이미 없다 — 화면에서만 뺀다
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      setError(`지우지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    const rest = results.filter((x) => x.id !== r.id);
    setResults(rest);
    if (shownId === r.id) setShownId(rest[rest.length - 1]?.id ?? null);
    notifyGallery({ type: "deleted", file: r.file });
  }

  /**
   * 결과를 서버의 favorite 폴더로 옮기거나, 이미 거기 있으면 저장 폴더로 되돌린다.
   * @param r 옮길 결과
   */
  async function toggleFavorite(r: Result) {
    const on = !r.favorite;
    try {
      const url = `${API_BASE}/api/photo/edit/results/${encodeURIComponent(r.file)}/favorite`;
      const res = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ on }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      setError(`옮기지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    setResults((list) => list.map((x) => (x.id === r.id ? { ...x, favorite: on } : x)));
    notifyGallery({ type: "favorite", file: r.file, on });
  }

  // 도는 편집의 단계 · 지난 시간 — 결과 자리 위에 겹쳐 보여 준다
  const badge = running && (
    <div
      role="status"
      className="pointer-events-none absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border border-border bg-background/90 px-3.5 py-1.5 text-xs text-foreground tabular-nums"
    >
      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
      {turn && `${turn} · `}
      {stage} · {elapsed}초
    </div>
  );

  /**
   * 결과 그림 귀퉁이에 놓는 작은 지우기 버튼.
   * @param r 지울 결과
   * @param small 썸네일용으로 더 작게 그릴지
   */
  const removeButton = (r: Result, small = false) => (
    <button
      onClick={() => void remove(r)}
      aria-label={`${r.model} 결과 지우기`}
      title="이 결과 지우기 — 저장된 파일도 지웁니다"
      className={`absolute flex items-center justify-center rounded-full border border-border bg-background/90 leading-none cursor-pointer active:scale-95 transition-transform ${
        small ? "right-0.5 top-0.5 h-5 w-5 text-xs" : "right-2 top-2 h-6 w-6 text-sm"
      }`}
    >
      ×
    </button>
  );

  return (
    <div className="relative flex-1 flex flex-col min-h-0" {...dropProps}>
      {dragOver && <DropOverlay reject={dragReject} />}
      <AppHeader active="edit" />

      {/* 화면 높이 안에 가둔다. 위쪽(사진·모델·원본·결과)만 스크롤하고 지시문 칸은 아래에 붙어 있다.
          가로로 넓은 화면(landscape + lg 이상)은 왼쪽 칸(설정 위, 지시문 아래) · 가운데 칸(원본·결과) ·
          오른쪽 끝의 좁은 칸(만든 결과 목록)으로 나눈다. 왼쪽 칸은 설정이 내용만큼(높이의 45% 까지, 넘으면
          그 안에서 스크롤) 차지하고 남는 높이는 모두 지시문 칸이 쓴다 */}
      <main className="flex-1 min-h-0 flex flex-col landscape:lg:grid landscape:lg:grid-cols-[400px_minmax(0,1fr)_168px] landscape:lg:grid-rows-[fit-content(45%)_minmax(0,1fr)]">
        <div className="flex-1 min-h-0 overflow-y-auto landscape:lg:contents">
          <div className="mx-auto w-full max-w-[900px] space-y-6 px-4 py-6 landscape:lg:contents">
            <div className="space-y-6 landscape:lg:col-start-1 landscape:lg:row-start-1 landscape:lg:mb-0 landscape:lg:min-h-0 landscape:lg:overflow-y-auto landscape:lg:border-r landscape:lg:border-border landscape:lg:p-6">
              <div className="space-y-2">
                {/* 제목 옆의 "복수 입력" — 켜면 사진을 여러 장 올려 같은 지시로 차례로 편집한다 */}
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold tracking-tight">사진</h2>
                  <label
                    className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground"
                    title="켜면 사진을 여러 장 올려 같은 지시로 올린 순서대로 한 장씩 편집합니다. 경계는 쓰지 않고 사진 전체를 보냅니다."
                  >
                    <input
                      type="checkbox"
                      checked={multi}
                      disabled={running}
                      onChange={(e) => {
                        setMulti(e.target.checked);
                        // 올려 둔 사진이 있으면 목록의 첫 장으로 둔다
                        if (e.target.checked && file && sources.length === 0) addSources([file]);
                      }}
                      className="accent-primary"
                    />
                    복수 입력
                  </label>
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  multiple={multi}
                  onChange={(e) => {
                    if (!multi) return onPick(e.target.files?.[0] ?? null);
                    addSources(Array.from(e.target.files ?? []));
                    e.target.value = ""; // 같은 파일을 다시 골라도 더해지게 비운다
                  }}
                  className="text-sm w-full"
                />
              </div>

              <div className="space-y-2">
                {/* 제목 옆의 버튼은 편집 엔진을 끈다 — 엔진이 꺼져 있으면 누를 수 없고, 설명은 마우스를 올리면 나온다 */}
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold tracking-tight">모델</h2>
                  <button
                    onClick={() => void stopEngine()}
                    disabled={!engineOn || running}
                    title={
                      engineOn
                        ? "편집 엔진이 켜져 있습니다. 다음 편집은 바로 시작합니다. 켜져 있는 동안 GPU 메모리를 쥐고 있어 검색·대화가 느려질 수 있습니다. 사진 편집·영상 작업을 시작하면 저절로 꺼집니다."
                        : "편집 엔진이 꺼져 있습니다. 첫 편집 때 켜지고 편집이 끝나도 켜 둡니다. 편집하는 동안 대화·검색 모델은 내려갔다가 다음에 쓸 때 다시 올라옵니다."
                    }
                    className={SMALL_BUTTON}
                  >
                    엔진 끄기
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {models?.map((m) => (
                    <button
                      key={m.name}
                      onClick={() => setModel(m.name)}
                      disabled={!m.ready || running}
                      aria-pressed={m.name === model}
                      title={`${m.label} — ${m.ready ? m.note : "이 모델의 파일이 서버에 없습니다."}`}
                      className={`${SMALL_BUTTON} ${
                        m.name === model ? "border-primary text-primary" : ""
                      }`}
                    >
                      {m.name}
                    </button>
                  ))}
                </div>
              </div>

              {picked && (
                <div className="space-y-2">
                  {/* 접혀 있어도 기본값에서 바꾼 값의 수는 제목 옆에 보인다 */}
                  <h2 className="text-sm font-semibold tracking-tight">
                    <button
                      onClick={() => setParamsOpen(!paramsOpen)}
                      aria-expanded={paramsOpen}
                      className="flex w-full cursor-pointer items-center gap-2 text-left"
                    >
                      바꿀 수 있는 값
                      {tweaked > 0 && (
                        <span className="text-xs font-normal text-muted-foreground">
                          {tweaked}개 바꿈
                        </span>
                      )}
                      <span className="ml-auto text-xs font-normal text-muted-foreground">
                        {paramsOpen ? "접기" : "펴기"}
                      </span>
                    </button>
                  </h2>
                  {paramsOpen && (
                    <>
                      {picked.params.map((p) => (
                        <label
                          key={p.name}
                          className="grid grid-cols-[5.5rem_6rem_minmax(0,1fr)] items-center gap-3 text-sm"
                        >
                          <span>{PARAM_TEXT[p.name]?.label ?? p.name}</span>
                          <input
                            type="number"
                            min={p.min}
                            max={p.max}
                            step={p.step}
                            value={tweaks[picked.name]?.[p.name] ?? ""}
                            placeholder={String(p.value)}
                            onChange={(e) =>
                              setTweaks((t) => ({
                                ...t,
                                [picked.name]: { ...t[picked.name], [p.name]: e.target.value },
                              }))
                            }
                            disabled={running}
                            className={`${FIELD} w-full px-3 py-1.5 tabular-nums`}
                          />
                          <span className="text-xs text-muted-foreground">
                            {PARAM_TEXT[p.name]?.hint} ({p.min}~{p.max})
                          </span>
                        </label>
                      ))}
                      <label className="grid grid-cols-[5.5rem_6rem_minmax(0,1fr)] items-center gap-3 text-sm">
                        <span>시드</span>
                        <input
                          type="number"
                          min={0}
                          step={1}
                          value={seed}
                          placeholder="무작위"
                          onChange={(e) => setSeed(e.target.value)}
                          disabled={running}
                          className={`${FIELD} w-full px-3 py-1.5 tabular-nums`}
                        />
                        <span className="text-xs text-muted-foreground">
                          같은 값이면 같은 결과가 나옵니다
                        </span>
                      </label>
                      <p className="text-xs text-muted-foreground">
                        빈칸이면 흐리게 보이는 기본값을 씁니다. 값은 모델마다 따로 둡니다(시드는
                        모든 모델에 같이 씁니다).
                      </p>
                      {tweaked > 0 && (
                        <button
                          onClick={() => {
                            setTweaks((t) => ({ ...t, [picked.name]: {} }));
                            setSeed("");
                          }}
                          disabled={running}
                          className={SMALL_BUTTON}
                        >
                          기본값으로
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}

              {picked && (
                <div className="space-y-2">
                  {/* 접혀 있어도 적용 중인 LoRA 는 제목 옆에 기능 이름으로 보인다. 쓸 LoRA 가 없는 모델은 "없음" 만 */}
                  <h2 className="text-sm font-semibold tracking-tight">
                    {noLora ? (
                      <span className="flex items-center gap-2">
                        LoRA
                        <span className="text-xs font-normal text-muted-foreground">없음</span>
                      </span>
                    ) : (
                      <button
                        onClick={() => setLoraOpen(!loraOpen)}
                        aria-expanded={loraOpen}
                        className="flex w-full cursor-pointer items-center gap-2 text-left"
                      >
                        LoRA
                        {appliedLoras.length > 0 && (
                          <span className="text-xs font-normal text-muted-foreground">
                            {appliedLoras.join(", ")} 적용
                          </span>
                        )}
                        <span className="ml-auto text-xs font-normal text-muted-foreground">
                          {loraOpen ? "접기" : "펴기"}
                        </span>
                      </button>
                    )}
                  </h2>
                  {loraOpen && !noLora && (
                    <>
                      {/* 설정에 고정된 기본 LoRA — 이름만 보이고, 안내는 ? 를 누르면 편다 */}
                      {picked.lora && (
                        <p className="break-all text-sm">
                          {loraLabel(picked.lora)}
                          <button
                            onClick={() =>
                              setLoraHelp(loraHelp === picked.lora ? null : picked.lora)
                            }
                            aria-expanded={loraHelp === picked.lora}
                            aria-label={`${picked.lora} 설명 보기`}
                            className={`${HELP_MARK} ml-1.5 align-middle`}
                          >
                            ?
                          </button>
                          {loraHelp === picked.lora && (
                            <span className="block text-xs text-muted-foreground">
                              기본 LoRA — 이 모델의 설정에 고정돼 있어 뗄 수 없습니다.
                            </span>
                          )}
                        </p>
                      )}
                      {picked.loras.map((l) => {
                        const note = loraFiles.find((f) => f.name === l.name)?.note;
                        return (
                          <div
                            key={l.name}
                            className="grid grid-cols-[minmax(0,1fr)_5rem_auto] items-center gap-2 text-sm"
                          >
                            <span className="break-all">
                              {loraLabel(l.name)}
                              {/* 용도는 가려 두고 ? 를 누르면 편다 */}
                              {note && (
                                <button
                                  onClick={() => setLoraHelp(loraHelp === l.name ? null : l.name)}
                                  aria-expanded={loraHelp === l.name}
                                  aria-label={`${l.name} 용도 보기`}
                                  className={`${HELP_MARK} ml-1.5 align-middle`}
                                >
                                  ?
                                </button>
                              )}
                              {loraHelp === l.name && (
                                <span className="block text-xs text-muted-foreground">{note}</span>
                              )}
                            </span>
                            {/* 세기 — 칸을 벗어날 때 저장한다. 저장된 값이 바뀌면 칸을 새로 그린다 */}
                            <input
                              key={l.strength}
                              type="number"
                              min={loraStrength[0]}
                              max={loraStrength[1]}
                              step={loraStrength[2]}
                              defaultValue={l.strength}
                              onBlur={(e) => {
                                const strength = Number(e.target.value);
                                if (e.target.value.trim() === "" || strength === l.strength) return;
                                void storeLoras(
                                  picked.name,
                                  picked.loras.map((x) =>
                                    x.name === l.name ? { ...x, strength } : x
                                  )
                                );
                              }}
                              disabled={running}
                              aria-label={`${l.name} 세기`}
                              title={`세기 (${loraStrength[0]}~${loraStrength[1]}) — 1 이 만든 그대로`}
                              className={`${FIELD} w-full px-3 py-1.5 tabular-nums`}
                            />
                            <button
                              onClick={() =>
                                void storeLoras(
                                  picked.name,
                                  picked.loras.filter((x) => x.name !== l.name)
                                )
                              }
                              disabled={running}
                              className={SMALL_BUTTON}
                            >
                              제거
                            </button>
                          </div>
                        );
                      })}
                      {/* 고르면 바로 그 LoRA 의 세기(설정에 없으면 1)로 붙인다 — 이미 붙였거나 설정에 고정된
                      파일, 다른 모델용이라고 적어 둔 파일은 목록에서 뺀다 */}
                      <div className="flex items-center gap-2">
                        <select
                          value=""
                          onChange={(e) =>
                            void storeLoras(picked.name, [
                              ...picked.loras,
                              {
                                name: e.target.value,
                                strength:
                                  loraFiles.find((f) => f.name === e.target.value)?.strength ?? 1,
                              },
                            ])
                          }
                          disabled={running}
                          aria-label="붙일 LoRA"
                          className={`${FIELD} w-full px-4 py-2`}
                        >
                          <option value="">LoRA 추가…</option>
                          {addableLoras.map((f) => (
                            <option key={f.name} value={f.name}>
                              {loraLabel(f.name)}
                              {f.note && ` — ${f.note}`}
                            </option>
                          ))}
                        </select>
                        <button
                          onClick={() => setLoraHelp(loraHelp === "folder" ? null : "folder")}
                          aria-expanded={loraHelp === "folder"}
                          aria-label="LoRA 넣는 법 보기"
                          className={HELP_MARK}
                        >
                          ?
                        </button>
                      </div>
                      {/* LoRA 넣는 법은 가려 두고 ? 를 누르면 편다 */}
                      {loraHelp === "folder" && (
                        <>
                          <p className="break-all text-xs text-muted-foreground">
                            <span className="text-foreground">LoRA 폴더</span> {loraDir}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            새 LoRA 는 이 폴더에 .safetensors 파일을 넣고 화면을 새로 고치면 위
                            목록에 나옵니다{loraFiles.length === 0 && "(지금은 파일이 없습니다)"}.
                            용도를 적어 둔 LoRA 는 맞는 모델에서만 목록에 나옵니다. 용도가 없는
                            파일은 이 모델용인지 확인하고 붙이세요(다른 모델용은 효과가 없거나
                            편집이 실패합니다). 붙인 LoRA 는 모델마다 따로 기억하고 다음 편집부터
                            적용합니다.
                          </p>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-6 landscape:lg:col-start-2 landscape:lg:row-span-2 landscape:lg:row-start-1 landscape:lg:min-h-0 landscape:lg:min-w-0 landscape:lg:overflow-y-auto landscape:lg:p-6">
              {!srcUrl && !multi && (
                <div className="hidden h-full min-h-48 items-center justify-center rounded-[18px] border border-border bg-muted text-xs text-muted-foreground landscape:lg:flex">
                  사진을 올리면 여기에 원본과 결과가 나옵니다
                </div>
              )}

              {(srcUrl || multi) && (
                <div className="grid gap-8 md:grid-cols-2 items-start">
                  {/* 복수 입력 — 올린 사진들을 격자로 보인다. 도는 사진은 강조색 테두리, 끝난 사진은 흐리게 "완료" */}
                  {multi && (
                    <section className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-sm font-semibold tracking-tight">
                          원본{sources.length > 0 && ` ${sources.length}장`}
                        </h2>
                        <button
                          onClick={() => dropSources()}
                          disabled={running || sources.length === 0}
                          className={SMALL_BUTTON}
                        >
                          모두 비우기
                        </button>
                      </div>
                      {sources.length === 0 ? (
                        <div className="flex min-h-48 items-center justify-center rounded-[18px] border border-dashed border-border bg-muted px-4 text-center text-xs text-muted-foreground">
                          사진 여러 장을 여기에 끌어다 놓으세요
                        </div>
                      ) : (
                        <div className="grid max-h-[70vh] grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2 overflow-y-auto rounded-[18px] border border-border bg-muted p-2 landscape:lg:max-h-[calc(100vh-17rem)]">
                          {sources.map((s) => (
                            <div key={s.id} className="relative" title={s.file.name}>
                              {/* 줄인 그림을 보인다 — 만드는 중이거나 못 만든 사진은 빈 칸 */}
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={s.thumb || undefined}
                                alt=""
                                className={`aspect-[2/3] w-full rounded-lg border-2 bg-card object-cover object-top ${
                                  s.state === "running" ? "border-primary" : "border-transparent"
                                } ${s.state === "done" ? "opacity-50" : ""}`}
                              />
                              {s.state === "done" && (
                                <span className="absolute left-1 top-1 rounded-full border border-border bg-background/90 px-1.5 text-xs">
                                  완료
                                </span>
                              )}
                              <button
                                onClick={() => dropSources(s.id)}
                                disabled={running}
                                aria-label={`${s.file.name} 빼기`}
                                title="이 사진 빼기"
                                className="absolute right-0.5 top-0.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full border border-border bg-background/90 text-xs leading-none transition-transform active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                ×
                              </button>
                              <span className="block truncate text-xs text-muted-foreground">
                                {s.file.name}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      <p className="text-xs text-muted-foreground">
                        올린 순서대로 한 장씩 같은 지시로 편집합니다. 경계는 쓰지 않고 사진 전체를
                        보냅니다.
                      </p>
                    </section>
                  )}
                  {/* 한 장의 원본 — 복수 입력 중에는 가려만 두어, 끄면 올려 둔 사진과 경계가 그대로 돌아온다 */}
                  <section hidden={multi} className="space-y-2">
                    {/* 제목 옆의 "경계" — 켜면 원본 위에 비율을 지키는 사각형이 뜨고 그 안만 모델에 보낸다 */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold tracking-tight">원본</h2>
                      <div className="flex flex-wrap items-center justify-end gap-1.5 text-xs text-muted-foreground">
                        <label
                          className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap"
                          title={
                            whole && crop.on
                              ? "이미 잘라 보낸 사진이나 결과라 전체를 씁니다. 켜면 이 사진에도 경계를 씁니다."
                              : "켜면 사각형 안만 모델에 보내고, 끄면 사진 전체를 보냅니다."
                          }
                        >
                          <input
                            type="checkbox"
                            checked={cropping}
                            onChange={(e) => {
                              setWhole(false);
                              storeCrop({ ...crop, on: e.target.checked });
                            }}
                            className="accent-primary"
                          />
                          경계
                        </label>
                        {cropping && (
                          <>
                            <input
                              type="number"
                              min="1"
                              step="any"
                              value={crop.rw}
                              onChange={(e) => storeCrop({ ...crop, rw: e.target.value })}
                              aria-label="경계 비율의 가로"
                              title="경계의 가로:세로 비율"
                              className={`${FIELD} w-14 px-2 py-1 text-center`}
                            />
                            :
                            <input
                              type="number"
                              min="1"
                              step="any"
                              value={crop.rh}
                              onChange={(e) => storeCrop({ ...crop, rh: e.target.value })}
                              aria-label="경계 비율의 세로"
                              title="경계의 가로:세로 비율"
                              className={`${FIELD} w-14 px-2 py-1 text-center`}
                            />
                            <label
                              className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap"
                              title="켜면 원본 칸이 사진 둘레의 빈 자리까지 보이고, 경계를 사진보다 크게 늘리거나 사진 밖으로 옮길 수 있습니다. 사진 밖의 자리는 흰색으로 보내고 그 여백으로 장면을 이어 그리라는 문장을 지시문에 붙입니다."
                            >
                              <input
                                type="checkbox"
                                checked={crop.out}
                                onChange={(e) => {
                                  // 지금 보이는 사각형에서 시작한다 — 켜는 순간 크기가 튀지 않게
                                  const at =
                                    rect && srcSize
                                      ? {
                                          cx: (rect[0] + rect[2] / 2) / srcSize[0],
                                          cy: (rect[1] + rect[3] / 2) / srcSize[1],
                                          w: rect[2] / srcSize[0],
                                        }
                                      : {};
                                  storeCrop({ ...crop, ...at, out: e.target.checked });
                                }}
                                className="accent-primary"
                              />
                              사진 밖까지
                            </label>
                          </>
                        )}
                      </div>
                    </div>
                    {/* 그림 틀은 그림에 딱 맞게 — 경계 사각형을 그림 대비 비율로 놓는다.
                        폭 = min(자리 폭, 높이 한도 × 가로세로 비). "사진 밖까지"를 켜면 틀이 사진 둘레의 빈 자리
                        (모델에 보내는 흰색)까지 담아, 사진은 그 가운데에 작게 놓인다 */}
                    <div className="flex justify-center overflow-hidden rounded-[18px] border border-border bg-muted [--photo-h:70vh] landscape:lg:[--photo-h:calc(100vh-17rem)]">
                      <div
                        className="relative overflow-hidden"
                        style={{
                          width: srcSize
                            ? `min(100%, calc(var(--photo-h) * ${srcSize[0] / srcSize[1]}))`
                            : "100%",
                          ...(pad && srcSize
                            ? {
                                aspectRatio: `${srcSize[0]} / ${srcSize[1]}`,
                                backgroundColor: MARGIN_COLOR,
                              }
                            : {}),
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          ref={srcImg}
                          src={srcUrl || undefined}
                          alt="원본 사진"
                          draggable={false}
                          onLoad={(e) =>
                            setSrcSize([
                              e.currentTarget.naturalWidth,
                              e.currentTarget.naturalHeight,
                            ])
                          }
                          style={
                            pad
                              ? {
                                  position: "absolute",
                                  left: `${(pad / (1 + 2 * pad)) * 100}%`,
                                  top: `${(pad / (1 + 2 * pad)) * 100}%`,
                                  width: `${100 / (1 + 2 * pad)}%`,
                                }
                              : undefined
                          }
                          className="block max-h-[var(--photo-h)] w-full object-contain"
                        />
                        {rect && srcSize && (
                          // 경계 사각형 — 안쪽을 끌어 옮기고 모서리 손잡이를 끌어 비율을 지킨 채 크기를 바꾼다.
                          // 경계 밖은 화면 바탕색으로 덮어 흐리게 보인다
                          <div
                            onPointerDown={(e) => {
                              if (e.button !== 0) return;
                              const wrap = e.currentTarget.parentElement;
                              if (!wrap) return;
                              const corner = (e.target as HTMLElement).dataset.corner;
                              cropDrag.current = {
                                px: e.clientX,
                                py: e.clientY,
                                rect,
                                k: ((1 + 2 * pad) * srcSize[0]) / wrap.clientWidth,
                                corner: corner ? corner.split(",").map(Number) : null,
                                last: null,
                              };
                              e.currentTarget.setPointerCapture(e.pointerId);
                            }}
                            onPointerMove={(e) => {
                              const d = cropDrag.current;
                              if (!d) return;
                              const [W, H] = srcSize;
                              const [x0, y0, w0, h0] = d.rect;
                              const dx = (e.clientX - d.px) * d.k;
                              const dy = (e.clientY - d.py) * d.k;
                              // 경계가 갈 수 있는 범위 — 사진 안, "사진 밖까지"를 켰으면 둘레의 빈 자리까지
                              const [l, t] = [-pad * W, -pad * H];
                              const [r, b] = [(1 + pad) * W, (1 + pad) * H];
                              let [x, y, w, h] = d.rect;
                              if (d.corner) {
                                // 사각형의 가운데를 제자리에 두고 네 변이 함께 움직이게 비율대로 늘이거나 줄인다 —
                                // 모서리를 끈 만큼 맞은편도 같이 움직이므로 가로는 끈 거리의 두 배씩 바뀐다
                                const [sx, sy] = d.corner;
                                const [mx, my] = [x0 + w0 / 2, y0 + h0 / 2];
                                const ratio = w0 / h0;
                                const room = Math.min(r - l, (b - t) * ratio);
                                const want = Math.max(w0 + 2 * sx * dx, (h0 + 2 * sy * dy) * ratio);
                                w = Math.min(Math.max(want, MIN_CROP * W), room);
                                // 어느 변이 사진 가장자리 가까이 오면 가장자리에 붙인다
                                const edges = [
                                  2 * mx,
                                  2 * (W - mx),
                                  2 * my * ratio,
                                  2 * (H - my) * ratio,
                                ];
                                const snapped = edges.find(
                                  (edge) => Math.abs(w - edge) < CROP_SNAP * W
                                );
                                w = Math.min(snapped ?? w, room);
                                h = w / ratio;
                                // 갈 수 있는 범위의 끝에 닿은 쪽은 거기서 멈추고 나머지 쪽으로 커진다
                                x = Math.min(Math.max(mx - w / 2, l), r - w);
                                y = Math.min(Math.max(my - h / 2, t), b - h);
                              } else {
                                // 옮길 때도 변이 사진 가장자리 가까이 오면 가장자리에 붙인다
                                x = Math.min(Math.max(x0 + dx, l), r - w0);
                                y = Math.min(Math.max(y0 + dy, t), b - h0);
                                x =
                                  [0, W - w0].find((edge) => Math.abs(x - edge) < CROP_SNAP * W) ??
                                  x;
                                y =
                                  [0, H - h0].find((edge) => Math.abs(y - edge) < CROP_SNAP * H) ??
                                  y;
                              }
                              d.last = {
                                ...crop,
                                cx: (x + w / 2) / W,
                                cy: (y + h / 2) / H,
                                w: w / W,
                              };
                              setCrop(d.last);
                            }}
                            onPointerUp={() => {
                              const last = cropDrag.current?.last;
                              cropDrag.current = null;
                              if (last) storeCrop(last);
                            }}
                            onPointerCancel={() => (cropDrag.current = null)}
                            className="absolute cursor-move touch-none border border-dashed border-primary"
                            style={{
                              left: `${((rect[0] / srcSize[0] + pad) / (1 + 2 * pad)) * 100}%`,
                              top: `${((rect[1] / srcSize[1] + pad) / (1 + 2 * pad)) * 100}%`,
                              width: `${(rect[2] / srcSize[0] / (1 + 2 * pad)) * 100}%`,
                              height: `${(rect[3] / srcSize[1] / (1 + 2 * pad)) * 100}%`,
                              boxShadow:
                                "0 0 0 100vmax color-mix(in srgb, var(--background) 65%, transparent)",
                            }}
                          >
                            {CORNERS.map(([corner, at]) => (
                              <span
                                key={corner}
                                data-corner={corner}
                                className={`absolute h-2.5 w-2.5 border border-background bg-primary ${at}`}
                              />
                            ))}
                            {/* 사각형의 가운데 — 크기를 바꿀 때의 기준점이라 십자로 보여 준다(끌기는 밑의 사각형이 받는다) */}
                            <svg
                              aria-hidden
                              viewBox="0 0 15 15"
                              className="pointer-events-none absolute left-1/2 top-1/2 h-[15px] w-[15px] -translate-x-1/2 -translate-y-1/2"
                            >
                              <path
                                d="M7.5 0v15M0 7.5h15"
                                className="stroke-background"
                                strokeWidth="3"
                              />
                              <path d="M7.5 0v15M0 7.5h15" className="stroke-primary" />
                            </svg>
                          </div>
                        )}
                      </div>
                    </div>
                    {/* 화소 수는 편집 크기(약 100만 화소)보다 작으면 강조색으로 — 선명하게 하는 LoRA 를 붙일 만한 사진 */}
                    <p className="break-all text-xs text-muted-foreground">
                      {file?.name}
                      {srcSize && (
                        <>
                          {` · ${srcSize[0]}×${srcSize[1]}px · `}
                          {rect && `경계 ${Math.round(rect[2])}×${Math.round(rect[3])}px · `}
                          <span
                            className={srcArea < SMALL_SOURCE ? "text-primary" : ""}
                            title={
                              srcArea < SMALL_SOURCE
                                ? "편집 크기(약 100만 화소)보다 작은 사진입니다. 흐리면 선명하게 하는 LoRA 를 붙여 보세요."
                                : undefined
                            }
                          >
                            {Math.round(srcArea / 10000).toLocaleString()}만 화소
                          </span>
                        </>
                      )}
                    </p>
                    {padded && (
                      <p className="text-xs text-muted-foreground">
                        경계가 사진 밖으로 나가 있습니다. 그 자리는 흰색으로 보내고, 여백으로 장면을
                        이어 그리라는 문장을 지시문 끝에 붙입니다.
                        {keepForm.on[FRAMING] &&
                          " 지킬 것의 구도 항목이 켜져 있으면 여백을 채우지 않을 수 있습니다 — 그 아래의 화면을 넓힐 때 항목으로 바꿔 켜 보세요."}
                      </p>
                    )}
                  </section>

                  <section className="space-y-2">
                    <h2 className="text-sm font-semibold tracking-tight">결과</h2>
                    <div
                      ref={resultBox}
                      className="relative flex min-h-48 items-center justify-center rounded-[18px] border border-border bg-muted"
                    >
                      {preview ? (
                        // 그리는 도중 — 서버가 단계마다 보내는 작은 미리보기를 결과 크기로 늘려 보여 준다
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={preview}
                          alt="그리는 중인 모습"
                          className={`${PHOTO} rounded-[18px]`}
                        />
                      ) : shown ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={shown.image}
                          alt="편집 결과"
                          className={`${PHOTO} rounded-[18px]`}
                        />
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          편집하면 여기에 결과가 나옵니다
                        </span>
                      )}
                      {shown && !preview && removeButton(shown)}
                      {badge}
                    </div>
                    {shown && (
                      <>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            onClick={() => void continueFromResult()}
                            disabled={running}
                            className={SMALL_BUTTON}
                          >
                            이 결과에 이어서 편집
                          </button>
                          <button
                            onClick={() => setInfoOpen(!infoOpen)}
                            aria-expanded={infoOpen}
                            className={SMALL_BUTTON}
                          >
                            {infoOpen ? "설명 가리기" : "설명 보기"}
                          </button>
                          <button
                            onClick={() => void toggleFavorite(shown)}
                            title={
                              shown.favorite
                                ? "파일을 저장 폴더로 되돌립니다"
                                : "파일을 저장 폴더 아래 favorite 폴더로 옮깁니다"
                            }
                            className={SMALL_BUTTON}
                          >
                            {shown.favorite ? "★ favorite 에서 빼기" : "☆ favorite 로 이동"}
                          </button>
                        </div>
                        {infoOpen && (
                          <>
                            <p className="text-xs text-muted-foreground tabular-nums">
                              {shown.model} · {shown.width}×{shown.height}px · {shown.seconds}초
                              {shown.stages.length > 0 &&
                                ` (${shown.stages.map(([label, sec]) => `${label} ${sec}`).join(" · ")})`}
                            </p>
                            <p className="text-xs text-muted-foreground tabular-nums">
                              {shown.settings}
                            </p>
                            <p className="break-words text-xs text-muted-foreground">
                              {shown.prompt}
                            </p>
                            <p className="break-all text-xs text-muted-foreground">{shown.file}</p>
                          </>
                        )}
                      </>
                    )}
                  </section>
                </div>
              )}
            </div>

            {/* 만든 결과 — 가로로 넓은 화면은 오른쪽 끝에 세로 한 줄(최근 것이 위), 좁은 화면은 결과 아래에 여러 줄.
                누르면 가운데의 결과 자리에 그 결과를 보여, 거기서 이어서 편집하거나 favorite 로 옮긴다 */}
            <aside className="space-y-3 landscape:lg:col-start-3 landscape:lg:row-span-2 landscape:lg:row-start-1 landscape:lg:min-h-0 landscape:lg:overflow-y-auto landscape:lg:border-l landscape:lg:border-border landscape:lg:p-3">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold tracking-tight">만든 결과</h2>
                <p className="break-all text-xs text-muted-foreground">저장 폴더: {saveDir}</p>
                <button
                  onClick={() => {
                    if (!openGallery()) setError(POPUP_BLOCKED);
                  }}
                  className={SMALL_BUTTON}
                >
                  갤러리
                </button>
              </div>
              {results.length === 0 && !more && (
                <p className="text-xs text-muted-foreground">
                  편집하면 여기에 쌓입니다. 누르면 결과에 보입니다.
                </p>
              )}
              <div className="flex flex-wrap gap-3 landscape:lg:flex-col landscape:lg:flex-nowrap">
                {[...results].reverse().map((r) => (
                  <div key={r.id} className="relative">
                    <button
                      onClick={() => setShownId(r.id)}
                      aria-pressed={r.id === shownId}
                      title={r.prompt}
                      className={`w-28 space-y-1 rounded-lg border p-1 text-left cursor-pointer active:scale-95 transition-transform landscape:lg:w-full ${
                        r.id === shownId ? "border-primary" : "border-border"
                      }`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={r.image}
                        alt=""
                        className="aspect-[2/3] w-full rounded-md object-cover object-top"
                      />
                      <span className="block truncate text-xs">{r.model}</span>
                      <span className="block text-xs text-muted-foreground tabular-nums">
                        {r.seconds}초
                      </span>
                    </button>
                    {removeButton(r, true)}
                  </div>
                ))}
              </div>
              <div ref={listEnd} className="h-px" />
            </aside>
          </div>
        </div>

        {/* 지시문 — 스크롤과 상관없이 늘 아래쪽에 붙어 있고, 넘으면 이 칸 안에서 스크롤한다.
            가로로 넓은 화면은 설정 아래의 남는 높이를 모두 차지하고(실행 버튼은 맨 아래에 둔다), 그 밖의
            화면은 내용만큼 커지되 위쪽의 원본·결과가 가려지지 않게 화면 높이의 84% 까지만 차지한다 */}
        <div className="max-h-[84vh] overflow-y-auto landscape:lg:max-h-none border-t border-border bg-background landscape:lg:col-start-1 landscape:lg:row-start-2 landscape:lg:border-r">
          <div className="mx-auto w-full max-w-[900px] space-y-2 px-4 py-3 landscape:lg:flex landscape:lg:min-h-full landscape:lg:max-w-none landscape:lg:flex-col landscape:lg:px-6 landscape:lg:py-4">
            <PromptFields
              change={changeForm}
              keep={keepForm}
              onChange={setChangeForm}
              onKeep={setKeepForm}
              maxLength={MAX_PROMPT}
              onKeyDown={onPromptKey}
              used={usedByField}
              action={
                <button onClick={() => setLibraryOpen(true)} className={SMALL_BUTTON}>
                  저장한 지시문{saved.length > 0 && ` ${saved.length}`}
                </button>
              }
            />
            <div className="flex flex-wrap items-center gap-3 landscape:lg:mt-auto">
              <button
                onClick={() => void run()}
                disabled={
                  (multi ? sources.length === 0 : !file) ||
                  (!change && !keep) ||
                  !picked?.ready ||
                  running
                }
                className="rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] text-sm disabled:bg-muted disabled:text-muted-foreground active:scale-95 transition-transform"
              >
                편집하기
              </button>
              <label
                className="flex items-center gap-1.5 text-sm"
                title={`한 번에 만들 장수(1~${MAX_COUNT}) — 같은 설정으로 한 장씩 이어서 만듭니다. 시드를 적었으면 장마다 1씩 올립니다. 다 만든 뒤 결과 위에서 휠을 굴리면 이전·다음 결과를 봅니다.`}
              >
                <input
                  type="number"
                  min={1}
                  max={MAX_COUNT}
                  step={1}
                  value={count}
                  onChange={(e) => setCount(e.target.value)}
                  disabled={running}
                  aria-label="한 번에 만들 장수"
                  className={`${FIELD} w-16 px-3 py-1.5 tabular-nums`}
                />
                장
              </label>
              {running && (
                <button onClick={() => aborter.current?.abort()} className={SMALL_BUTTON}>
                  중지
                </button>
              )}
              {error && <p className="text-xs text-destructive">{error}</p>}
            </div>
          </div>
        </div>
      </main>

      {/* 저장한 지시문 — 지금 지시문에 제목을 붙여 저장하고, 저장해 둔 것을 불러오거나 지운다.
          "임시 메모" 탭은 자유롭게 적는 칸 하나다. 바깥을 누르거나 Esc 로 닫는다 */}
      {libraryOpen && (
        <div
          role="dialog"
          aria-label="저장한 지시문"
          onClick={() => setLibraryOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-full w-full max-w-[1100px] flex-col gap-4 rounded-[18px] border border-border bg-card p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {(["saved", "translate", "memo"] as const).map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setLibraryTab(tab)}
                    aria-pressed={libraryTab === tab}
                    className={`${SMALL_BUTTON} ${libraryTab === tab ? "border-primary text-primary" : ""}`}
                  >
                    {{ saved: "저장한 지시문", translate: "한글로 쓰기", memo: "임시 메모" }[tab]}
                  </button>
                ))}
              </div>
              <button onClick={() => setLibraryOpen(false)} className={SMALL_BUTTON}>
                닫기
              </button>
            </div>

            {libraryTab === "memo" && (
              <div className="flex min-h-0 flex-1 flex-col gap-2">
                <textarea
                  value={memo}
                  onChange={(e) => {
                    setMemo(e.target.value);
                    window.localStorage.setItem(MEMO_STORAGE_KEY, e.target.value);
                  }}
                  rows={20}
                  placeholder="다듬는 중인 지시문이나 생각나는 문장을 자유롭게 적어 둡니다."
                  aria-label="임시 메모"
                  className={`${PROMPT_BOX} min-h-0 flex-1 bg-background`}
                />
                <p className="text-xs text-muted-foreground">
                  적는 대로 이 브라우저에 보관합니다. 지시문 칸과는 따로이고, 편집할 때 보내지
                  않습니다.
                </p>
              </div>
            )}

            {/* 한글로 쓰기 — 왼쪽에 한글, 오른쪽에 옮긴 영문(고칠 수 있다). 영문을 제목을 붙여 저장한다 */}
            {libraryTab === "translate" && (
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
                <div className="grid gap-3 md:grid-cols-2">
                  {(
                    [
                      ["바꿀 것 — 한글", koChange, setKoChange, "예: 배경은 노을 지는 해변으로"],
                      ["바꿀 것 — 영문", enChange, setEnChange, ""],
                      ["지킬 것 — 한글", koKeep, setKoKeep, "예: 얼굴과 자세는 그대로"],
                      ["지킬 것 — 영문", enKeep, setEnKeep, ""],
                    ] as const
                  ).map(([label, value, set, placeholder]) => (
                    <label key={label} className="space-y-1">
                      <span className="text-sm font-semibold tracking-tight">{label}</span>
                      <textarea
                        value={value}
                        onChange={(e) => set(e.target.value)}
                        rows={8}
                        maxLength={MAX_PROMPT}
                        placeholder={placeholder}
                        className={`${PROMPT_BOX} bg-background`}
                      />
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => void translateNotes()}
                    disabled={translating || (!koChange.trim() && !koKeep.trim())}
                    className="rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] text-sm disabled:bg-muted disabled:text-muted-foreground active:scale-95 transition-transform"
                  >
                    {translating ? "번역하는 중…" : "영문으로 번역"}
                  </button>
                  {saved.length > 0 && (
                    <select
                      value={saved.some((p) => p.title === saveTitle) ? saveTitle : ""}
                      onChange={(e) => setSaveTitle(e.target.value)}
                      aria-label="덮어쓸 저장한 지시문"
                      className={`${FIELD} max-w-[16rem] px-4 py-2`}
                    >
                      <option value="">새 제목으로 저장</option>
                      {saved.map((p) => (
                        <option key={p.title} value={p.title}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    value={saveTitle}
                    onChange={(e) => setSaveTitle(e.target.value)}
                    maxLength={100}
                    placeholder="제목"
                    aria-label="저장할 지시문의 제목"
                    className={`${FIELD} min-w-0 flex-1 px-4 py-2`}
                  />
                  <button
                    onClick={() =>
                      void savePrompt(enChange, enKeep).then((ok) => ok && setLibraryTab("saved"))
                    }
                    disabled={!saveTitle.trim() || (!enChange.trim() && !enKeep.trim())}
                    className={SMALL_BUTTON}
                  >
                    {saved.some((p) => p.title === saveTitle.trim())
                      ? "이 지시문에 덮어쓰기"
                      : "지시문으로 저장"}
                  </button>
                </div>
                <p className="text-xs text-muted-foreground">
                  한 줄에 하나씩 한글로 적고 번역하면 편집 모델이 잘 따르는 영문 문장으로 옮깁니다.
                  영문은 고쳐 쓸 수 있고, 새 제목을 적거나 목록에서 저장한 지시문을 골라
                  저장합니다(고르면 그 지시문을 덮어씁니다). 편집 엔진이 켜져 있으면 번역이 느릴 수
                  있고, 편집이 도는 중에는 번역하지 못합니다.
                </p>
              </div>
            )}

            {libraryTab === "saved" && (
              <>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={saveTitle}
                      onChange={(e) => setSaveTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void savePrompt(change, keep);
                      }}
                      maxLength={100}
                      placeholder="제목"
                      aria-label="저장할 지시문의 제목"
                      className={`${FIELD} min-w-0 flex-1 px-4 py-2`}
                    />
                    <button
                      onClick={() => void savePrompt(change, keep)}
                      disabled={!saveTitle.trim() || (!change && !keep)}
                      className={SMALL_BUTTON}
                    >
                      지금 지시문 저장
                    </button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    지금 켜 둔 바꿀 것과 지킬 것을 이 제목으로 저장합니다(끈 항목은 저장하지
                    않습니다). 한쪽만 적어 저장해도 되고, 같은 제목이 있으면 덮어씁니다.
                  </p>
                </div>

                {saved.length === 0 ? (
                  <p className="text-sm text-muted-foreground">저장한 지시문이 없습니다.</p>
                ) : (
                  <ul className="min-h-0 flex-1 space-y-3 overflow-y-auto">
                    {saved.map((p) => (
                      <li
                        key={p.title}
                        className="space-y-2 rounded-[18px] border border-border bg-background p-4"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="min-w-0 flex-1 break-words text-sm font-semibold tracking-tight">
                            {p.title}
                          </h3>
                          <button onClick={() => loadPrompt(p)} className={SMALL_BUTTON}>
                            불러오기
                          </button>
                          <button
                            onClick={() =>
                              setEditing({
                                origin: p.title,
                                title: p.title,
                                ...parsePrompt(p.change, p.keep),
                              })
                            }
                            title="저장해 둔 제목과 내용을 고치는 창을 엽니다"
                            className={SMALL_BUTTON}
                          >
                            고치기
                          </button>
                          <button
                            onClick={() => void overwritePrompt(p.title)}
                            disabled={!change && !keep}
                            title="지금 켜 둔 바꿀 것과 지킬 것으로 이 지시문을 바꿉니다"
                            className={SMALL_BUTTON}
                          >
                            덮어쓰기
                          </button>
                          <button
                            onClick={() => {
                              if (window.confirm(`"${p.title}" 을(를) 지울까요?`))
                                void storePrompts(saved.filter((x) => x.title !== p.title));
                            }}
                            className={SMALL_BUTTON}
                          >
                            삭제
                          </button>
                        </div>
                        {p.change && (
                          <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
                            <span className="text-foreground">바꿀 것</span> {p.change}
                          </p>
                        )}
                        {p.keep && (
                          <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
                            <span className="text-foreground">지킬 것</span> {p.keep}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {error && <p className="text-xs text-destructive">{error}</p>}
          </div>
        </div>
      )}

      {/* 저장한 지시문 고치기 — 저장한 지시문 창 위에 뜬다. 고치던 내용을 잃지 않게 바깥을 눌러도 닫지 않는다 */}
      {editing && (
        <div
          role="dialog"
          aria-label="저장한 지시문 고치기"
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4"
        >
          <div className="flex max-h-full w-full max-w-[640px] flex-col gap-4 rounded-[18px] border border-border bg-card p-5">
            <input
              value={editing.title}
              onChange={(e) => setEditing({ ...editing, title: e.target.value })}
              maxLength={100}
              placeholder="제목"
              aria-label="지시문 제목"
              className={`${FIELD} w-full px-4 py-2`}
            />
            <div className="min-h-0 flex-1 overflow-y-auto">
              <PromptFields
                change={editing.change}
                keep={editing.keep}
                onChange={(form) => setEditing((prev) => prev && { ...prev, change: form })}
                onKeep={(form) => setEditing((prev) => prev && { ...prev, keep: form })}
                maxLength={MAX_PROMPT}
                used={usedByField}
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              {error && <p className="min-w-0 flex-1 text-xs text-destructive">{error}</p>}
              <button onClick={() => setEditing(null)} className={SMALL_BUTTON}>
                취소
              </button>
              <button
                onClick={() => void saveEditing()}
                disabled={
                  !editing.title.trim() || (!changeText(editing.change) && !keepText(editing.keep))
                }
                className={`${SMALL_BUTTON} border-primary text-primary`}
              >
                저장
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
