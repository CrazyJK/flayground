"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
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
import { type StoredResult, WHEEL_GAP_MS } from "./Gallery";
import PromptFields from "./PromptFields";
import {
  type ChangeForm,
  changeText,
  KEEP_ITEMS,
  type KeepForm,
  keepText,
  LIGHTING,
  parseChange,
  parseKeep,
  parsePrompt,
  restoreChange,
  restoreKeep,
  storeForm,
} from "./promptForm";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";
const KEPT_RESULTS = 20; // 화면에 남겨 두는 결과 수 — 넘으면 오래된 것부터 버린다
const MAX_COUNT = 8; // 한 번에 이어서 만드는 장수의 상한
// 마지막으로 편집에 쓴 모델·지시문 — 다음에 화면을 열 때 되살린다
const MODEL_STORAGE_KEY = "flayai-edit-model";
const PROMPT_STORAGE_KEY = "flayai-edit-prompt"; // 바꿀 것 — 끈 항목까지 입력한 그대로
const KEEP_STORAGE_KEY = "flayai-edit-keep"; // 지킬 것 — 끈 항목까지 입력한 그대로
const SMALL_SOURCE = 1_000_000; // 원본의 화소 수가 이보다 작으면 강조해 보인다(편집 크기 약 100만 화소)
const MEMO_STORAGE_KEY = "flayai-edit-memo"; // 임시 메모 — 적는 대로 브라우저에 둔다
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
 * 도는 중이 아닐 때 결과 위에서 휠을 굴리면 보이는 결과와 같은 요청으로 만든 결과를 이전·다음으로 넘겨 본다.
 * 편집 엔진은 첫 편집 때 켜져 편집이 끝나도 켜져 있고(다음 편집이 바로 시작), 왼쪽 칸 아래의 버튼으로 끈다.
 * 결과는 서버가 만든 정보·원본 사진과 함께 저장 폴더에 자동 저장한다. 마음에 안 드는 결과는 x 로 지우고(파일도 지운다),
 * 만든 결과는 오른쪽 목록에 쌓이고 누르면 화면 가득 크게 보며, 결과를 원본 자리로 옮겨 그 위에 이어서 편집할 수 있다.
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
  const [changeForm, setChangeForm] = useState(() => parseChange("")); // 지시문 중 바꿀 것
  const [keepForm, setKeepForm] = useState(() => parseKeep("")); // 지시문 중 지킬 것 — 비면 바꿀 것만 보낸다
  const [saved, setSaved] = useState<SavedPrompt[]>([]); // 제목을 붙여 저장한 지시문(서버 보관)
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
  const [results, setResults] = useState<Result[]>([]);
  const [shownId, setShownId] = useState<number | null>(null); // 가운데에 보이는 결과 — 새로 만들면 그것
  const [zoomId, setZoomId] = useState<number | null>(null); // 화면 가득 크게 보는 결과
  const [running, setRunning] = useState(false); // 편집이 도는 중인지
  const [stage, setStage] = useState(""); // 지금 단계
  const [turn, setTurn] = useState(""); // 여러 장을 만들 때 지금 몇 번째인지("2/4") — 한 장이면 빈 문자열
  const [elapsed, setElapsed] = useState(0); // 편집을 시작한 뒤 지난 시간(초) — 여러 장이면 첫 장부터
  const [preview, setPreview] = useState(""); // 그리는 도중의 모습(data URL) — 도는 동안만 있다
  const [error, setError] = useState("");
  const aborter = useRef<AbortController | null>(null);
  const nextId = useRef(1);
  const fileRef = useRef<HTMLInputElement>(null);
  const resultBox = useRef<HTMLDivElement>(null); // 결과 그림 자리 — 휠로 결과를 넘긴다
  const wheeledAt = useRef(0); // 휠로 마지막에 결과를 넘긴 때

  const shown = results.find((r) => r.id === shownId) ?? null;
  const zoomed = results.find((r) => r.id === zoomId) ?? null;
  const picked = models?.find((m) => m.name === model) ?? null;
  const change = changeText(changeForm); // 켠 항목과 자유 문장을 모은 지시문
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

  // 사진 합성 화면에서 넘겨받은 결과를 화면이 뜰 때 채운다
  const redoOnOpen = useEffectEvent((item: StoredResult, list: Model[]) => void redo(item, list));

  // 다른 창(갤러리·다른 탭)이 알린 지우기·favorite 이동을 이 화면의 결과에 반영한다 — 새 결과 알림은 넘긴다
  const onGalleryMessage = useEffectEvent((msg: GalleryMessage) => {
    if (msg.type === "deleted") {
      const rest = results.filter((x) => x.file !== msg.file);
      if (rest.length === results.length) return;
      setResults(rest);
      if (shown?.file === msg.file) setShownId(rest[rest.length - 1]?.id ?? null);
      if (zoomed?.file === msg.file) setZoomId(null);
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
    // 처음 쓰는 브라우저에서는 배경을 바꿀 때만 쓰는 조명 항목을 빼고 모두 켜 둔다
    const lastKeep = window.localStorage.getItem(KEEP_STORAGE_KEY);
    setKeepForm(
      lastKeep === null ? { on: KEEP_ITEMS.map((_, i) => i !== LIGHTING) } : restoreKeep(lastKeep)
    );
    setMemo(window.localStorage.getItem(MEMO_STORAGE_KEY) ?? "");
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
    fetch(`${API_BASE}/api/photo/edit/prompts`)
      .then((r) => r.json())
      .then((j: { prompts: SavedPrompt[] }) => setSaved(j.prompts))
      .catch(() => {});
  }, []);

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
  }, [results, shownId, running, srcUrl]);

  // 크게 보기·저장한 지시문 창은 Esc 로 닫는다 — 지시문을 고치는 창이 떠 있으면 그 창만 닫는다
  useEffect(() => {
    if (zoomId === null && !libraryOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (editing) {
        setEditing(null);
        return;
      }
      setZoomId(null);
      setLibraryOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomId, libraryOpen, editing]);

  /**
   * 원본 사진을 바꾼다.
   * @param f 새 사진(없으면 그대로 둔다)
   */
  const onPick = useCallback((f: File | null) => {
    if (!f) return;
    setFile(f);
    setSrcUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return URL.createObjectURL(f);
    });
    setSrcSize(null);
    setError("");
  }, []);
  const { dragOver, dragReject, dropProps } = useImageDropPaste(onPick);

  /**
   * 고른 모델로 편집을 장수만큼 한 장씩 이어 돌려 진행을 화면에 반영하고, 나오는 대로 결과를 목록에 더해
   * 보여 준다. 시드를 적었으면 장마다 1씩 올려 서로 다른 결과가 나오게 한다. 실패하거나 중지하면 남은 장은
   * 만들지 않는다.
   */
  async function run() {
    const m = picked;
    if (!file || !change || !m?.ready || running) return;
    // 서버가 바꿀 것 · 지킬 것 순서로 합쳐 모델에 넘긴다 — 여기서는 길이 확인과 결과 표시에 쓴다
    const text = [change, keep].filter(Boolean).join(" ");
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
    const batch = nextId.current; // 이번 요청의 묶음 — 첫 결과가 받을 번호
    let failed = false;
    try {
      for (let i = 0; i < total && !failed; i++) {
        const form = new FormData();
        form.append("file", file);
        form.append("prompt", change);
        form.append("keep", keep);
        form.append("model", m.name);
        if (seed.trim()) form.append("seed", String(Number(seed) + i));
        for (const [name, typed] of typedParams) form.append(name, typed);
        setTurn(total > 1 ? `${i + 1}/${total}` : "");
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
              setResults((list) => [...list, made].slice(-KEPT_RESULTS));
              setShownId(id);
              notifyGallery({ type: "added", file });
              // 서버가 뒷정리를 마칠 때까지 미리보기를 치워 결과가 바로 보이게 한다
              setPreview("");
              setStage(TIDYING);
            }
          },
          controller.signal
        );
      }
    } catch (e) {
      setError(
        controller.signal.aborted ? "중지했습니다" : e instanceof Error ? e.message : String(e)
      );
    } finally {
      setRunning(false);
      setPreview("");
      // 끝까지 갔으면 엔진이 켜져 있고, 실패·중지면 서버가 꺼 둔다
      setEngineOn(await fetchEngineOn());
    }
  }

  /**
   * 지시문 칸에서 Ctrl+Enter 를 누르면 편집을 시작한다.
   * @param e 키 이벤트
   */
  function onPromptKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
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
    onPick(new File([blob], shown.file, { type: "image/png" }));
    if (fileRef.current) fileRef.current.value = "";
  }

  /**
   * 갤러리에서 고른 결과를 만들 때의 설정을 이 화면에 채운다 — 원본 사진, 모델, 바꿀 수 있는 값, 시드, 지시문,
   * 그 모델에 붙일 LoRA. 올려 둔 사진이 있으면 바꿀지 먼저 묻는다.
   * 사진 합성으로 만든 결과(merge 나 source2 가 있다)는 이 화면을 건드리지 않고 그 항목을 sessionStorage 에 담아
   * 사진 합성 화면으로 옮겨 간다 — 그 화면이 넘겨받아 되살린다. 올려 둔 사진이 있으면 옮겨 갈지 먼저 묻는다.
   * @param item 갤러리에서 고른 결과(만든 정보가 있는 것)
   * @param list 모델 목록 — 화면이 뜨자마자 부를 때는 방금 받은 목록을 준다
   */
  async function redo(item: StoredResult, list: Model[] | null = models) {
    if (item.merge || item.source2) {
      if (running) return;
      if (
        file &&
        !window.confirm(
          "사진 합성 화면으로 옮겨 갑니다. 이 화면에 올려 둔 사진과 만든 결과 목록은 사라집니다. 옮겨 갈까요?"
        )
      )
        return;
      window.sessionStorage.setItem(MERGE_REDO_KEY, JSON.stringify(item));
      router.push("/studio/merge");
      return;
    }
    const m = list?.find((x) => x.name === item.model);
    if (running || !m || !item.source) {
      if (!m) setError(`이 결과를 만든 모델이 지금 설정에 없습니다: ${item.model}`);
      return;
    }
    if (
      file &&
      !window.confirm("지금 올려 둔 사진과 지시문·설정을 이 결과를 만들 때의 것으로 바꿀까요?")
    )
      return;
    try {
      const url = `${API_BASE}/api/photo/edit/sources/${encodeURIComponent(item.source)}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      onPick(new File([blob], item.source_name ?? item.source, { type: blob.type }));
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
    setChangeForm(form.change);
    setKeepForm(form.keep);
    await storeLoras(m.name, item.loras ?? []);
  }

  // 갤러리 창의 다시 만들기 — 먼저 받았다고 답하고(확인 창이 뜨면 그동안 답이 늦어진다) 이 창을 앞으로 가져와 채운다
  const onRedoMessage = useEffectEvent((e: MessageEvent<RedoMessage>) => {
    const reply: RedoReply = {
      type: REDO_REPLY,
      note: running ? "지시 편집이 도는 중이라 다시 만들기를 하지 않았습니다" : "",
    };
    (e.source as Window | null)?.postMessage(reply, e.origin);
    if (running) return;
    window.focus();
    window.setTimeout(() => void redo(e.data.item), 0);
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
    if (zoomId === r.id) setZoomId(null);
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
                <h2 className="text-sm font-semibold tracking-tight">사진</h2>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  onChange={(e) => onPick(e.target.files?.[0] ?? null)}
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
              {!srcUrl && (
                <div className="hidden h-full min-h-48 items-center justify-center rounded-[18px] border border-border bg-muted text-xs text-muted-foreground landscape:lg:flex">
                  사진을 올리면 여기에 원본과 결과가 나옵니다
                </div>
              )}

              {srcUrl && (
                <div className="grid gap-8 md:grid-cols-2 items-start">
                  <section className="space-y-2">
                    <h2 className="text-sm font-semibold tracking-tight">원본</h2>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={srcUrl}
                      alt="원본 사진"
                      onLoad={(e) =>
                        setSrcSize([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])
                      }
                      className={`${PHOTO} rounded-[18px] border border-border bg-muted`}
                    />
                    {/* 화소 수는 편집 크기(약 100만 화소)보다 작으면 강조색으로 — 선명하게 하는 LoRA 를 붙일 만한 사진 */}
                    <p className="break-all text-xs text-muted-foreground">
                      {file?.name}
                      {srcSize && (
                        <>
                          {` · ${srcSize[0]}×${srcSize[1]}px · `}
                          <span
                            className={srcSize[0] * srcSize[1] < SMALL_SOURCE ? "text-primary" : ""}
                            title={
                              srcSize[0] * srcSize[1] < SMALL_SOURCE
                                ? "편집 크기(약 100만 화소)보다 작은 사진입니다. 흐리면 선명하게 하는 LoRA 를 붙여 보세요."
                                : undefined
                            }
                          >
                            {Math.round((srcSize[0] * srcSize[1]) / 10000).toLocaleString()}만 화소
                          </span>
                        </>
                      )}
                    </p>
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
                              {shown.model} · {shown.width}×{shown.height}px · {shown.seconds}초 (
                              {shown.stages.map(([label, sec]) => `${label} ${sec}`).join(" · ")})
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
                누르면 화면 가득 크게 본다(가운데에 보이는 결과는 바꾸지 않는다) */}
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
              {results.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  편집하면 여기에 쌓입니다. 누르면 화면 가득 봅니다.
                </p>
              )}
              <div className="flex flex-wrap gap-3 landscape:lg:flex-col landscape:lg:flex-nowrap">
                {[...results].reverse().map((r) => (
                  <div key={r.id} className="relative">
                    <button
                      onClick={() => setZoomId(r.id)}
                      aria-pressed={r.id === shownId}
                      title={r.prompt}
                      className={`w-28 space-y-1 rounded-lg border p-1 text-left cursor-zoom-in active:scale-95 transition-transform landscape:lg:w-full ${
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
              action={
                <button onClick={() => setLibraryOpen(true)} className={SMALL_BUTTON}>
                  저장한 지시문{saved.length > 0 && ` ${saved.length}`}
                </button>
              }
            />
            <div className="flex flex-wrap items-center gap-3 landscape:lg:mt-auto">
              <button
                onClick={() => void run()}
                disabled={!file || !change || !picked?.ready || running}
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

      {/* 화면 가득 크게 보기 — 아무 곳이나 누르거나 Esc 로 닫는다 */}
      {zoomed && (
        <div
          role="dialog"
          aria-label={`${zoomed.model} 결과 크게 보기`}
          onClick={() => setZoomId(null)}
          className="fixed inset-0 z-50 flex cursor-zoom-out flex-col gap-2 bg-background/95 p-3"
        >
          <p className="text-sm font-semibold tracking-tight">
            {zoomed.model}{" "}
            <span className="font-normal text-muted-foreground">
              {zoomed.seconds}초 · {zoomed.settings}
            </span>
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={zoomed.image}
            alt={`${zoomed.model} 결과`}
            className="min-h-0 w-full flex-1 object-contain"
          />
        </div>
      )}
    </div>
  );
}
