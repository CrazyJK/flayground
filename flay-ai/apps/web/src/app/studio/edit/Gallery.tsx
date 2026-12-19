"use client";

import { type MouseEvent, useEffect, useRef, useState } from "react";
import {
  type GalleryMessage,
  GALLERY_CHANNEL,
  notifyGallery,
  PARAM_TEXT,
  REDO_MESSAGE,
  REDO_REPLY,
  type RedoMessage,
  type RedoReply,
} from "./editApi";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";

const SMALL_BUTTON =
  "rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform disabled:cursor-not-allowed disabled:opacity-40";
// 자세히 보기에서 그림 위에 겹치는 동그란 아이콘 버튼 — 하는 일은 툴팁(title)으로 알린다. 테두리 색은 쓰는 곳에서 정한다
const ROUND_BUTTON =
  "flex size-9 cursor-pointer items-center justify-center rounded-full border bg-card text-sm transition-transform active:scale-95";
// 아이콘 버튼 안의 SVG 공통 속성 — 선으로 그린 24칸 아이콘, 색은 버튼의 글자색을 따른다
const ICON = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;
const FIELD =
  "rounded-full border border-border bg-card px-3 py-1.5 text-sm outline-none focus:border-primary";
export const WHEEL_GAP_MS = 200; // 휠로 그림을 넘긴 뒤 다음 넘김까지 기다리는 시간 — 한 번 굴림에 여러 장 넘어가지 않게
const REPLY_WAIT_MS = 500; // 다시 만들기를 보낸 뒤 연 화면의 답을 기다리는 시간 — 넘으면 연 화면이 없다고 본다
const VIEW_KEY = "flayai-gallery-view"; // 보기 설정(정렬·보기 방식·그림 크기)을 기억하는 localStorage 키
const ZOOM_MAX = 8; // 자세히 보기에서 그림을 확대하는 한도(배)
const ZOOM_STEP = 1.2; // 휠 한 칸의 확대 배율
const SIZE_MIN = 120; // 격자 칸의 최소 너비(px) 슬라이더 범위
const SIZE_MAX = 360;
const NO_MODEL = "-"; // 모델 필터에서 만든 정보가 없는 결과를 가리키는 값(모델 이름과 겹치지 않는다)
const SORT_TEXT: Record<SortKey, string> = { created: "만든 때", name: "이름", model: "모델" };
const ORIGIN_TEXT: Record<Origin, string> = { edit: "지시 편집", merge: "사진 합성" };

/** 정렬 기준 — 만든 때 · 파일 이름 · 모델 이름 */
type SortKey = "created" | "name" | "model";
/** 결과를 만든 화면 */
type Origin = "edit" | "merge";
/** 기억하는 보기 설정 — sort·desc 는 정렬 열과 방향(true = 내림), view 는 격자/목록, size 는 격자 칸의 최소 너비(px) */
type ViewPrefs = { sort: SortKey; desc: boolean; view: "grid" | "list"; size: number };

const DEFAULT_PREFS: ViewPrefs = { sort: "created", desc: true, view: "grid", size: 150 };

/**
 * 서버 저장 폴더의 결과 하나 — file·created·favorite(favorite 폴더에 있는지)는 늘 있고, 나머지(만든 정보)는 정보 파일이 있는 결과에만 있다.
 * options 는 만들 때 쓴 값(값 이름 -> 값), source 는 서버가 보관한 원본 사진의 이름, source_name 은 올린 파일 이름.
 * source2·source2_name 은 둘째 그림, merge 는 사진 합성 화면의 상태와 원본 이름 — 둘 중 하나라도 있으면 사진 합성으로 만든 결과다
 */
export type StoredResult = {
  file: string;
  created: string;
  favorite: boolean;
  model?: string;
  label?: string;
  change?: string;
  keep?: string;
  seed?: number;
  options?: Record<string, number>;
  lora?: string;
  loras?: { name: string; strength: number }[];
  source?: string;
  source_name?: string;
  source2?: string;
  source2_name?: string;
  merge?: Record<string, unknown>;
  width?: number;
  height?: number;
  seconds?: number;
};

/**
 * 결과 그림의 주소.
 * @param file 결과 파일 이름
 * @returns 서버가 그 파일을 주는 주소
 */
const resultUrl = (file: string) =>
  `${API_BASE}/api/photo/edit/results/${encodeURIComponent(file)}`;

/**
 * 결과를 만든 화면.
 * @param r 결과
 * @returns 사진 합성(merge·source2 가 있다) · 지시 편집(그 밖에 만든 정보가 있다) · 정보가 없으면 null
 */
const originOf = (r: StoredResult): Origin | null =>
  r.merge || r.source2 ? "merge" : r.model ? "edit" : null;

/**
 * 확대한 그림을 옮긴 거리를 칸 안에 남게 자른다 — 배율이 1이면 0.
 * @param v 옮긴 거리(px, 칸 가운데 기준)
 * @param z 배율
 * @param size 칸의 그 방향 길이(px)
 * @returns 자른 거리
 */
const clampPan = (v: number, z: number, size: number) => {
  const lim = ((z - 1) * size) / 2;
  return Math.max(-lim, Math.min(lim, v));
};

/**
 * 갤러리 — 서버 저장 폴더에 있는 편집 결과를 전부 보여 준다(팝업 창 /studio/gallery 를 가득 채운다).
 * 위의 도구 막대에서 이름 검색·모델·만든 화면·favorite 필터(모두 겹쳐 적용), 정렬(만든 때·이름·모델, 오름/내림),
 * 보기 방식(격자·목록 표), 격자 그림 크기를 고른다. 정렬·보기 방식·그림 크기는 브라우저가 기억한다.
 * 여러 건 선택 — Ctrl(⌘)+클릭 = 토글, Shift+클릭 = 마지막으로 토글한 건부터 범위, 체크박스, Ctrl(⌘)+A = 보이는 것 전체,
 * Delete = 선택한 것 지우기 — 하면 선택 막대에서 한꺼번에 지우거나 favorite 로 옮긴다(한 건씩 차례로 요청). 선택은 보이는
 * 목록 기준이라 필터로 가려지거나 지워진 건은 빠진다.
 * 다른 창(지시 편집·사진 합성·다른 갤러리)이 GALLERY_CHANNEL 로 알린 결과의 생성·지우기·favorite 이동을 바로 반영한다.
 * 그림을 누르면 그 결과만 창 가득 크게 보이고(제목·필터 줄은 가린다), 오른쪽 아래에 동그란 SVG 아이콘 버튼(다시 만들기(강조색
 * 화살표) · favorite 로 이동(주황색 별 — 옮긴 것은 채운 별) · 지우기(붉은색 휴지통) · 목록으로 · 만든 정보(!) — 이름은
 * 툴팁, 원 테두리는 모두 같은 색)이 늘 떠 있으며, ! 를 누르면 만든 정보(모델·쓴
 * 값·시드·LoRA·지시문)가 그림 위에 겹쳐 보이며(원본 사진은 보이지 않는다),
 * 방향키를 누르면 이전(← ↑)·다음(→ ↓) 결과로 넘어가고, 오른쪽 위에 보이는 목록에서 몇 번째인지(4/20) 나온다. 그림 위의
 * 휠은 포인터 자리를 기준으로 확대·축소(1~8배)하고, 확대한 뒤에는 끌어서 옮긴다 — 다른 결과로 넘기면 처음 크기로 돌아간다.
 * "favorite 로 이동"은 파일을 서버의 favorite 폴더로 옮기고(목록과 자세히 보기의 별이 주황색 — warning 토큰 — 으로 채워져 보인다) 다시 누르면 저장 폴더로 되돌린다.
 * 이전·다음과 지운 뒤 넘어가는 결과는 정렬·필터를 거친 보이는 순서를 따른다.
 * "이 설정으로 다시 만들기"는 그 결과를 갤러리를 (마지막으로) 연 화면에 보내고(window.opener), 그 화면이 지시 편집
 * 화면에(사진 합성으로 만든 결과는 사진 합성 화면에) 채운다. 답이 없으면 연 화면이 없다고 알린다.
 * "지우기"는 저장된 파일을 지운다.
 * 만든 정보가 없는 결과(정보를 적기 전에 만든 파일)는 그림만 보고 지울 수 있다.
 * Esc 는 자세히 보기에서 목록으로, 목록에서는 선택 해제(창은 닫지 않는다).
 */
export default function Gallery() {
  const [items, setItems] = useState<StoredResult[] | null>(null);
  const [saveDir, setSaveDir] = useState(""); // 서버의 저장 폴더(안내용)
  const [openFile, setOpenFile] = useState<string | null>(null); // 자세히 보는 결과의 파일 이름
  const [onlyFavorite, setOnlyFavorite] = useState(false); // favorite 폴더의 결과만 보는지
  const [query, setQuery] = useState(""); // 파일 이름 검색어
  const [modelFilter, setModelFilter] = useState(""); // 빈 값 = 전체, NO_MODEL = 정보 없음, 그 밖 = 모델 이름
  const [originFilter, setOriginFilter] = useState<Origin | "">(""); // 빈 값 = 전체
  const [prefs, setPrefs] = useState<ViewPrefs>(DEFAULT_PREFS);
  const [selected, setSelected] = useState<Set<string>>(new Set()); // 선택한 결과의 파일 이름
  const [busy, setBusy] = useState(""); // 한꺼번에 처리하는 중의 진행 표시(빈 값 = 쉬는 중)
  const [error, setError] = useState("");
  const [infoOpen, setInfoOpen] = useState(false); // 자세히 보기에서 만든 정보를 펴 두었는지
  // 자세히 보기의 확대 — z 는 배율, x·y 는 옮긴 거리(px). 어느 결과에 한 확대인지 함께 두어 다른 결과로 넘기면 풀린다
  const [zoomed, setZoomed] = useState({ file: "", z: 1, x: 0, y: 0 });

  const panFrom = useRef<{ px: number; py: number; x: number; y: number } | null>(null); // 확대한 그림을 끄는 중
  const replied = useRef(false); // 마지막으로 보낸 다시 만들기에 연 화면이 답했는지
  const anchor = useRef<string | null>(null); // Shift 범위 선택의 시작 — 마지막으로 토글한 결과의 파일 이름

  // 보이는 목록 — 필터(favorite·이름·모델·만든 화면)를 모두 거친 뒤 정렬한다. 같은 값끼리는 만든 때 순서
  const needle = query.trim().toLowerCase();
  const dir = prefs.desc ? -1 : 1;
  const sortValue = (r: StoredResult) =>
    prefs.sort === "name" ? r.file : prefs.sort === "model" ? (r.model ?? "") : r.created;
  const shown = (items ?? [])
    .filter(
      (r) =>
        (!onlyFavorite || r.favorite) &&
        (!needle || r.file.toLowerCase().includes(needle)) &&
        (!modelFilter || (r.model ?? NO_MODEL) === modelFilter) &&
        (!originFilter || originOf(r) === originFilter)
    )
    .sort(
      (a, b) =>
        dir *
        (sortValue(a).localeCompare(sortValue(b), undefined, { numeric: true }) ||
          a.created.localeCompare(b.created))
    );
  const models = [...new Set((items ?? []).map((r) => r.model ?? NO_MODEL))].sort(); // 모델 필터의 항목
  const open = items?.find((r) => r.file === openFile) ?? null;
  const picked = shown.filter((r) => selected.has(r.file)); // 선택한 결과(보이는 순서)

  // 선택은 보이는 목록 기준 — 필터로 가려지거나 지워진 건은 선택에서 뺀다(렌더 중 조정, 맞춰지면 멈춘다)
  if (items && picked.length !== selected.size) setSelected(new Set(picked.map((r) => r.file)));

  // 자세히 보기의 아이콘 버튼 이름 — 툴팁과 aria-label 이 함께 쓴다
  const redoText =
    open?.merge || open?.source2 ? "사진 합성에서 다시 만들기" : "이 설정으로 다시 만들기";
  const favoriteText = open?.favorite ? "favorite 에서 빼기" : "favorite 로 이동";
  // 지금 보는 결과의 확대 — 다른 결과에 한 확대는 풀린 것으로 본다
  const zoom = zoomed.file === openFile ? zoomed : { z: 1, x: 0, y: 0 };

  /**
   * 자세히 보는 결과를 보이는 목록에서 앞뒤로 옮긴다 — 끝에서는 그대로 둔다.
   * @param delta -1 = 이전(보이는 순서의 앞), 1 = 다음
   */
  function step(delta: number) {
    const next = shown[shown.findIndex((r) => r.file === openFile) + delta];
    if (open && next) setOpenFile(next.file);
  }

  /**
   * 보기 설정을 바꾸고 브라우저에 기억한다.
   * @param patch 바꿀 설정
   */
  function changePrefs(patch: Partial<ViewPrefs>) {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    window.localStorage.setItem(VIEW_KEY, JSON.stringify(next));
  }

  /**
   * 정렬 열을 고른다 — 지금 정렬 열을 다시 고르면 방향을 뒤집고, 새 열은 만든 때면 내림·그 밖이면 오름으로 시작한다.
   * @param sort 정렬 열
   */
  function sortBy(sort: SortKey) {
    changePrefs(sort === prefs.sort ? { desc: !prefs.desc } : { sort, desc: sort === "created" });
  }

  /**
   * 결과(그림·행)를 누른 것을 처리한다 — 그냥 누르면 자세히 보기, Ctrl(⌘) 이면 선택 토글, Shift 면 범위 선택.
   * @param e 마우스 이벤트(보조 키를 읽는다)
   * @param r 누른 결과
   */
  function pick(e: MouseEvent, r: StoredResult) {
    if (e.shiftKey || e.ctrlKey || e.metaKey) check(r, e.shiftKey);
    else setOpenFile(r.file);
  }

  /**
   * 선택을 바꾼다 — range 이고 범위의 시작이 보이면 시작부터 이 결과까지(보이는 순서) 선택에 더하고(시작은 그대로),
   * 아니면 이 결과를 토글하고 범위의 시작으로 삼는다.
   * @param r 대상 결과
   * @param range Shift 를 눌렀는지
   */
  function check(r: StoredResult, range: boolean) {
    const files = new Set(picked.map((x) => x.file));
    const from = range ? shown.findIndex((x) => x.file === anchor.current) : -1;
    if (from >= 0) {
      const to = shown.indexOf(r);
      for (const x of shown.slice(Math.min(from, to), Math.max(from, to) + 1)) files.add(x.file);
    } else {
      if (files.has(r.file)) files.delete(r.file);
      else files.add(r.file);
      anchor.current = r.file;
    }
    setSelected(files);
  }

  // 보기 설정 되살리기 — 마운트 후에 읽는다(SSR 하이드레이션 불일치 방지)
  useEffect(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem(VIEW_KEY) ?? "{}") as Partial<ViewPrefs>;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPrefs({ ...DEFAULT_PREFS, ...stored });
    } catch {
      // 깨진 값이면 처음 값 그대로
    }
  }, []);

  // 결과 목록과 저장 폴더를 받고, 다른 창의 알림과 연 화면의 다시 만들기 답을 받는다
  useEffect(() => {
    const load = () =>
      fetch(`${API_BASE}/api/photo/edit/results`)
        .then((r) => r.json())
        .then((j: { results: StoredResult[] }) => setItems(j.results))
        .catch(() => setError("결과 목록을 가져오지 못했습니다(API 서버 확인)"));
    void load();
    fetch(`${API_BASE}/api/photo/edit/models`)
      .then((r) => r.json())
      .then((j: { save_dir: string }) => setSaveDir(j.save_dir))
      .catch(() => {});
    // 새 결과는 목록을 다시 받고(보던 자세히 보기·필터는 그대로), 지운 결과·favorite 이동은 서버에 묻지 않고 반영한다
    const channel = new BroadcastChannel(GALLERY_CHANNEL);
    channel.onmessage = (e: MessageEvent<GalleryMessage>) => {
      const msg = e.data;
      if (msg.type === "added") void load();
      else if (msg.type === "deleted") {
        setItems((list) => list && list.filter((x) => x.file !== msg.file));
        setOpenFile((f) => (f === msg.file ? null : f));
      } else
        setItems(
          (list) =>
            list && list.map((x) => (x.file === msg.file ? { ...x, favorite: msg.on } : x))
        );
    };
    const onReply = (e: MessageEvent<RedoReply>) => {
      if (e.origin !== window.location.origin || e.data?.type !== REDO_REPLY) return;
      replied.current = true;
      setError(e.data.note);
    };
    window.addEventListener("message", onReply);
    return () => {
      channel.close();
      window.removeEventListener("message", onReply);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 글을 적는 칸(검색 칸·select)에서는 Ctrl+A·Delete 를 브라우저에 맡긴다
      const t = e.target;
      const typing =
        t instanceof HTMLTextAreaElement ||
        t instanceof HTMLSelectElement ||
        (t instanceof HTMLInputElement && t.type !== "checkbox" && t.type !== "range");
      if (e.key === "Escape") {
        if (typing && t instanceof HTMLInputElement && t.value) return; // 검색 칸의 글은 브라우저가 지운다
        if (openFile) setOpenFile(null);
        else if (picked.length > 0) setSelected(new Set());
      } else if (!openFile && !typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelected(new Set(shown.map((r) => r.file)));
      } else if (!openFile && !typing && e.key === "Delete" && picked.length > 0) {
        e.preventDefault();
        void removeMany();
      } else if (openFile && (e.key === "ArrowLeft" || e.key === "ArrowUp")) {
        e.preventDefault();
        step(-1);
      } else if (openFile && (e.key === "ArrowRight" || e.key === "ArrowDown")) {
        e.preventDefault();
        step(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /**
   * 결과 하나를 지운다 — 저장 폴더의 파일도 함께 지운다(되돌릴 수 없다). 자세히 보던 결과면 목록으로 돌아가지 않고
   * 보이는 목록의 다음 결과(마지막이었으면 이전 결과, 남은 것이 없으면 목록)를 보여 준다.
   * @param r 지울 결과
   */
  async function remove(r: StoredResult) {
    if (!window.confirm(`${r.file} 을(를) 지울까요? 저장된 파일도 지웁니다.`)) return;
    const at = shown.findIndex((x) => x.file === r.file);
    const next = shown[at + 1] ?? shown[at - 1];
    try {
      await deleteResult(r.file);
    } catch (e) {
      setError(`지우지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    setOpenFile((f) => (f === r.file ? (next?.file ?? null) : f));
    setError("");
  }

  /**
   * 결과 파일 하나를 서버에서 지우고 목록·선택에서 뺀 뒤 다른 창에 알린다(404 = 이미 없다 — 목록에서만 뺀다).
   * @param file 지울 결과의 파일 이름
   * @throws 서버가 지우지 못했을 때
   */
  async function deleteResult(file: string) {
    const res = await fetch(resultUrl(file), { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    setItems((list) => list && list.filter((x) => x.file !== file));
    notifyGallery({ type: "deleted", file });
  }

  /**
   * 결과를 favorite 폴더로 옮기거나, 이미 거기 있으면 저장 폴더로 되돌린다.
   * @param r 옮길 결과
   */
  async function toggleFavorite(r: StoredResult) {
    try {
      await moveFavorite(r.file, !r.favorite);
    } catch (e) {
      setError(`옮기지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    setError("");
  }

  /**
   * 결과 파일을 favorite 폴더로 옮기거나(on) 저장 폴더로 되돌리고, 목록에 반영한 뒤 다른 창에 알린다.
   * @param file 옮길 결과의 파일 이름
   * @param on true = favorite 로 이동, false = 되돌리기
   * @throws 서버가 옮기지 못했을 때
   */
  async function moveFavorite(file: string, on: boolean) {
    const res = await fetch(`${resultUrl(file)}/favorite`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ on }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    setItems(
      (list) => list && list.map((x) => (x.file === file ? { ...x, favorite: on } : x))
    );
    notifyGallery({ type: "favorite", file, on });
  }

  /**
   * 선택한 결과를 한꺼번에 지운다 — 한 번 확인한 뒤 한 건씩 차례로 요청하고(서버가 건마다 원본 정리를 위해 전체 목록을
   * 훑으므로 동시에 보내지 않는다) 진행을 보이며, 실패한 건은 남겨 끝에 몇 건인지 알린다.
   */
  async function removeMany() {
    const list = picked;
    if (busy || list.length === 0) return;
    if (!window.confirm(`선택한 ${list.length}개를 지울까요? 저장된 파일도 지웁니다(되돌릴 수 없습니다).`))
      return;
    let failed = 0;
    for (const [i, r] of list.entries()) {
      setBusy(`지우는 중 ${i + 1}/${list.length}`);
      await deleteResult(r.file).catch(() => failed++);
    }
    setBusy("");
    setError(failed ? `${failed}건을 지우지 못했습니다` : "");
  }

  /**
   * 선택한 결과를 한꺼번에 favorite 로 옮기거나 되돌린다 — 이미 그 상태인 건은 건너뛰고 한 건씩 차례로 요청한다.
   * @param on true = favorite 로 이동, false = 되돌리기
   */
  async function favoriteMany(on: boolean) {
    const list = picked.filter((r) => r.favorite !== on);
    if (busy || list.length === 0) return;
    let failed = 0;
    for (const [i, r] of list.entries()) {
      setBusy(`옮기는 중 ${i + 1}/${list.length}`);
      await moveFavorite(r.file, on).catch(() => failed++);
    }
    setBusy("");
    setError(failed ? `${failed}건을 옮기지 못했습니다` : "");
  }

  /**
   * 고른 결과의 다시 만들기를 갤러리를 연 화면에 보낸다 — 잠깐 기다려 답이 없으면(연 화면이 닫혔거나 다른 페이지로
   * 갔다) 연 화면이 없다고 알린다. 받은 화면의 안내(도는 중이라 바꾸지 않았다 등)는 답과 함께 와 오류 자리에 보인다.
   * @param item 다시 만들 결과(만든 정보가 있는 것)
   */
  function redo(item: StoredResult) {
    const msg: RedoMessage = { type: REDO_MESSAGE, item };
    replied.current = false;
    (window.opener as Window | null)?.postMessage(msg, window.location.origin);
    window.setTimeout(() => {
      if (!replied.current)
        setError("갤러리를 연 화면이 없습니다 — 지시 편집이나 사진 합성에서 갤러리를 다시 열어 주세요");
    }, REPLY_WAIT_MS);
  }

  /**
   * 목록 표의 정렬할 수 있는 열 제목 — 누르면 그 열로 정렬하고 다시 누르면 방향을 뒤집는다. 지금 정렬 열에는 방향을 표시한다.
   * @param k 정렬 열
   * @returns 표 제목 칸
   */
  function sortHead(k: SortKey) {
    const now = prefs.sort === k;
    return (
      <th
        aria-sort={now ? (prefs.desc ? "descending" : "ascending") : "none"}
        className="p-2 font-normal"
      >
        <button
          onClick={() => sortBy(k)}
          className={`cursor-pointer hover:text-foreground ${now ? "text-primary" : ""}`}
        >
          {SORT_TEXT[k]} {now && (prefs.desc ? "▼" : "▲")}
        </button>
      </th>
    );
  }

  return (
    <main
      aria-label="갤러리"
      className={`flex min-h-0 flex-1 flex-col gap-4 ${open ? "p-2" : "p-5"}`}
    >
      {/* 도구 막대 — 목록만 스크롤되므로 늘 위에 붙어 있다. 자세히 보기에서는 그림이 창을 다 쓰게 가린다 */}
      <div className={`flex flex-wrap items-center gap-3 ${open ? "hidden" : ""}`}>
        <h1 className="text-lg font-semibold tracking-tight">갤러리</h1>
        <p className="min-w-0 flex-1 break-all text-xs text-muted-foreground tabular-nums">
          {items ? `${shown.length}/${items.length}장` : "불러오는 중"} · 저장 폴더: {saveDir}
        </p>
        {busy && <p className="text-xs text-muted-foreground tabular-nums">{busy}</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
      </div>
      {open ? null : (
        <div className="-mt-1 flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="이름 검색"
            aria-label="파일 이름 검색"
            spellCheck={false}
            className={`${FIELD} w-48`}
          />
          <select
            value={modelFilter}
            onChange={(e) => setModelFilter(e.target.value)}
            aria-label="모델 필터"
            className={`${FIELD} ${modelFilter ? "border-primary text-primary" : ""}`}
          >
            <option value="">모든 모델</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m === NO_MODEL ? "정보 없음" : m}
              </option>
            ))}
          </select>
          <select
            value={originFilter}
            onChange={(e) => setOriginFilter(e.target.value as Origin | "")}
            aria-label="만든 화면 필터"
            className={`${FIELD} ${originFilter ? "border-primary text-primary" : ""}`}
          >
            <option value="">모든 화면</option>
            <option value="edit">{ORIGIN_TEXT.edit}</option>
            <option value="merge">{ORIGIN_TEXT.merge}</option>
          </select>
          <button
            onClick={() => setOnlyFavorite(!onlyFavorite)}
            aria-pressed={onlyFavorite}
            title="favorite 폴더로 옮긴 결과만 봅니다"
            className={`${SMALL_BUTTON} ${onlyFavorite ? "border-primary text-primary" : ""}`}
          >
            ★ favorite 만
          </button>
          <select
            value={prefs.sort}
            onChange={(e) => sortBy(e.target.value as SortKey)}
            aria-label="정렬 기준"
            className={FIELD}
          >
            {(Object.keys(SORT_TEXT) as SortKey[]).map((k) => (
              <option key={k} value={k}>
                {SORT_TEXT[k]} 순
              </option>
            ))}
          </select>
          <button
            onClick={() => changePrefs({ desc: !prefs.desc })}
            title="정렬 방향을 뒤집습니다"
            className={SMALL_BUTTON}
          >
            {prefs.desc ? "↓ 내림" : "↑ 오름"}
          </button>
          <div role="group" aria-label="보기 방식" className="flex gap-1">
            {(["grid", "list"] as const).map((v) => (
              <button
                key={v}
                onClick={() => changePrefs({ view: v })}
                aria-pressed={prefs.view === v}
                className={`${SMALL_BUTTON} ${prefs.view === v ? "border-primary text-primary" : ""}`}
              >
                {v === "grid" ? "격자" : "목록"}
              </button>
            ))}
          </div>
          {prefs.view === "grid" && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              크기
              <input
                type="range"
                min={SIZE_MIN}
                max={SIZE_MAX}
                step={10}
                value={prefs.size}
                onChange={(e) => changePrefs({ size: Number(e.target.value) })}
                className="w-28 accent-primary"
              />
            </label>
          )}
        </div>
      )}

      {/* 선택 막대 — 하나 이상 선택했을 때 */}
      {!open && picked.length > 0 && (
        <div className="-mt-1 flex flex-wrap items-center gap-2 rounded-[18px] bg-muted px-4 py-2 text-sm">
          <span className="tabular-nums">{picked.length}개 선택</span>
          <button
            onClick={() => setSelected(new Set(shown.map((r) => r.file)))}
            disabled={!!busy || picked.length === shown.length}
            className={SMALL_BUTTON}
          >
            전체 선택
          </button>
          <button onClick={() => setSelected(new Set())} disabled={!!busy} className={SMALL_BUTTON}>
            선택 해제
          </button>
          <button
            onClick={() => void favoriteMany(true)}
            disabled={!!busy || picked.every((r) => r.favorite)}
            className={SMALL_BUTTON}
          >
            ☆ favorite 로 이동
          </button>
          <button
            onClick={() => void favoriteMany(false)}
            disabled={!!busy || !picked.some((r) => r.favorite)}
            className={SMALL_BUTTON}
          >
            ★ favorite 에서 되돌리기
          </button>
          <button onClick={() => void removeMany()} disabled={!!busy} className={SMALL_BUTTON}>
            지우기
          </button>
        </div>
      )}

      {/* 자세히 보기 — 그림이 창을 가득 쓴다. 그림 위의 휠은 포인터 자리를 기준으로 확대·축소하고 확대한 뒤에는 끌어서
          옮긴다. 아이콘 버튼은 오른쪽 아래에 늘 떠 있고, 만든 정보는 그중 ! 를 누르면 그림 위에 겹쳐 보인다(겹친 것들은
          그림 위에서도 읽히게 bg-card) */}
      {open && (
        <div
          onWheel={(e) => {
            // 포인터 아래의 그림 자리가 확대한 뒤에도 포인터 아래에 오게 옮긴 거리를 다시 잡는다(칸 가운데가 원점)
            const r = e.currentTarget.getBoundingClientRect();
            const [mx, my] = [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2];
            const z = Math.min(ZOOM_MAX, Math.max(1, zoom.z * (e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP)));
            const k = z / zoom.z;
            setZoomed({
              file: open.file,
              z,
              x: clampPan(mx - (mx - zoom.x) * k, z, r.width),
              y: clampPan(my - (my - zoom.y) * k, z, r.height),
            });
          }}
          onPointerDown={(e) => {
            // 확대한 그림만 끈다 — 겹친 버튼·정보 위에서는 시작하지 않는다
            if (zoom.z === 1 || e.button !== 0 || !(e.target instanceof HTMLImageElement)) return;
            panFrom.current = { px: e.clientX, py: e.clientY, x: zoom.x, y: zoom.y };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const from = panFrom.current;
            if (!from) return;
            const r = e.currentTarget.getBoundingClientRect();
            setZoomed({
              ...zoom,
              file: open.file,
              x: clampPan(from.x + e.clientX - from.px, zoom.z, r.width),
              y: clampPan(from.y + e.clientY - from.py, zoom.z, r.height),
            });
          }}
          onPointerUp={() => (panFrom.current = null)}
          onPointerCancel={() => (panFrom.current = null)}
          className="group relative flex min-h-0 flex-1 touch-none select-none items-center justify-center overflow-hidden rounded-[18px] border border-border bg-muted"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={resultUrl(open.file)}
            alt="편집 결과"
            draggable={false}
            style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.z})` }}
            className={`max-h-full max-w-full rounded-[18px] object-contain ${zoom.z > 1 ? "cursor-grab" : ""}`}
          />
          {shown.includes(open) && (
            <p className="absolute right-3 top-3 rounded-lg border border-border bg-card px-2 py-1 text-xs tabular-nums text-muted-foreground">
              {shown.indexOf(open) + 1}/{shown.length}
            </p>
          )}
          {(busy || error) && (
            <p
              className={`absolute left-3 top-3 max-w-[60%] rounded-lg border border-border bg-card px-3 py-1.5 text-xs ${error ? "text-destructive" : "text-muted-foreground"}`}
            >
              {error || busy}
            </p>
          )}
          {infoOpen && (
            <div
              onWheel={(e) => e.stopPropagation()}
              className="absolute bottom-14 right-3 max-h-[60%] w-[min(40rem,calc(100%-1.5rem))] space-y-1 overflow-y-auto rounded-[18px] border border-border bg-card p-4 text-xs text-muted-foreground"
            >
            <p className="break-all tabular-nums">
              {/* 필터에서 빠진 결과(보는 중에 favorite 에서 뺀 것)는 순번 없이 보인다 */}
              {shown.includes(open) && `${shown.indexOf(open) + 1}/${shown.length} · `}
              {open.file} ·{" "}
              {open.created.replace("T", " ")}
              {open.model &&
                ` · ${open.label} · ${open.width}×${open.height}px · ${open.seconds}초`}
            </p>
            {open.model ? (
              <>
                <p className="break-all tabular-nums">
                  {[
                    ...Object.entries(open.options ?? {}).map(
                      ([name, value]) => `${PARAM_TEXT[name]?.label ?? name} ${value}`
                    ),
                    `시드 ${open.seed}`,
                    ...(open.lora ? [`기본 LoRA ${open.lora.replace(/\.safetensors$/, "")}`] : []),
                    ...(open.loras ?? []).map(
                      (l) => `LoRA ${l.name.replace(/\.safetensors$/, "")} ${l.strength}`
                    ),
                  ].join(" · ")}
                </p>
                <p className="whitespace-pre-wrap break-words">
                  <span className="text-foreground">바꿀 것</span> {open.change}
                </p>
                {open.keep && (
                  <p className="whitespace-pre-wrap break-words">
                    <span className="text-foreground">지킬 것</span> {open.keep}
                  </p>
                )}
              </>
            ) : (
              <p>만든 정보가 없는 결과입니다. 이 결과의 설정으로는 다시 만들 수 없습니다.</p>
            )}
            </div>
          )}
          <div className="absolute bottom-3 right-3 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center justify-end gap-2">
            <button
              onClick={() => redo(open)}
              disabled={!open.model || !open.source}
              aria-label={redoText}
              title={`${redoText} — ${
                open.merge || open.source2
                  ? "배경·대상 사진과 합성 화면의 설정·모델·LoRA 를 사진 합성 화면에 채웁니다"
                  : "원본 사진·모델·값·시드·LoRA·지시문을 지시 편집 화면에 채웁니다"
              }`}
              className={`${ROUND_BUTTON} border-border text-primary disabled:cursor-not-allowed disabled:text-muted-foreground disabled:opacity-40`}
            >
              <svg {...ICON} strokeWidth={2.75}>
                <path d="M23 4v6h-6" />
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
              </svg>
            </button>
            <button
              onClick={() => void toggleFavorite(open)}
              aria-label={favoriteText}
              title={`${favoriteText} — ${
                open.favorite
                  ? "파일을 저장 폴더로 되돌립니다"
                  : "파일을 저장 폴더 아래 favorite 폴더로 옮깁니다"
              }`}
              className={`${ROUND_BUTTON} border-border text-warning`}
            >
              <svg {...ICON} fill={open.favorite ? "currentColor" : "none"}>
                <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
              </svg>
            </button>
            <button
              onClick={() => void remove(open)}
              aria-label="지우기"
              title="지우기 — 저장된 파일도 지웁니다"
              className={`${ROUND_BUTTON} border-border text-destructive`}
            >
              <svg {...ICON}>
                <path d="M3 6h18" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                <path d="M10 11v6M14 11v6" />
              </svg>
            </button>
            <button
              onClick={() => setOpenFile(null)}
              aria-label="목록으로"
              title="목록으로 (Esc)"
              className={`${ROUND_BUTTON} border-border`}
            >
              <svg {...ICON}>
                <rect x="3" y="3" width="7" height="7" />
                <rect x="14" y="3" width="7" height="7" />
                <rect x="3" y="14" width="7" height="7" />
                <rect x="14" y="14" width="7" height="7" />
              </svg>
            </button>
            <button
              onClick={() => setInfoOpen(!infoOpen)}
              aria-pressed={infoOpen}
              aria-label="만든 정보"
              title="만든 정보를 보이거나 가립니다"
              className={`${ROUND_BUTTON} ${infoOpen ? "border-primary text-primary" : "border-border"}`}
            >
              <svg {...ICON}>
                <path d="M12 5v9M12 18.5v.01" />
              </svg>
            </button>
          </div>
        </div>
      )}

      {/* 목록 — 보이는 것만 그림을 불러온다. Shift 클릭이 글자를 긁지 않게 select-none */}
      {!open && items && (
        <div className="min-h-0 flex-1 select-none overflow-y-auto">
          {shown.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {items.length === 0 ? "저장된 결과가 없습니다." : "조건에 맞는 결과가 없습니다."}
            </p>
          )}
          {prefs.view === "grid" ? (
            <div
              className="grid gap-3"
              style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${prefs.size}px, 1fr))` }}
            >
              {shown.map((r) => {
                const on = selected.has(r.file);
                return (
                  <div
                    key={r.file}
                    className={`group relative rounded-lg border p-1 active:scale-95 transition-transform ${on ? "border-primary ring-2 ring-primary" : "border-border"}`}
                  >
                    <button
                      onClick={(e) => pick(e, r)}
                      title={r.change ?? r.file}
                      className="block w-full space-y-1 text-left cursor-pointer"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={resultUrl(r.file)}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="aspect-[2/3] w-full rounded-md bg-muted object-cover object-top"
                      />
                      <span className="block truncate text-xs">
                        {r.favorite && <span className="text-warning">★ </span>}
                        {r.file}
                      </span>
                      <span className="block text-xs text-muted-foreground tabular-nums">
                        {r.created.replace("T", " ")}
                      </span>
                    </button>
                    {/* 선택 체크박스 — 마우스를 올렸거나 선택이 하나라도 있을 때 보인다 */}
                    <input
                      type="checkbox"
                      checked={on}
                      readOnly
                      onClick={(e) => check(r, e.shiftKey)}
                      aria-label={`${r.file} 선택`}
                      className={`absolute left-2.5 top-2.5 size-4 cursor-pointer accent-primary ${on || picked.length > 0 ? "" : "opacity-0 group-hover:opacity-100 focus:opacity-100"}`}
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-background text-left text-xs text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="w-8 p-2">
                    <input
                      type="checkbox"
                      checked={shown.length > 0 && picked.length === shown.length}
                      ref={(el) => {
                        if (el) el.indeterminate = picked.length > 0 && picked.length < shown.length;
                      }}
                      onChange={() =>
                        setSelected(
                          new Set(picked.length === shown.length ? [] : shown.map((r) => r.file))
                        )
                      }
                      aria-label="보이는 것 전체 선택"
                      className="cursor-pointer accent-primary"
                    />
                  </th>
                  <th className="w-12 p-2">
                    <span className="sr-only">그림</span>
                  </th>
                  {sortHead("name")}
                  {sortHead("model")}
                  <th className="p-2 font-normal">만든 화면</th>
                  <th className="p-2 font-normal">크기</th>
                  {sortHead("created")}
                  <th className="w-8 p-2 font-normal">★</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const on = selected.has(r.file);
                  const origin = originOf(r);
                  return (
                    <tr
                      key={r.file}
                      onClick={(e) => pick(e, r)}
                      title={r.change ?? r.file}
                      className={`cursor-pointer border-b border-border hover:bg-muted ${on ? "bg-muted ring-2 ring-inset ring-primary" : ""}`}
                    >
                      <td className="p-2" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={on}
                          readOnly
                          onClick={(e) => check(r, e.shiftKey)}
                          aria-label={`${r.file} 선택`}
                          className="cursor-pointer accent-primary"
                        />
                      </td>
                      <td className="p-1">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={resultUrl(r.file)}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          className="h-12 w-8 rounded bg-muted object-cover object-top"
                        />
                      </td>
                      <td className="max-w-0 truncate p-2">{r.file}</td>
                      <td className="p-2 text-muted-foreground">{r.model ?? "—"}</td>
                      <td className="p-2 text-muted-foreground">
                        {origin ? ORIGIN_TEXT[origin] : "—"}
                      </td>
                      <td className="whitespace-nowrap p-2 text-muted-foreground tabular-nums">
                        {r.width && r.height ? `${r.width}×${r.height}` : "—"}
                      </td>
                      <td className="whitespace-nowrap p-2 text-muted-foreground tabular-nums">
                        {r.created.replace("T", " ")}
                      </td>
                      <td className="p-2 text-warning">{r.favorite && "★"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </main>
  );
}
