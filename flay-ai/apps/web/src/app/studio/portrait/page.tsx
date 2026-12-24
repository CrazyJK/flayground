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
/** 보관한 사진 */
type Result = { file: string; size: number; created: number };
type Info = {
  sources: Source[];
  source_dir: string;
  result_dir: string;
  face_models: string[];
  margin: [number, number];
  max_variants: number;
};
type StreamEvent =
  | { type: "progress"; value: number; found: number }
  | { type: "done"; scanned?: number; candidates?: Candidate[] }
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
  signal: AbortSignal,
) {
  const r = await check(
    await fetch(API + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }),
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

/** 조합의 화면 이름 — 밝게 · 선명하게 · 얼굴 복원. */
function variantLabel(v: Variant): string {
  const bright = BRIGHTS.find(([n]) => n === v.bright)?.[1] ?? v.bright;
  const enhance = ENHANCES.find(([n]) => n === v.enhance)?.[1] ?? v.enhance;
  const face = v.face ? (FACE_LABELS[v.face] ?? v.face) : "끔";
  return `밝게 ${bright} · 선명 ${enhance} · 얼굴 ${face}`;
}

/**
 * 고르는 버튼 묶음 — 누르면 그 값을 넣거나 뺀다.
 * @param title 묶음 이름
 * @param options [값, 화면 이름] 목록
 * @param picked 지금 고른 값들
 * @param onToggle 값을 눌렀을 때
 */
function Choice<T extends string | number>({
  title,
  options,
  picked,
  onToggle,
}: {
  title: string;
  options: [T, string][];
  picked: T[];
  onToggle: (value: T) => void;
}) {
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="w-20 text-xs text-muted-foreground">{title}</span>
      {options.map(([value, label]) => (
        <button
          key={String(value)}
          type="button"
          aria-pressed={picked.includes(value)}
          onClick={() => onToggle(value)}
          className={`rounded-lg border px-3 py-1 text-xs cursor-pointer active:scale-95 transition-transform ${
            picked.includes(value)
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border text-muted-foreground hover:text-foreground"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * 인물 사진 뽑기 — 서버 소스 폴더의 라이브 포토·영상·사진을 하나씩 보며 기준 인물의 얼굴이 잘 나온
 * 사진을 골라 보관한다.
 * 왼쪽: 소스 목록과 기준 얼굴. 가운데: ① 장면에서 얼굴을 골라 기준으로 삼고 ② 소스를 훑어 후보를
 * 받고 ③ 후보 하나를 밝게 × 선명하게 × 얼굴 복원 조합으로 만들어 ④ 고른 것만 보관한다.
 * 오른쪽: 보관한 사진.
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
  const [picked, setPicked] = useState<string[]>([]);
  const [making, setMaking] = useState(false);
  const [zoom, setZoom] = useState<{ items: ZoomItem[]; index: number } | null>(null);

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
    [fail],
  );

  // 처음 열 때 — 소스·기준 얼굴·보관한 사진을 읽고, 얼굴 복원은 있는 모델을 모두 고른 채로 시작한다
  useEffect(() => {
    loadSources().then((got) => {
      if (got) setFaceModels(["", ...got.face_models]);
    });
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
   * 소스를 고른다 — 사진이 있으면 사진부터, 없으면 영상의 처음부터 보여 주고 훑어 둔 후보를 읽는다.
   * @param next 고른 소스
   */
  const pickSource = (next: Source) => {
    setSource(next);
    setT(next.image ? null : 0);
    setSeek(0);
    setFaces(null);
    setCandidate(null);
    setVariants([]);
    setPicked([]);
    setCandidates([]);
    setScanned(null);
    setError("");
    call<{ scanned: number | null; candidates: Candidate[] }>(
      `/candidates?${query({ name: next.name })}`,
    )
      .then((got) => {
        setCandidates(got.candidates);
        setScanned(got.scanned);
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
        abort.current.signal,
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
        abort.current.signal,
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

  // 크게 보기 — Esc 닫기, ← → 넘기기, Space 고르기
  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoom(null);
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const step = e.key === "ArrowLeft" ? -1 : 1;
        const count = zoom.items.length;
        setZoom({ ...zoom, index: (zoom.index + step + count) % count });
      } else if (e.key === " ") {
        e.preventDefault();
        const key = zoom.items[zoom.index].key;
        if (key) setPicked((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom]);

  const name = source?.name ?? "";
  const frameUrl = source ? `${API}/frame?${query({ name, t })}` : "";
  const variantUrl = (key: string) =>
    `${API}/variants/image?${query({ name, id: candidate?.id, key, v: scanned })}`;
  const made = variants.filter((v) => !v.message);
  const combos = brights.length * enhances.length * faceModels.length;
  const faceOptions: [string, string][] = [
    ["", "끔"],
    ...(info?.face_models ?? []).map((m): [string, string] => [m, FACE_LABELS[m] ?? m]),
  ];

  return (
    <div className="relative flex-1 flex flex-col min-h-0">
      <AppHeader active="portrait" />

      <main className="flex-1 min-h-0 grid grid-cols-[260px_minmax(0,1fr)_200px] gap-4 p-4 font-sans">
        {/* 왼쪽 — 소스 목록과 기준 얼굴 */}
        <aside className="min-h-0 overflow-y-auto flex flex-col gap-4">
          <section className={CARD}>
            <div className="flex items-center gap-2">
              <h2 className={HEADING}>소스</h2>
              <button type="button" className={`${SMALL_BUTTON} ml-auto`} onClick={loadSources}>
                새로 고침
              </button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground break-all">{info?.source_dir}</p>
            <ul className="mt-3 flex flex-col gap-1">
              {info?.sources.map((s) => (
                <li key={s.name}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => pickSource(s)}
                    className={`w-full rounded-lg px-3 py-2 text-left cursor-pointer disabled:cursor-not-allowed ${
                      s.name === source?.name ? "bg-primary text-primary-foreground" : "hover:bg-muted"
                    }`}
                  >
                    <span className="block text-sm break-all">{s.name}</span>
                    <span className="block text-xs opacity-70">
                      {KIND_LABELS[s.kind]}
                      {s.duration !== null && ` · ${clock(s.duration)}`}
                      {s.candidates !== null && ` · 후보 ${s.candidates}`}
                    </span>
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

          <section className={CARD}>
            <h2 className={HEADING}>기준 얼굴</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              장면에서 얼굴을 찾아 눌러 더합니다. 각도·표정이 다른 얼굴을 여러 개 두면 더 잘 찾습니다.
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

        {/* 가운데 — 장면 · 후보 · 조합 */}
        <div className="min-h-0 overflow-y-auto flex flex-col gap-4">
          {error && <p className="text-xs text-destructive">{error}</p>}
          {!source && (
            <p className="text-sm text-muted-foreground">왼쪽에서 소스를 고르세요.</p>
          )}

          {source && (
            <section className={CARD}>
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
                <button
                  type="button"
                  className={`${SMALL_BUTTON} ml-auto`}
                  disabled={finding || busy}
                  onClick={findFaces}
                >
                  {finding ? "찾는 중…" : "얼굴 찾기"}
                </button>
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
                  <img src={frameUrl} alt="장면" className="block max-h-[52vh] max-w-full rounded-lg" />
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
                {faces === null
                  ? "대상 인물이 잘 보이는 장면에서 얼굴 찾기를 누르세요."
                  : faces.length === 0
                    ? "이 장면에는 얼굴이 없습니다."
                    : "상자를 누르면 그 얼굴을 기준에 더합니다. 숫자는 지금 기준과 닮은 정도입니다."}
              </p>
            </section>
          )}

          {source && (
            <section className={CARD}>
              <div className="flex items-center gap-3 flex-wrap">
                <h2 className={HEADING}>② 후보</h2>
                <span className="text-xs text-muted-foreground">
                  {scanned === null ? "아직 훑지 않았습니다" : `${candidates.length}장 · 점수가 높은 것부터`}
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
                    <div className="h-full bg-primary" style={{ width: `${progress.value * 100}%` }} />
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    훑는 중 {Math.round(progress.value * 100)}% · 기준 인물이 나온 프레임 {progress.found}
                  </p>
                </div>
              )}
              {refs.length === 0 && (
                <p className="mt-2 text-xs text-muted-foreground">먼저 기준 얼굴을 하나 이상 더하세요.</p>
              )}
              <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2">
                {candidates.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    disabled={busy}
                    onClick={() => pickCandidate(c)}
                    className={`rounded-lg border-2 p-1 text-left cursor-pointer disabled:cursor-not-allowed ${
                      c.id === candidate?.id ? "border-primary" : "border-transparent hover:border-border"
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

          {source && candidate && (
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
                  <button type="button" className={SMALL_BUTTON} onClick={() => abort.current?.abort()}>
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
                {making && <span className="text-xs text-muted-foreground">만드는 중… {variants.length}개 끝남</span>}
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
                              prev.includes(v.key) ? prev.filter((k) => k !== v.key) : [...prev, v.key],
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
                  ),
                )}
              </div>
            </section>
          )}
        </div>

        {/* 오른쪽 — 보관한 사진 */}
        <aside className={`${CARD} min-h-0 overflow-y-auto`}>
          <h2 className={HEADING}>보관한 사진 {results.length}</h2>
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

      {/* 크게 보기 — 아무 곳이나 누르거나 Esc 로 닫고, ← → 로 넘기며 견준다. 조합은 Space 로 고른다 */}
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
