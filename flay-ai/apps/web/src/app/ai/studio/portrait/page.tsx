"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import AppHeader from "../../../_components/AppHeader";
import { SMALL_BUTTON } from "../ui";
import {
  API,
  call,
  KIND_LABELS,
  query,
  stream,
  type Candidate,
  type Info,
  type Pick,
  type Picks,
  type Result,
  type Source,
  type Variant,
} from "./api";
import EnhanceLayer from "./EnhanceLayer";
import {
  BRIGHTS,
  CARD,
  Choice,
  ENHANCES,
  FACE_LABELS,
  HEADING,
  PRIMARY_BUTTON,
  toggle,
  variantLabel,
} from "./shared";

// 둘 중 하나를 고르는 버튼 — 고른 쪽을 강조색으로
const SWITCH_BUTTON = `${SMALL_BUTTON} aria-pressed:border-primary aria-pressed:text-primary`;

// 화면에서 숨긴 예전 흐름(기준 얼굴 · 훑기 · 후보 · 화질 개선 조합) — true 로 바꾸면 다시 보인다(코드는 그대로 둔다)
const LEGACY_UI: boolean = false;

// 소스 목록 필터 — 사진(JPG)이 있는 소스 · 영상(MOV)이 있는 소스. 라이브 포토는 둘 다에 든다
const FILTERS = [
  ["all", "전체"],
  ["image", "JPG"],
  ["video", "MOV"],
] as const;
type Filter = (typeof FILTERS)[number][0];

/** 기준 얼굴 하나 */
type Reference = { id: string; source: string; t: number | null };
/** 장면에서 찾은 얼굴 — box 는 [x, y, w, h] 0~1, sim 은 기준과의 유사도(기준이 없으면 null) */
type Face = { box: [number, number, number, number]; score: number; sim: number | null };
const NO_PICKS: Picks = { picked: null, t: null, point: null, note: "", items: [] };
/** 크게 보기에 넘기는 그림 하나 — key 가 있으면 고르기 표시를 할 수 있다 */
type ZoomItem = { url: string; label: string; key?: string };

/** 초를 분:초로. */
const clock = (sec: number) =>
  `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

/** 처음에 골라 둘 그림 — 흐린 것(초점이 나갔거나 흔들린 것)을 뺀 나머지의 id. */
const goodPicks = (items: Pick[]) => items.filter((p) => !p.blurry).map((p) => p.id);

/** 뽑은 그림의 화면 이름 — 누른 장면 · 사진 · 영상의 시각. */
const pickLabel = (p: Pick) =>
  p.id === "scene" ? "누른 장면" : p.t === null ? "사진" : `영상 ${p.t.toFixed(1)}초`;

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
          role="dialog"
          aria-modal="true"
          aria-label="크게 보기"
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
