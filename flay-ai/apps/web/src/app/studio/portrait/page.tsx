"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import AppHeader from "../../_components/AppHeader";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";
const API = `${API_BASE}/api/portrait`;

const SMALL_BUTTON =
  "rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform disabled:cursor-not-allowed disabled:opacity-40";
// 둘 중 하나를 고르는 버튼 — 고른 쪽을 강조색으로
const SWITCH_BUTTON = `${SMALL_BUTTON} aria-pressed:border-primary aria-pressed:text-primary`;
const PRIMARY_BUTTON =
  "rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] text-sm cursor-pointer active:scale-95 transition-transform disabled:cursor-not-allowed disabled:opacity-40";
const CARD = "rounded-[18px] bg-card border border-border p-4";
const HEADING = "text-sm font-semibold tracking-tight";

// 화면에서 숨긴 예전 흐름(기준 얼굴 · 훑기 · 후보 · 화질 개선 조합) — true 로 바꾸면 다시 보인다(코드는 그대로 둔다)
const LEGACY_UI: boolean = false;

// 소스 목록 필터 — 사진(JPG)이 있는 소스 · 영상(MOV)이 있는 소스. 라이브 포토는 둘 다에 든다
const FILTERS = [
  ["all", "전체"],
  ["image", "JPG"],
  ["video", "MOV"],
] as const;
type Filter = (typeof FILTERS)[number][0];

// 조합에 고를 수 있는 값과 화면 이름 — 값은 서버(POST /variants)와 약속한 것
const BRIGHTS: [number, string][] = [
  [0, "끔"],
  [1, "조금"],
  [2, "많이"],
];
const ENHANCES: [number, string][] = [
  [0, "끔"],
  [1, "크기 그대로"],
  [2, "2배"],
  [4, "4배"],
];
const FACE_LABELS: Record<string, string> = { gfpgan: "매끈하게", gpen: "또렷하게" };
const KIND_LABELS = { live: "라이브 포토", video: "영상", photo: "사진" } as const;

/** 소스 하나 — 라이브 포토는 같은 이름의 사진과 영상을 묶은 것. candidates 가 null 이면 아직 안 훑었다 */
type Source = {
  name: string;
  kind: keyof typeof KIND_LABELS;
  image: string | null;
  video: string | null;
  duration: number | null;
  candidates: number | null;
};
/** 기준 얼굴 하나 */
type Reference = { id: string; source: string; t: number | null };
/** 장면에서 찾은 얼굴 — box 는 [x, y, w, h] 0~1, sim 은 기준과의 유사도(기준이 없으면 null) */
type Face = { box: [number, number, number, number]; score: number; sim: number | null };
/** 후보 프레임 — t 가 null 이면 라이브 포토의 사진 */
type Candidate = {
  id: string;
  t: number | null;
  sim: number;
  size: number;
  sharp: number;
  frontal: number;
  score: number;
  width: number;
  height: number;
};
/** 만든 조합 하나 — message 가 있으면 그 조합은 만들지 못했다 */
type Variant = {
  key: string;
  bright: number;
  enhance: number;
  face: string;
  width?: number;
  height?: number;
  message?: string;
};
/** 뽑은 그림 하나 — id 는 누른 장면이 "scene", 라이브 포토의 사진이 "still", 영상 프레임이 f + 번호 */
type Pick = {
  id: string;
  t: number | null;
  width: number;
  height: number;
  sim: number | null;
  score: number | null;
  blurry?: boolean; // 같은 영상에서 뽑은 것 중 초점이 나갔거나 흔들린 그림
};
/** 소스에서 뽑아 둔 것 — point 는 누른 자리(0~1), t 는 누른 장면(null = 사진), picked 가 null 이면 아직 없다 */
type Picks = {
  picked: number | null;
  t: number | null;
  point: [number, number] | null;
  note: string;
  items: Pick[];
};
const NO_PICKS: Picks = { picked: null, t: null, point: null, note: "", items: [] };
/** 보관한 사진 */
/** 보관한 사진 — enhances 는 그 사진 크기에 쓸 수 있는 선명하게 값들, saved 는 개선 폴더에 저장한 조합 수 */
type Result = {
  file: string;
  size: number;
  created: number;
  enhances: number[];
  saved: number;
};
type Info = {
  sources: Source[];
  source_dir: string;
  result_dir: string;
  face_models: string[];
  margin: [number, number];
  max_variants: number;
  enhanced_dir: string;
};
type StreamEvent =
  | { type: "progress"; value: number; found: number }
  | ({ type: "done"; scanned?: number; candidates?: Candidate[] } & Partial<Picks>)
  | ({ type: "variant" } & Variant)
  | ({ type: "variant_error"; message: string } & Variant)
  | { type: "error"; message: string };
/** 크게 보기에 넘기는 그림 하나 — key 가 있으면 고르기 표시를 할 수 있다 */
type ZoomItem = { url: string; label: string; key?: string };

/**
 * 서버 응답이 실패면 그 사유를 담은 오류를 던진다.
 * @param r fetch 응답
 */
async function check(r: Response): Promise<Response> {
  if (r.ok) return r;
  const detail = await r
    .json()
    .then((j) => (typeof j.detail === "string" ? j.detail : ""))
    .catch(() => "");
  throw new Error(detail || (r.status === 422 ? "입력한 값을 확인하세요" : `HTTP ${r.status}`));
}

/**
 * JSON 을 주고받는 요청.
 * @param path /api/portrait 뒤의 경로
 * @param method HTTP 메서드
 * @param body 보낼 값(없으면 본문 없이)
 * @returns 응답 JSON
 */
async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const r = await fetch(API + path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (await check(r)).json() as Promise<T>;
}

/**
 * 오래 걸리는 일을 요청하고 서버가 보내는 진행 이벤트(SSE)를 차례로 넘긴다.
 * @param path /api/portrait 뒤의 경로
 * @param body 보낼 값
 * @param onEvent 이벤트를 받을 함수
 * @param signal 중지 신호 — 끊으면 서버도 그만둔다
 */
async function stream(
  path: string,
  body: unknown,
  onEvent: (ev: StreamEvent) => void,
  signal: AbortSignal
) {
  const r = await check(
    await fetch(API + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    })
  );
  if (!r.body) throw new Error("응답이 비었습니다");
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    // SSE 이벤트 경계: 빈 줄
    const parts = buf.split(/\r?\n\r?\n/);
    buf = parts.pop() ?? "";
    for (const block of parts) {
      const payload = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n")
        .trim();
      if (payload) onEvent(JSON.parse(payload) as StreamEvent);
    }
  }
}

/** 주소의 쿼리 문자열을 만든다(빈 값은 뺀다). */
const query = (params: Record<string, string | number | null | undefined>) =>
  Object.entries(params)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");

/** 초를 분:초로. */
const clock = (sec: number) =>
  `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

/** 목록에서 값 하나를 넣거나 뺀다(마지막 하나는 빼지 않는다 — 조합에는 축마다 값이 하나는 있어야 한다). */
function toggle<T>(list: T[], value: T): T[] {
  if (!list.includes(value)) return [...list, value];
  return list.length > 1 ? list.filter((v) => v !== value) : list;
}

/** 처음에 골라 둘 그림 — 흐린 것(초점이 나갔거나 흔들린 것)을 뺀 나머지의 id. */
const goodPicks = (items: Pick[]) => items.filter((p) => !p.blurry).map((p) => p.id);

/** 뽑은 그림의 화면 이름 — 누른 장면 · 사진 · 영상의 시각. */
const pickLabel = (p: Pick) =>
  p.id === "scene" ? "누른 장면" : p.t === null ? "사진" : `영상 ${p.t.toFixed(1)}초`;

/** 조합의 화면 이름 — 밝게 · 선명하게 · 얼굴 복원 가운데 켠 것만 적는다(모두 껐으면 "원본 그대로"). */
function variantLabel(v: Variant): string {
  const parts: string[] = [];
  if (v.bright) parts.push(`밝게 ${BRIGHTS.find(([n]) => n === v.bright)?.[1] ?? v.bright}`);
  if (v.enhance) parts.push(`선명 ${ENHANCES.find(([n]) => n === v.enhance)?.[1] ?? v.enhance}`);
  if (v.face) parts.push(`얼굴 ${FACE_LABELS[v.face] ?? v.face}`);
  return parts.join(" · ") || "원본 그대로";
}

/**
 * 고르는 버튼 묶음 — 누르면 그 값을 넣거나 뺀다.
 * @param title 묶음 이름
 * @param options [값, 화면 이름] 목록
 * @param picked 지금 고른 값들
 * @param onToggle 값을 눌렀을 때
 * @param blocked 지금은 쓸 수 없는 값들 — 고른 채로 두되 흐리게 보이고(쓰이지 않는다) 까닭을 툴팁으로 알린다
 * @param blockedNote 쓸 수 없는 까닭
 */
function Choice<T extends string | number>({
  title,
  options,
  picked,
  onToggle,
  blocked = [],
  blockedNote,
}: {
  title: string;
  options: [T, string][];
  picked: T[];
  onToggle: (value: T) => void;
  blocked?: T[];
  blockedNote?: string;
}) {
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="w-20 text-xs text-muted-foreground">{title}</span>
      {options.map(([value, label]) => (
        <button
          key={String(value)}
          type="button"
          aria-pressed={picked.includes(value)}
          title={blocked.includes(value) ? blockedNote : undefined}
          onClick={() => onToggle(value)}
          className={`rounded-lg border px-3 py-1 text-xs cursor-pointer active:scale-95 transition-transform ${
            picked.includes(value)
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border text-muted-foreground hover:text-foreground"
          } ${blocked.includes(value) ? "line-through opacity-40" : ""}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** 화질 개선 레이어의 확대 없음 — 배율 1, 밀린 거리 0. */
const NO_ZOOM = { scale: 1, x: 0, y: 0 };

/** 화질 개선 레이어에서 고른 조합 하나의 이름 — 사진 파일 이름과 조합 key 를 묶는다(파일 이름에 | 는 없다). */
const enhanceKey = (file: string, key: string) => `${file}|${key}`;

/**
 * 보관한 사진의 화질 개선 레이어 — 왼쪽 목록에서 보관한 사진을 넘겨 가며(↑ ↓), 오른쪽 패널에서 밝게·
 * 선명하게·얼굴 복원 값을 여러 개 골라 조합을 만들고, 가운데에서 원본과 만든 조합을 같은 크기로 나란히
 * 견줘(← → 로 조합 넘기기, Space 로 고르기) 마음에 드는 것만 골라 한 번에 저장한다. 만든 조합 칸에
 * 포커스가 있으면 휠로 확대·축소하고, 확대는 견주기 좋게 원본에도 같은 자리·같은 배율로 걸린다.
 * 만든 조합과 고른 것은 사진을 넘겨도 남고, 레이어를 닫으면 도는 일을 끊는다.
 * @param results 보관한 사진들(하나 이상)
 * @param info 얼굴 복원 모델 · 조합 상한 · 저장 폴더
 * @param onSaved 조합을 저장했을 때 — 화면이 보관한 사진 목록(저장한 장수)을 다시 받는다
 * @param onClose 닫기를 눌렀을 때
 */
function EnhanceLayer({
  results,
  info,
  onSaved,
  onClose,
}: {
  results: Result[];
  info: Info;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [file, setFile] = useState(results[0].file); // 보고 있는 사진
  const [picked, setPicked] = useState<string[]>([]); // 고른 조합들(`enhanceKey`)
  const [zoom, setZoom] = useState(NO_ZOOM); // 원본과 만든 조합에 함께 거는 확대
  const [brights, setBrights] = useState<number[]>([0, 1]);
  const [enhances, setEnhances] = useState<number[]>([0, 2]);
  const [faceModels, setFaceModels] = useState<string[]>(["", ...info.face_models]);
  const [made, setMade] = useState<Record<string, Variant[]>>({}); // 사진 파일 이름 → 만든 조합
  const [shown, setShown] = useState<Record<string, string>>({}); // 사진 파일 이름 → 원본 옆에 보는 조합
  // 만드는 중인 사진과 진행(null = 쉬는 중)
  const [making, setMaking] = useState<{ file: string; done: number; total: number } | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);
  const thumb = useRef<HTMLButtonElement | null>(null);
  const pane = useRef<HTMLElement | null>(null); // 만든 조합 칸 — 포커스가 여기 있을 때만 휠로 확대한다
  const box = useRef<HTMLDivElement | null>(null); // 그 칸의 그림 자리

  useEffect(() => () => abort.current?.abort(), []);

  // 만든 조합 칸에 포커스를 두고 시작한다. 휠은 포인터 자리를 기준으로 1~8배 확대·축소
  // (화면이 스크롤되지 않게 막아야 해서 passive 가 아닌 리스너로 건다)
  useEffect(() => {
    const el = pane.current;
    if (!el) return;
    el.focus();
    const onWheel = (e: WheelEvent) => {
      if (!el.contains(document.activeElement) || !box.current) return;
      e.preventDefault();
      const rect = box.current.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      setZoom((z) => {
        const scale = Math.min(8, Math.max(1, z.scale * (e.deltaY < 0 ? 1.25 : 0.8)));
        const k = scale / z.scale;
        // 그림이 칸 밖으로 밀려 빈 자리가 생기지 않게 가둔다
        const hold = (v: number, size: number) => Math.min(0, Math.max(size * (1 - scale), v));
        return {
          scale,
          x: hold(px - (px - z.x) * k, rect.width),
          y: hold(py - (py - z.y) * k, rect.height),
        };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // 보고 있는 사진이 목록에서 보이게(scrollIntoView 가 돌려주는 값을 효과의 반환으로 넘기지 않는다)
  useEffect(() => {
    thumb.current?.scrollIntoView({ block: "nearest" });
  }, [file]);

  /** 실패한 일을 레이어에 알린다(중지는 알리지 않는다). */
  const fail = (e: unknown) => {
    if (e instanceof DOMException && e.name === "AbortError") return;
    setError(e instanceof Error ? e.message : String(e));
  };

  const index = Math.max(
    results.findIndex((r) => r.file === file),
    0
  );
  const result = results[index];
  // 사진이 커서 못 쓰는 선명하게 배율은 고른 채로 두되 이 사진의 조합에서는 뺀다
  const usable = enhances.filter((e) => result.enhances.includes(e));
  const combos = brights.length * usable.length * faceModels.length;
  const variants = made[result.file] ?? [];
  const good = variants.filter((v) => !v.message);
  const imageUrl = (key: string) =>
    `${API}/results/enhance/image?${query({ file: result.file, key, v: result.created })}`;
  const faceOptions: [string, string][] = [
    ["", "끔"],
    ...info.face_models.map((m): [string, string] => [m, FACE_LABELS[m] ?? m]),
  ];
  // 원본 옆에 보는 조합 — 고른 적이 없으면 처음 만든 것
  const view = good.find((v) => v.key === shown[result.file]) ?? good[0];
  const viewKey = view?.key;
  const viewPicked = !!view && picked.includes(enhanceKey(result.file, view.key));

  const zoomStyle = {
    transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`,
    transformOrigin: "0 0",
  };

  // ↑ ↓ 로 이전·다음 사진, ← → 로 이 사진의 이전·다음 조합, Space 로 보고 있는 조합 고르기
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const next = results[index + (e.key === "ArrowUp" ? -1 : 1)];
        if (next) {
          setFile(next.file);
          setZoom(NO_ZOOM);
        }
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const at = good.findIndex((v) => v.key === viewKey);
        const next = good[at + (e.key === "ArrowLeft" ? -1 : 1)];
        if (next) {
          e.preventDefault();
          setShown((prev) => ({ ...prev, [result.file]: next.key }));
        }
      } else if (e.key === " " && viewKey) {
        // 포커스가 버튼·체크박스에 있어도 Space 는 보고 있는 조합만 고른다
        e.preventDefault();
        const one = enhanceKey(result.file, viewKey);
        setPicked((prev) => (prev.includes(one) ? prev.filter((k) => k !== one) : [...prev, one]));
      }
    };
    // 브라우저에 따라 버튼은 Space 를 뗄 때 눌리므로 그것도 막는다
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " " && viewKey) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [results, index, result.file, good, viewKey]);

  /** 보고 있는 사진을 지금 고른 값의 모든 조합으로 만든다 — 끝나는 대로 하나씩 목록에 더한다. */
  const make = async () => {
    const target = result.file;
    setError("");
    setSaved(null);
    setMaking({ file: target, done: 0, total: combos });
    abort.current = new AbortController();
    try {
      await stream(
        "/results/enhance",
        { file: target, bright: brights, enhance: usable, face: faceModels },
        (ev) => {
          if (ev.type === "error") setError(ev.message);
          else if (ev.type === "variant" || ev.type === "variant_error") {
            const item: Variant = {
              key: ev.key,
              bright: ev.bright,
              enhance: ev.enhance,
              face: ev.face,
              width: ev.width,
              height: ev.height,
              message: ev.type === "variant_error" ? ev.message : undefined,
            };
            setMaking((m) => m && { ...m, done: m.done + 1 });
            setMade((prev) => ({
              ...prev,
              [target]: [...(prev[target] ?? []).filter((v) => v.key !== item.key), item],
            }));
          }
        },
        abort.current.signal
      );
    } catch (e) {
      fail(e);
    } finally {
      setMaking(null);
    }
  };

  /** 보고 있는 사진의 조합 하나를 고르거나 뺀다. */
  const togglePick = (key: string) => {
    const one = enhanceKey(result.file, key);
    setPicked((prev) => (prev.includes(one) ? prev.filter((k) => k !== one) : [...prev, one]));
  };

  /** 모든 사진에서 고른 조합들을 개선 폴더에 저장한다. */
  const keep = async () => {
    const byFile: Record<string, string[]> = {};
    for (const one of picked) {
      const [name, key] = one.split("|");
      (byFile[name] ??= []).push(key);
    }
    setError("");
    try {
      let count = 0;
      for (const [name, keys] of Object.entries(byFile)) {
        const got = await call<{ saved: string[] }>("/results/enhance/keep", "POST", {
          file: name,
          keys,
        });
        count += got.saved.length;
      }
      setPicked([]);
      setSaved(count);
    } catch (e) {
      fail(e);
    }
    onSaved(); // 도중에 실패했어도 앞의 것은 저장됐다
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="화질 개선"
      className="fixed inset-0 z-40 flex flex-col gap-4 bg-background p-4 font-sans"
    >
      <div className="flex items-center gap-3">
        <h2 className={HEADING}>화질 개선</h2>
        <span className="min-w-0 break-all text-xs text-muted-foreground">
          {result.file} · {index + 1} / {results.length}
          {results.length > 1 && " · ↑ ↓ 사진 넘기기"}
          {good.length > 1 && " · ← → 조합 넘기기"}
          {good.length > 0 && " · Space 고르기 · 휠 확대"}
        </span>
        <button type="button" className={`${SMALL_BUTTON} ml-auto`} onClick={onClose}>
          닫기
        </button>
      </div>

      <div className="min-h-0 flex-1 grid grid-cols-[132px_minmax(0,1fr)_minmax(0,1fr)_340px] grid-rows-[minmax(0,1fr)] gap-4">
        {/* 보관한 사진 목록 — 고른 조합이 있는 사진은 그 수를, 개선 폴더에 저장한 것이 있으면 그 장수를 붙인다 */}
        <div className="min-h-0 overflow-y-auto flex flex-col gap-2 pr-1">
          {results.map((r) => {
            const count = picked.filter((k) => k.startsWith(`${r.file}|`)).length;
            return (
              <button
                key={r.file}
                ref={r.file === result.file ? thumb : undefined}
                type="button"
                title={r.file}
                aria-pressed={r.file === result.file}
                onClick={() => {
                  setFile(r.file);
                  setZoom(NO_ZOOM);
                  pane.current?.focus();
                }}
                className={`relative shrink-0 rounded-lg border-2 p-0.5 cursor-pointer ${
                  r.file === result.file ? "border-primary" : "border-transparent"
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`${API}/results/${encodeURIComponent(r.file)}?v=${r.created}`}
                  alt={r.file}
                  loading="lazy"
                  className="w-full rounded-md"
                />
                {count > 0 && (
                  <span className="absolute right-1 top-1 rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground tabular-nums">
                    {count}
                  </span>
                )}
                {r.saved > 0 && (
                  <span className="absolute bottom-1 left-1 rounded-full bg-background/80 px-1.5 text-[10px] tabular-nums">
                    저장 {r.saved}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* 원본과 만든 조합 — 같은 크기의 칸에 나란히 */}
        <section className={`${CARD} min-h-0 flex flex-col gap-2`}>
          <p className="flex h-9 shrink-0 items-center text-xs text-muted-foreground">원본</p>
          <div className="relative min-h-0 flex-1 overflow-hidden">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`${API}/results/${encodeURIComponent(result.file)}?v=${result.created}`}
              alt={result.file}
              style={zoomStyle}
              className="absolute inset-0 h-full w-full object-contain"
            />
          </div>
        </section>

        <section
          ref={pane}
          tabIndex={0}
          className={`${CARD} min-h-0 flex flex-col gap-2 outline-none focus-within:border-primary`}
        >
          {view ? (
            <>
              <label
                className={`flex h-9 shrink-0 items-center gap-2 overflow-hidden rounded-lg px-2 text-xs cursor-pointer ${
                  viewPicked ? "bg-warning/20 font-semibold text-warning" : ""
                }`}
              >
                <input
                  type="checkbox"
                  className="accent-warning"
                  checked={viewPicked}
                  onChange={() => togglePick(view.key)}
                />
                <span>
                  {variantLabel(view)}
                  <span className="ml-2 font-normal text-muted-foreground tabular-nums">
                    {view.width}×{view.height} · {good.indexOf(view) + 1} / {good.length}
                  </span>
                </span>
              </label>
              <div
                ref={box}
                className={`relative min-h-0 flex-1 overflow-hidden ${
                  viewPicked ? "ring-2 ring-warning" : ""
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={imageUrl(view.key)}
                  alt={variantLabel(view)}
                  style={zoomStyle}
                  className="absolute inset-0 h-full w-full object-contain"
                />
              </div>
            </>
          ) : (
            <p className="m-auto text-center text-xs text-muted-foreground">
              오른쪽에서 조합을 만들면 여기에 원본과 같은 크기로 보입니다.
            </p>
          )}
        </section>

        {/* 오른쪽 패널 — 값 고르기 · 만들기 · 만든 조합 목록 · 저장 */}
        <div className="min-h-0 overflow-y-auto flex flex-col gap-4">
          <section className={CARD}>
            <div className="flex flex-col gap-2">
              <Choice
                title="밝게"
                options={BRIGHTS}
                picked={brights}
                onToggle={(v) => setBrights((prev) => toggle(prev, v))}
              />
              <Choice
                title="선명하게"
                options={ENHANCES}
                picked={enhances}
                onToggle={(v) => setEnhances((prev) => toggle(prev, v))}
                blocked={ENHANCES.map(([e]) => e).filter((e) => !result.enhances.includes(e))}
                blockedNote="이 사진은 커서 이 배율로 선명하게 할 수 없습니다 — 고른 채로 두어도 이 사진에서는 만들지 않습니다"
              />
              <Choice
                title="얼굴 복원"
                options={faceOptions}
                picked={faceModels}
                onToggle={(v) => setFaceModels((prev) => toggle(prev, v))}
              />
            </div>
            <div className="mt-4 flex items-center gap-3 flex-wrap">
              {making ? (
                <>
                  <button
                    type="button"
                    className={SMALL_BUTTON}
                    onClick={() => abort.current?.abort()}
                  >
                    중지
                  </button>
                  <span className="text-xs text-muted-foreground tabular-nums break-all">
                    만드는 중 {making.done}/{making.total}
                    {making.file !== result.file && ` · ${making.file}`}
                  </span>
                </>
              ) : (
                <button
                  type="button"
                  className={PRIMARY_BUTTON}
                  disabled={combos === 0 || combos > info.max_variants}
                  onClick={make}
                >
                  조합 {combos}개 만들기
                </button>
              )}
              {combos === 0 && (
                <span className="text-xs text-muted-foreground">
                  이 사진은 커서 고른 배율로 선명하게 할 수 없습니다.
                </span>
              )}
              {combos > info.max_variants && (
                <span className="text-xs text-muted-foreground">
                  한 번에 {info.max_variants}개까지 만들 수 있습니다. 고른 값을 줄이세요.
                </span>
              )}
            </div>
            {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
          </section>

          <section className={CARD}>
            <div className="flex items-center gap-2">
              <h3 className={HEADING}>만든 조합 {good.length}</h3>
              <button
                type="button"
                title="모든 사진에서 고른 조합을 한 번에 저장합니다"
                className={`${SMALL_BUTTON} ml-auto`}
                disabled={picked.length === 0}
                onClick={keep}
              >
                고른 {picked.length}장 저장
              </button>
            </div>
            {saved !== null && (
              <p className="mt-2 text-xs text-muted-foreground break-all">
                {saved}장을 {info.enhanced_dir} 에 저장했습니다
              </p>
            )}
            <div className="mt-3 grid grid-cols-2 gap-2">
              {variants.map((v) =>
                v.message ? (
                  <div key={v.key} className="rounded-lg border border-border p-2 text-xs">
                    <p>{variantLabel(v)}</p>
                    <p className="mt-1 text-destructive">{v.message}</p>
                  </div>
                ) : (
                  <div
                    key={v.key}
                    className={`rounded-lg border-2 p-1 ${
                      v.key === viewKey ? "border-primary" : "border-transparent"
                    }`}
                  >
                    <button
                      type="button"
                      title="원본 옆에서 보기"
                      aria-pressed={v.key === viewKey}
                      className="block w-full cursor-pointer"
                      onClick={() => {
                        setShown((prev) => ({ ...prev, [result.file]: v.key }));
                        pane.current?.focus();
                      }}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={imageUrl(v.key)}
                        alt={variantLabel(v)}
                        loading="lazy"
                        className="aspect-[3/4] w-full rounded-md object-contain bg-muted"
                      />
                    </button>
                    <label
                      className={`mt-1 flex items-start gap-2 text-xs cursor-pointer ${
                        picked.includes(enhanceKey(result.file, v.key))
                          ? "font-semibold text-warning"
                          : ""
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="accent-warning"
                        checked={picked.includes(enhanceKey(result.file, v.key))}
                        onChange={() => togglePick(v.key)}
                      />
                      <span>
                        {variantLabel(v)}
                        <span className="block text-[10px] font-normal text-muted-foreground tabular-nums">
                          {v.width}×{v.height}
                        </span>
                      </span>
                    </label>
                  </div>
                )
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

/**
 * 인물 사진 뽑기 — 서버 소스 폴더의 라이브 포토·영상·사진을 하나씩 보며 누른 사람을 인물 전체가
 * 들어오게 잘라 보관한다.
 * 왼쪽: 소스 목록(JPG · MOV 필터). 가운데: ① 장면에서 사람을 누르면 ② 그 사람을 자른 그림(누른 장면과,
 * 같은 소스의 영상·사진에서 찾은 같은 사람)이 나오고, 고른 것만 저장한다. 오른쪽: 보관한 사진.
 * 보관한 사진은 화질 개선 레이어(`EnhanceLayer`)에서 넘겨 보며 개선한 조합을 만들어 저장한다.
 * 예전 흐름(기준 얼굴 · 훑기 · 후보 · 화질 개선 조합)은 `LEGACY_UI` 로 숨겨 두었다.
 */
export default function PortraitPage() {
  const [info, setInfo] = useState<Info | null>(null);
  const [refs, setRefs] = useState<Reference[]>([]);
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState("");

  // 고른 소스와 보고 있는 장면 — t 가 null 이면 사진, 숫자면 영상의 그 시각(초)
  const [source, setSource] = useState<Source | null>(null);
  const [t, setT] = useState<number | null>(null);
  const [seek, setSeek] = useState(0); // 슬라이더 위치 — 손을 뗄 때 t 로 옮긴다
  const [faces, setFaces] = useState<Face[] | null>(null);
  const [finding, setFinding] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [picks, setPicks] = useState<Picks>(NO_PICKS); // 고른 소스에서 뽑아 둔 것

  // 훑기와 후보
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [scanned, setScanned] = useState<number | null>(null);
  const [progress, setProgress] = useState<{ value: number; found: number } | null>(null);
  const [candidate, setCandidate] = useState<Candidate | null>(null);

  // 조합 설정과 만든 조합
  const [scope, setScope] = useState<"crop" | "whole">("crop");
  const [margin, setMargin] = useState(2.2);
  const [brights, setBrights] = useState<number[]>([0, 1]);
  const [enhances, setEnhances] = useState<number[]>([0, 2]);
  const [faceModels, setFaceModels] = useState<string[]>([""]);
  const [variants, setVariants] = useState<Variant[]>([]);
  const [picked, setPicked] = useState<string[]>([]); // 고른 것 — 뽑은 그림의 id(예전 흐름에서는 조합의 key)
  const [making, setMaking] = useState(false);
  const [zoom, setZoom] = useState<{ items: ZoomItem[]; index: number } | null>(null);

  const [enhancing, setEnhancing] = useState(false); // 화질 개선 레이어가 떠 있는지

  // 모든 소스 저장 — 소스를 옮겨 다녀도 체크를 기억한다(소스 이름 → 고른 id, 새로 고치면 잊는다)
  const remembered = useRef<Record<string, string[]>>({});
  const wanted = useRef(""); // 마지막으로 고른 소스 — 늦게 온 다른 소스의 응답은 버린다
  const [keepingAll, setKeepingAll] = useState(false);
  const [allSaved, setAllSaved] = useState<number | null>(null);

  const abort = useRef<AbortController | null>(null);
  const busy = progress !== null || making;

  /** 실패한 일을 화면에 알린다(중지는 알리지 않는다). */
  const fail = useCallback((e: unknown) => {
    if (e instanceof DOMException && e.name === "AbortError") return;
    setError(e instanceof Error ? e.message : String(e));
  }, []);

  /** 소스 목록을 다시 읽는다. */
  const loadSources = useCallback(
    () =>
      call<Info>("/sources")
        .then((got) => {
          setInfo(got);
          return got;
        })
        .catch(fail),
    [fail]
  );

  // 처음 열 때 — 소스·기준 얼굴·보관한 사진을 읽고, 얼굴 복원은 있는 모델을 모두 고른 채로 시작한다
  useEffect(() => {
    loadSources().then((got) => {
      if (got) setFaceModels(["", ...got.face_models]);
    });
    if (LEGACY_UI)
      call<{ references: Reference[] }>("/references")
        .then((got) => setRefs(got.references))
        .catch(fail);
    call<{ results: Result[] }>("/results")
      .then((got) => setResults(got.results))
      .catch(fail);
  }, [loadSources, fail]);

  // 떠날 때 도는 일을 끊는다
  useEffect(() => () => abort.current?.abort(), []);

  /**
   * 소스를 고른다 — 사진이 있으면 사진부터, 없으면 영상의 처음부터 보여 주고 뽑아 둔 그림을 읽는다.
   * @param next 고른 소스
   */
  const pickSource = (next: Source) => {
    if (source && picks.items.length > 0) remembered.current[source.name] = picked;
    wanted.current = next.name;
    setAllSaved(null);
    setSource(next);
    setT(next.image ? null : 0);
    setSeek(0);
    setFaces(null);
    setCandidate(null);
    setVariants([]);
    setPicked([]);
    setCandidates([]);
    setScanned(null);
    setPicks(NO_PICKS);
    setError("");
    call<Picks>(`/picks?${query({ name: next.name })}`)
      .then((got) => {
        if (wanted.current !== next.name) return;
        setPicks(got);
        setPicked(remembered.current[next.name] ?? goodPicks(got.items));
      })
      .catch(fail);
    if (LEGACY_UI)
      call<{ scanned: number | null; candidates: Candidate[] }>(
        `/candidates?${query({ name: next.name })}`
      )
        .then((got) => {
          setCandidates(got.candidates);
          setScanned(got.scanned);
        })
        .catch(fail);
  };

  /**
   * 장면에서 누른 사람을 뽑는다 — 그 사람이 다 들어오게 자르고, 같은 소스의 영상·사진에서도 찾아 자른다
   * (이전에 이 소스에서 뽑아 둔 것은 서버가 지운다).
   * @param x 누른 자리의 가로(0~1)
   * @param y 누른 자리의 세로(0~1)
   */
  const extract = async (x: number, y: number) => {
    if (!source || busy) return;
    setError("");
    delete remembered.current[source.name]; // 새로 뽑으면 체크는 기본값부터
    setProgress({ value: 0, found: 0 });
    setPicks({ ...NO_PICKS, t, point: [x, y] });
    setPicked([]);
    abort.current = new AbortController();
    try {
      await stream(
        "/extract",
        { name: source.name, t, x, y },
        (ev) => {
          if (ev.type === "progress") setProgress({ value: ev.value, found: ev.found });
          else if (ev.type === "error") setError(ev.message);
          else if (ev.type === "done") {
            setPicks({
              picked: ev.picked ?? null,
              t,
              point: [x, y],
              note: ev.note ?? "",
              items: ev.items ?? [],
            });
            setPicked(goodPicks(ev.items ?? []));
          }
        },
        abort.current.signal
      );
    } catch (e) {
      fail(e);
    } finally {
      setProgress(null);
    }
  };

  /** 뽑은 그림 중 고른 것을 결과 폴더에 저장한다. */
  const keepPicks = async () => {
    if (!source || picked.length === 0) return;
    try {
      await call("/picks/keep", "POST", { name: source.name, ids: picked });
      setPicked([]);
      const got = await call<{ results: Result[] }>("/results");
      setResults(got.results);
    } catch (e) {
      fail(e);
    }
  };

  /** 모든 소스의 고른 사진을 저장한다 — 체크를 기억하지 못하는 소스는 서버가 흐린 것만 빼고 저장한다. */
  const keepAll = async () => {
    const chosen = { ...remembered.current };
    if (source && picks.items.length > 0) chosen[source.name] = picked;
    setError("");
    setAllSaved(null);
    setKeepingAll(true);
    try {
      const got = await call<{ saved: string[] }>("/picks/keep-all", "POST", { chosen });
      setAllSaved(got.saved.length);
      setResults((await call<{ results: Result[] }>("/results")).results);
    } catch (e) {
      fail(e);
    } finally {
      setKeepingAll(false);
    }
  };

  /**
   * 소스 하나를 소스 폴더에서 지운다 — 라이브 포토는 사진과 영상을 함께, 그 소스의 후보·조합도 사라진다.
   * @param target 지울 소스
   */
  const removeSource = (target: Source) => {
    const files = [target.image, target.video].filter(Boolean).join(", ");
    if (!window.confirm(`${files} 을(를) 소스 폴더에서 지울까요? 되돌릴 수 없습니다.`)) return;
    call(`/sources?${query({ name: target.name })}`, "DELETE")
      .then(() => {
        delete remembered.current[target.name];
        if (target.name === source?.name) setSource(null);
        return loadSources();
      })
      .catch(fail);
  };

  /**
   * 보는 장면을 바꾼다.
   * @param next 사진이면 null, 영상이면 시각(초)
   */
  const showScene = (next: number | null) => {
    setT(next);
    setFaces(null);
  };

  /** 지금 장면에서 얼굴을 찾아 상자를 그린다. */
  const findFaces = async () => {
    if (!source) return;
    setFinding(true);
    setError("");
    try {
      const got = await call<{ faces: Face[] }>("/faces", "POST", { name: source.name, t });
      setFaces(got.faces);
    } catch (e) {
      fail(e);
    } finally {
      setFinding(false);
    }
  };

  /**
   * 장면의 얼굴 하나를 기준 얼굴에 더한다.
   * @param index 얼굴 순서(큰 얼굴부터)
   */
  const addReference = async (index: number) => {
    if (!source) return;
    try {
      const body = { name: source.name, t, index };
      const got = await call<{ references: Reference[] }>("/references", "POST", body);
      setRefs(got.references);
      await findFaces(); // 유사도를 새 기준으로 다시 보여 준다
    } catch (e) {
      fail(e);
    }
  };

  /**
   * 기준 얼굴 하나를 뺀다.
   * @param id 기준 얼굴 id
   */
  const removeReference = (id: string) =>
    call<{ references: Reference[] }>(`/references/${encodeURIComponent(id)}`, "DELETE")
      .then((got) => setRefs(got.references))
      .catch(fail);

  /** 고른 소스를 훑어 후보를 받는다(이전 후보와 만든 조합은 서버가 지운다). */
  const scan = async () => {
    if (!source) return;
    const name = source.name;
    setError("");
    setProgress({ value: 0, found: 0 });
    // 서버가 훑기 시작할 때 이전 후보를 지우므로, 중지해도 없는 후보가 남아 보이지 않게 함께 비운다
    setCandidates([]);
    setScanned(null);
    setCandidate(null);
    setVariants([]);
    setPicked([]);
    abort.current = new AbortController();
    try {
      await stream(
        "/scan",
        { name },
        (ev) => {
          if (ev.type === "progress") setProgress({ value: ev.value, found: ev.found });
          else if (ev.type === "error") setError(ev.message);
          else if (ev.type === "done") {
            setCandidates(ev.candidates ?? []);
            setScanned(ev.scanned ?? null);
          }
        },
        abort.current.signal
      );
    } catch (e) {
      fail(e);
    } finally {
      setProgress(null);
      loadSources();
    }
  };

  /**
   * 후보를 고른다 — 그 후보로 만든 조합을 새로 모은다.
   * @param next 고른 후보
   */
  const pickCandidate = (next: Candidate) => {
    setCandidate(next);
    setVariants([]);
    setPicked([]);
  };

  /** 고른 후보를 지금 설정의 모든 조합으로 만든다 — 끝나는 대로 하나씩 목록에 더한다. */
  const makeVariants = async () => {
    if (!source || !candidate) return;
    setError("");
    setMaking(true);
    abort.current = new AbortController();
    const body = {
      name: source.name,
      id: candidate.id,
      scope,
      margin,
      bright: brights,
      enhance: enhances,
      face: faceModels,
    };
    try {
      await stream(
        "/variants",
        body,
        (ev) => {
          if (ev.type === "error") setError(ev.message);
          else if (ev.type === "variant" || ev.type === "variant_error") {
            const item: Variant = {
              key: ev.key,
              bright: ev.bright,
              enhance: ev.enhance,
              face: ev.face,
              width: ev.width,
              height: ev.height,
              message: ev.type === "variant_error" ? ev.message : undefined,
            };
            setVariants((prev) => [...prev.filter((v) => v.key !== item.key), item]);
          }
        },
        abort.current.signal
      );
    } catch (e) {
      fail(e);
    } finally {
      setMaking(false);
    }
  };

  /** 고른 조합들을 결과 폴더에 보관한다. */
  const keep = async () => {
    if (!source || !candidate || picked.length === 0) return;
    try {
      await call("/keep", "POST", { name: source.name, id: candidate.id, keys: picked });
      setPicked([]);
      const got = await call<{ results: Result[] }>("/results");
      setResults(got.results);
    } catch (e) {
      fail(e);
    }
  };

  /**
   * 보관한 사진 하나를 지운다.
   * @param file 파일 이름
   */
  const removeResult = (file: string) => {
    if (!window.confirm(`${file} 을(를) 지울까요? 되돌릴 수 없습니다.`)) return;
    call(`/results/${encodeURIComponent(file)}`, "DELETE")
      .then(() => setResults((prev) => prev.filter((r) => r.file !== file)))
      .catch(fail);
  };

  // 크게 보기 — Esc 닫기, ← → 넘기기, Space 고르기. 크게 보기가 없으면 Esc 는 화질 개선 레이어를 닫는다
  useEffect(() => {
    if (!zoom && !enhancing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (zoom) setZoom(null);
        else setEnhancing(false);
      } else if (!zoom) return;
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const step = e.key === "ArrowLeft" ? -1 : 1;
        const count = zoom.items.length;
        setZoom({ ...zoom, index: (zoom.index + step + count) % count });
      } else if (e.key === " ") {
        e.preventDefault();
        const key = zoom.items[zoom.index].key;
        if (key)
          setPicked((prev) =>
            prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
          );
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom, enhancing]);

  const name = source?.name ?? "";
  const frameUrl = source ? `${API}/frame?${query({ name, t })}` : "";
  const variantUrl = (key: string) =>
    `${API}/variants/image?${query({ name, id: candidate?.id, key, v: scanned })}`;
  const pickUrl = (id: string) => `${API}/picks/image?${query({ name, id, v: picks.picked })}`;
  const shown = (info?.sources ?? []).filter((x) => filter === "all" || x[filter] !== null);
  const made = variants.filter((v) => !v.message);
  const combos = brights.length * enhances.length * faceModels.length;
  const faceOptions: [string, string][] = [
    ["", "끔"],
    ...(info?.face_models ?? []).map((m): [string, string] => [m, FACE_LABELS[m] ?? m]),
  ];

  return (
    <div className="relative flex-1 flex flex-col min-h-0">
      <AppHeader active="portrait" />

      <main className="flex-1 min-h-0 grid grid-cols-[260px_minmax(0,1fr)_240px] gap-4 p-4 font-sans">
        {/* 왼쪽 — 소스 목록 */}
        <aside className="min-h-0 overflow-y-auto flex flex-col gap-4">
          <section className={CARD}>
            <div className="flex items-center gap-2">
              <h2 className={HEADING}>소스</h2>
              <button type="button" className={`${SMALL_BUTTON} ml-auto`} onClick={loadSources}>
                새로 고침
              </button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground break-all">{info?.source_dir}</p>
            <div className="mt-3 flex items-center gap-1">
              {FILTERS.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                  className={`rounded-lg border px-3 py-1 text-xs cursor-pointer active:scale-95 transition-transform ${
                    filter === value
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                {shown.length}
              </span>
            </div>
            <button
              type="button"
              className={`${SMALL_BUTTON} mt-2 w-full`}
              title="필터와 상관없이 모든 소스가 대상입니다. 체크를 바꾸지 않은 소스는 흐린 것만 빼고 저장합니다."
              disabled={busy || keepingAll}
              onClick={keepAll}
            >
              모든 소스의 고른 사진 저장
            </button>
            {allSaved !== null && (
              <p className="mt-1 text-xs text-muted-foreground">{allSaved}장을 저장했습니다</p>
            )}
            <ul className="mt-2 flex flex-col gap-1">
              {shown.map((s) => (
                <li key={s.name} className="relative">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => pickSource(s)}
                    className={`w-full rounded-lg py-2 pl-3 pr-8 text-left cursor-pointer disabled:cursor-not-allowed ${
                      s.name === source?.name
                        ? "bg-primary text-primary-foreground"
                        : "hover:bg-muted"
                    }`}
                  >
                    <span className="block text-sm break-all">{s.name}</span>
                    <span className="block text-xs opacity-70">
                      {KIND_LABELS[s.kind]}
                      {s.duration !== null && ` · ${clock(s.duration)}`}
                      {LEGACY_UI && s.candidates !== null && ` · 후보 ${s.candidates}`}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label="소스 지우기"
                    title="소스 파일 지우기"
                    disabled={busy}
                    onClick={() => removeSource(s)}
                    className="absolute right-1.5 top-1.5 h-5 w-5 rounded-full bg-background/80 text-xs leading-none text-foreground cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
            {info && info.sources.length === 0 && (
              <p className="mt-3 text-xs text-muted-foreground">
                위 폴더에 라이브 포토(같은 이름의 JPG + MOV)·영상·사진을 넣고 새로 고침을 누르세요.
              </p>
            )}
          </section>

          <section className={CARD} hidden={!LEGACY_UI}>
            <h2 className={HEADING}>기준 얼굴</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              장면에서 얼굴을 찾아 눌러 더합니다. 각도·표정이 다른 얼굴을 여러 개 두면 더 잘
              찾습니다.
            </p>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {refs.map((r) => (
                <div key={r.id} className="relative">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`${API}/references/${encodeURIComponent(r.id)}/image`}
                    alt={`기준 얼굴 (${r.source})`}
                    className="aspect-square w-full rounded-lg object-cover"
                  />
                  <button
                    type="button"
                    aria-label="기준 얼굴 빼기"
                    onClick={() => removeReference(r.id)}
                    className="absolute right-1 top-1 h-5 w-5 rounded-full bg-background/80 text-xs leading-none cursor-pointer"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          </section>
        </aside>

        {/* 가운데 — 장면 · 뽑은 사진 (숨긴 예전 흐름: 후보 · 조합) */}
        <div className="min-h-0 overflow-y-auto flex flex-col gap-4">
          {error && <p className="text-xs text-destructive">{error}</p>}
          {!source && <p className="text-sm text-muted-foreground">왼쪽에서 소스를 고르세요.</p>}

          {/* 장면과 뽑은 사진 — 넓은 화면은 좌우로 나란히(세로 사진이라 옆으로 놓아야 한눈에 든다), 장면은 뽑은 사진을 스크롤해도 제자리 */}
          {source && (
            <div className="grid gap-4 items-start lg:grid-cols-2">
              <section className={`${CARD} lg:sticky lg:top-0`}>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className={HEADING}>① 장면</h2>
                  {source.image && (
                    <button
                      type="button"
                      className={SWITCH_BUTTON}
                      aria-pressed={t === null}
                      onClick={() => showScene(null)}
                    >
                      사진
                    </button>
                  )}
                  {source.video && source.image && (
                    <button
                      type="button"
                      className={SWITCH_BUTTON}
                      aria-pressed={t !== null}
                      onClick={() => showScene(seek)}
                    >
                      영상
                    </button>
                  )}
                  {LEGACY_UI && (
                    <button
                      type="button"
                      className={`${SMALL_BUTTON} ml-auto`}
                      disabled={finding || busy}
                      onClick={findFaces}
                    >
                      {finding ? "찾는 중…" : "얼굴 찾기"}
                    </button>
                  )}
                </div>
                {t !== null && source.duration !== null && (
                  <div className="mt-3 flex items-center gap-3">
                    <input
                      type="range"
                      min={0}
                      max={source.duration}
                      step={source.duration > 60 ? 1 : 0.1}
                      value={seek}
                      onChange={(e) => setSeek(Number(e.target.value))}
                      onPointerUp={() => showScene(seek)}
                      onKeyUp={() => showScene(seek)}
                      className="flex-1"
                      aria-label="영상 시각"
                    />
                    <span className="w-24 text-right text-xs text-muted-foreground tabular-nums">
                      {clock(seek)} / {clock(source.duration)}
                    </span>
                  </div>
                )}
                <div className="mt-3 flex justify-center">
                  <div className="relative inline-block">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={frameUrl}
                      alt="장면"
                      className={`block max-h-[52vh] lg:max-h-[calc(100vh-17rem)] max-w-full rounded-lg ${
                        busy ? "cursor-progress" : "cursor-crosshair"
                      }`}
                      onClick={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        extract(
                          Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1),
                          Math.min(Math.max((e.clientY - r.top) / r.height, 0), 1)
                        );
                      }}
                    />
                    {picks.point && picks.t === t && (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary-foreground bg-primary"
                        style={{
                          left: `${picks.point[0] * 100}%`,
                          top: `${picks.point[1] * 100}%`,
                        }}
                      />
                    )}
                    {faces?.map((f, i) => (
                      <button
                        key={i}
                        type="button"
                        title="이 얼굴을 기준에 더하기"
                        onClick={() => addReference(i)}
                        className="absolute border-2 border-primary cursor-pointer"
                        style={{
                          left: `${f.box[0] * 100}%`,
                          top: `${f.box[1] * 100}%`,
                          width: `${f.box[2] * 100}%`,
                          height: `${f.box[3] * 100}%`,
                        }}
                      >
                        {f.sim !== null && (
                          <span className="absolute left-0 top-full bg-primary px-1 text-[10px] text-primary-foreground tabular-nums">
                            {f.sim.toFixed(2)}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  뽑을 사람을 누르세요. 그 사람이 다 들어오게 자르고, 이 소스의 영상에서도 같은
                  사람을 찾아 함께 보여 줍니다.
                </p>
                {LEGACY_UI && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    {faces === null
                      ? "대상 인물이 잘 보이는 장면에서 얼굴 찾기를 누르세요."
                      : faces.length === 0
                        ? "이 장면에는 얼굴이 없습니다."
                        : "상자를 누르면 그 얼굴을 기준에 더합니다. 숫자는 지금 기준과 닮은 정도입니다."}
                  </p>
                )}
              </section>
              <section className={CARD}>
                <div className="flex items-center gap-3 flex-wrap">
                  <h2 className={HEADING}>② 뽑은 사진</h2>
                  <span className="text-xs text-muted-foreground">
                    {picks.items.length > 0 ? `${picks.items.length}장` : "아직 뽑지 않았습니다"}
                    {picks.items.some((p) => p.blurry) &&
                      ` · 흐린 ${picks.items.filter((p) => p.blurry).length}장은 고르지 않음`}
                  </span>
                  {progress ? (
                    <button
                      type="button"
                      className={`${SMALL_BUTTON} ml-auto`}
                      onClick={() => abort.current?.abort()}
                    >
                      중지
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={`${PRIMARY_BUTTON} ml-auto`}
                      disabled={picked.length === 0 || busy}
                      onClick={keepPicks}
                    >
                      고른 {picked.length}장 저장
                    </button>
                  )}
                </div>
                {progress && (
                  <div className="mt-3">
                    <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full bg-primary"
                        style={{ width: `${progress.value * 100}%` }}
                      />
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      뽑는 중…
                      {progress.value > 0 &&
                        ` ${Math.round(progress.value * 100)}% · 같은 사람이 나온 프레임 ${progress.found}`}
                    </p>
                  </div>
                )}
                {picks.note && <p className="mt-2 text-xs text-muted-foreground">{picks.note}</p>}
                <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
                  {picks.items.map((p) => (
                    <div
                      key={p.id}
                      className={`rounded-lg border-2 p-1 ${
                        picked.includes(p.id) ? "border-primary" : "border-transparent"
                      }`}
                    >
                      <button
                        type="button"
                        title="크게 보기"
                        className="relative block w-full cursor-zoom-in"
                        onClick={() =>
                          setZoom({
                            items: picks.items.map((m) => ({
                              url: pickUrl(m.id),
                              label: `${pickLabel(m)} · ${m.width}×${m.height}`,
                              key: m.id,
                            })),
                            index: picks.items.findIndex((m) => m.id === p.id),
                          })
                        }
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={pickUrl(p.id)}
                          alt={pickLabel(p)}
                          loading="lazy"
                          className="aspect-[3/4] w-full rounded-md object-contain bg-muted"
                        />
                        {p.blurry && (
                          <span className="absolute left-1 top-1 rounded-full bg-background/80 px-2 py-0.5 text-[10px] text-warning">
                            흐림
                          </span>
                        )}
                      </button>
                      <label className="mt-1 flex items-start gap-2 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          checked={picked.includes(p.id)}
                          onChange={() =>
                            setPicked((prev) =>
                              prev.includes(p.id) ? prev.filter((k) => k !== p.id) : [...prev, p.id]
                            )
                          }
                        />
                        <span>
                          {pickLabel(p)}
                          <span className="block text-[10px] text-muted-foreground tabular-nums">
                            {p.width}×{p.height}
                            {p.sim !== null && ` · 닮음 ${p.sim.toFixed(2)}`}
                          </span>
                        </span>
                      </label>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}

          {LEGACY_UI && source && (
            <section className={CARD}>
              <div className="flex items-center gap-3 flex-wrap">
                <h2 className={HEADING}>② 후보</h2>
                <span className="text-xs text-muted-foreground">
                  {scanned === null
                    ? "아직 훑지 않았습니다"
                    : `${candidates.length}장 · 점수가 높은 것부터`}
                </span>
                {progress ? (
                  <button
                    type="button"
                    className={`${SMALL_BUTTON} ml-auto`}
                    onClick={() => abort.current?.abort()}
                  >
                    중지
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`${PRIMARY_BUTTON} ml-auto`}
                    disabled={refs.length === 0 || busy}
                    onClick={scan}
                  >
                    {scanned === null ? "이 소스 훑기" : "다시 훑기"}
                  </button>
                )}
              </div>
              {progress && (
                <div className="mt-3">
                  <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                    <div
                      className="h-full bg-primary"
                      style={{ width: `${progress.value * 100}%` }}
                    />
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    훑는 중 {Math.round(progress.value * 100)}% · 기준 인물이 나온 프레임{" "}
                    {progress.found}
                  </p>
                </div>
              )}
              {refs.length === 0 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  먼저 기준 얼굴을 하나 이상 더하세요.
                </p>
              )}
              <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2">
                {candidates.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    disabled={busy}
                    onClick={() => pickCandidate(c)}
                    className={`rounded-lg border-2 p-1 text-left cursor-pointer disabled:cursor-not-allowed ${
                      c.id === candidate?.id
                        ? "border-primary"
                        : "border-transparent hover:border-border"
                    }`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`${API}/candidates/image?${query({ name, id: c.id, kind: "face", v: scanned })}`}
                      alt={`후보 ${c.id}`}
                      loading="lazy"
                      className="aspect-square w-full rounded-md object-cover"
                    />
                    <span className="mt-1 block text-xs tabular-nums">
                      {c.t === null ? "사진" : clock(c.t)} · {(c.score * 100).toFixed(0)}점
                    </span>
                    <span className="block text-[10px] text-muted-foreground tabular-nums">
                      얼굴 {c.size}px · 닮음 {c.sim.toFixed(2)}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {LEGACY_UI && source && candidate && (
            <section className={CARD}>
              <div className="flex items-center gap-3 flex-wrap">
                <h2 className={HEADING}>③ 조합</h2>
                <span className="text-xs text-muted-foreground">
                  {candidate.t === null ? "사진" : clock(candidate.t)} · {candidate.width}×
                  {candidate.height}
                </span>
                <button
                  type="button"
                  className={`${SMALL_BUTTON} ml-auto`}
                  onClick={() =>
                    setZoom({
                      items: [
                        {
                          url: `${API}/candidates/image?${query({ name, id: candidate.id, v: scanned })}`,
                          label: "후보 프레임 전체",
                        },
                      ],
                      index: 0,
                    })
                  }
                >
                  프레임 보기
                </button>
              </div>
              <div className="mt-3 flex flex-col gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="w-20 text-xs text-muted-foreground">범위</span>
                  {(
                    [
                      ["crop", "얼굴 중심"],
                      ["whole", "프레임 전체"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={scope === value}
                      onClick={() => setScope(value)}
                      className={`rounded-lg border px-3 py-1 text-xs cursor-pointer active:scale-95 transition-transform ${
                        scope === value
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  {scope === "crop" && info && (
                    <label className="ml-2 flex items-center gap-2 text-xs text-muted-foreground">
                      여백
                      <input
                        type="range"
                        min={info.margin[0]}
                        max={info.margin[1]}
                        step={0.2}
                        value={margin}
                        onChange={(e) => setMargin(Number(e.target.value))}
                      />
                      <span className="tabular-nums">얼굴의 {margin.toFixed(1)}배</span>
                    </label>
                  )}
                </div>
                <Choice
                  title="밝게"
                  options={BRIGHTS}
                  picked={brights}
                  onToggle={(v) => setBrights((prev) => toggle(prev, v))}
                />
                <Choice
                  title="선명하게"
                  options={ENHANCES}
                  picked={enhances}
                  onToggle={(v) => setEnhances((prev) => toggle(prev, v))}
                />
                <Choice
                  title="얼굴 복원"
                  options={faceOptions}
                  picked={faceModels}
                  onToggle={(v) => setFaceModels((prev) => toggle(prev, v))}
                />
              </div>
              <div className="mt-4 flex items-center gap-3 flex-wrap">
                {making ? (
                  <button
                    type="button"
                    className={SMALL_BUTTON}
                    onClick={() => abort.current?.abort()}
                  >
                    중지
                  </button>
                ) : (
                  <button
                    type="button"
                    className={PRIMARY_BUTTON}
                    disabled={busy || combos > (info?.max_variants ?? 0)}
                    onClick={makeVariants}
                  >
                    조합 {combos}개 만들기
                  </button>
                )}
                {making && (
                  <span className="text-xs text-muted-foreground">
                    만드는 중… {variants.length}개 끝남
                  </span>
                )}
                <button
                  type="button"
                  className={`${PRIMARY_BUTTON} ml-auto`}
                  disabled={picked.length === 0}
                  onClick={keep}
                >
                  고른 {picked.length}장 보관
                </button>
              </div>

              <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
                {variants.map((v) =>
                  v.message ? (
                    <div key={v.key} className="rounded-lg border border-border p-2 text-xs">
                      <p>{variantLabel(v)}</p>
                      <p className="mt-1 text-destructive">{v.message}</p>
                    </div>
                  ) : (
                    <div
                      key={v.key}
                      className={`rounded-lg border-2 p-1 ${
                        picked.includes(v.key) ? "border-primary" : "border-transparent"
                      }`}
                    >
                      <button
                        type="button"
                        title="크게 보기"
                        className="block w-full cursor-zoom-in"
                        onClick={() =>
                          setZoom({
                            items: made.map((m) => ({
                              url: variantUrl(m.key),
                              label: `${variantLabel(m)} · ${m.width}×${m.height}`,
                              key: m.key,
                            })),
                            index: made.findIndex((m) => m.key === v.key),
                          })
                        }
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={variantUrl(v.key)}
                          alt={variantLabel(v)}
                          loading="lazy"
                          className="aspect-square w-full rounded-md object-contain bg-muted"
                        />
                      </button>
                      <label className="mt-1 flex items-start gap-2 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          checked={picked.includes(v.key)}
                          onChange={() =>
                            setPicked((prev) =>
                              prev.includes(v.key)
                                ? prev.filter((k) => k !== v.key)
                                : [...prev, v.key]
                            )
                          }
                        />
                        <span>
                          {variantLabel(v)}
                          <span className="block text-[10px] text-muted-foreground tabular-nums">
                            {v.width}×{v.height}
                          </span>
                        </span>
                      </label>
                    </div>
                  )
                )}
              </div>
            </section>
          )}
        </div>

        {/* 오른쪽 — 보관한 사진 */}
        <aside className={`${CARD} min-h-0 overflow-y-auto`}>
          <div className="flex items-center gap-2">
            <h2 className={HEADING}>보관한 사진 {results.length}</h2>
            <button
              type="button"
              title="보관한 사진을 넘겨 보며 화질을 개선합니다"
              className={`${SMALL_BUTTON} ml-auto shrink-0 whitespace-nowrap`}
              disabled={!info || results.length === 0}
              onClick={() => setEnhancing(true)}
            >
              화질 개선
            </button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground break-all">{info?.result_dir}</p>
          <div className="mt-3 flex flex-col gap-2">
            {results.map((r, i) => (
              <div key={r.file} className="relative">
                <button
                  type="button"
                  className="block w-full cursor-zoom-in"
                  title={r.file}
                  onClick={() =>
                    setZoom({
                      items: results.map((x) => ({
                        url: `${API}/results/${encodeURIComponent(x.file)}?v=${x.created}`,
                        label: x.file,
                      })),
                      index: i,
                    })
                  }
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`${API}/results/${encodeURIComponent(r.file)}?v=${r.created}`}
                    alt={r.file}
                    loading="lazy"
                    className="w-full rounded-lg"
                  />
                </button>
                <button
                  type="button"
                  aria-label="보관한 사진 지우기"
                  onClick={() => removeResult(r.file)}
                  className="absolute right-1 top-1 h-5 w-5 rounded-full bg-background/80 text-xs leading-none cursor-pointer"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </aside>
      </main>

      {enhancing && info && results.length > 0 && (
        <EnhanceLayer
          results={results}
          info={info}
          onSaved={() =>
            call<{ results: Result[] }>("/results")
              .then((got) => setResults(got.results))
              .catch(fail)
          }
          onClose={() => setEnhancing(false)}
        />
      )}

      {/* 크게 보기 — 아무 곳이나 누르거나 Esc 로 닫고, ← → 로 넘기며 견준다. 뽑은 그림은 Space 로 고른다 */}
      {zoom && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-background/95 p-6"
          onClick={() => setZoom(null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={zoom.items[zoom.index].url}
            alt={zoom.items[zoom.index].label}
            className="min-h-0 max-h-full max-w-full object-contain shadow-[3px_5px_30px_rgba(0,0,0,0.22)]"
          />
          <p className="text-sm">
            {zoom.items[zoom.index].key && picked.includes(zoom.items[zoom.index].key ?? "") && (
              <span className="mr-2 font-semibold text-primary">고름</span>
            )}
            {zoom.items[zoom.index].label}
            <span className="ml-2 text-xs text-muted-foreground">
              {zoom.index + 1} / {zoom.items.length}
              {zoom.items.length > 1 && " · ← → 넘기기"}
              {zoom.items[zoom.index].key && " · Space 고르기"}
            </span>
          </p>
        </div>
      )}
    </div>
  );
}
