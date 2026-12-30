"use client";

import { useCallback, useEffect, useState } from "react";
import AppHeader from "../../../../_components/AppHeader";
import { failure } from "../../../../_components/api";
import { DropOverlay, useImageDropPaste } from "../../../../_components/useImageDropPaste";
import { SMALL_BUTTON } from "../../ui";
import { API, call, query } from "../api";
import { CARD, HEADING, PRIMARY_BUTTON } from "../shared";

/** 사진 하나 — kind 가 result 면 보관한 사진의 파일 이름, source 면 소스 이름 */
type Photo = { kind: "result" | "source"; name: string };
/** 한 번 돌린 결과 — sim 은 참조 얼굴들과 닮은 정도(보내기 전 → 돌아온 뒤) */
type Run = {
  id: string;
  created: number;
  target: Photo;
  refs: Photo[];
  margin: number;
  resolution: string;
  prompt: string;
  model: string;
  provider: string | null;
  cost: number | null;
  side: number;
  width: number;
  height: number;
  sim_before: number | null;
  sim_after: number | null;
};
/** 고를 수 있는 편집 모델 — zdr 이 false 면 제공사가 보낸 사진을 보관할 수 있다 */
type Model = { id: string; label: string; zdr: boolean; max_refs: number; resolutions: string[] };
type Info = {
  images: Photo[];
  runs: Run[];
  configured: boolean;
  models: Model[];
  result_dir: string;
  resolution: string;
  margin: number;
  prompt: string;
};
/** 크게 보기에 넘기는 그림 하나 */
type ZoomItem = { url: string; label: string };

// 결과 하나의 그림 셋 — [서버의 file 값, 화면 이름, 보관할 수 있는지]
const PICTURES: [string, string, boolean][] = [
  ["in", "보낸 얼굴", false],
  ["face", "다시 그린 얼굴", true],
  ["whole", "원본에 붙인 것", true],
];
const MARGIN_RANGE = [1.2, 4] as const; // 여백 슬라이더 범위(서버가 받는 범위 안)

/** 모델·결과 크기를 고르는 단추의 모양. */
const choiceClass = (on: boolean) =>
  `rounded-lg border px-3 py-1 text-xs cursor-pointer active:scale-95 transition-transform ${
    on
      ? "border-primary bg-primary text-primary-foreground"
      : "border-border text-muted-foreground hover:text-foreground"
  }`;

/** 두 사진이 같은 것인지. */
const same = (a: Photo, b: Photo) => a.kind === b.kind && a.name === b.name;

/** 사진을 보여 줄 주소 — 보관한 사진은 그 파일, 소스는 사진 장면. */
const photoUrl = (p: Photo) =>
  p.kind === "result"
    ? `${API}/results/${encodeURIComponent(p.name)}`
    : `${API}/frame?${query({ name: p.name })}`;

/** 결과의 그림 주소. */
const runUrl = (id: string, file: string) => `${API}/refine/image?${query({ id, file })}`;

/**
 * 얼굴 개선 — 고른 사진의 얼굴을 같은 인물의 다른 사진들을 참고해 외부 편집 모델로 다시 그린다.
 * 왼쪽: 보관한 사진과 소스의 사진(누르면 고칠 사진, 체크하면 참조). 가운데: ① 고칠 사진 ② 참조·모델·
 * 여백·결과 크기·지시문을 정해 실행. 오른쪽: ③ 돌아온 결과(보낸 얼굴 · 다시 그린 얼굴 · 원본에 붙인 것)를 견주고
 * 고른 것만 보관한다. 실행을 누를 때만 얼굴 둘레를 잘라 OpenRouter 로 보낸다.
 */
export default function RefinePage() {
  const [info, setInfo] = useState<Info | null>(null);
  const [target, setTarget] = useState<Photo | null>(null);
  const [refs, setRefs] = useState<Photo[]>([]);
  const [added, setAdded] = useState<string[]>([]); // 이 화면에서 끌어다 놓은 소스의 이름들(최근 것부터)
  const [modelId, setModelId] = useState("");
  const [margin, setMargin] = useState(2);
  const [resolution, setResolution] = useState("2K");
  const [prompt, setPrompt] = useState("");
  const [running, setRunning] = useState(false);
  const [picked, setPicked] = useState<string[]>([]); // "결과id:그림" 들
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [zoom, setZoom] = useState<{ items: ZoomItem[]; index: number } | null>(null);

  const model = info?.models.find((m) => m.id === modelId);

  /** 실패한 일을 화면에 알린다. */
  const fail = useCallback((e: unknown) => setError(e instanceof Error ? e.message : String(e)), []);

  /** 사진 목록과 결과를 다시 읽는다. */
  const load = useCallback(
    () =>
      call<Info>("/refine")
        .then((got) => {
          setInfo(got);
          return got;
        })
        .catch(fail),
    [fail],
  );

  // 처음 열 때 — 목록을 읽고 설정의 처음 값으로 채운다
  useEffect(() => {
    load().then((got) => {
      if (!got) return;
      setModelId(got.models[0].id);
      setMargin(got.margin);
      setResolution(got.resolution);
      setPrompt(got.prompt);
    });
  }, [load]);

  /**
   * 사진들을 소스 폴더에 올리고 목록 맨 위에 보인다 — 받지 못한 사진이 있으면 그 까닭을 알린다.
   * @param files 올릴 사진들
   */
  const addPhotos = async (files: File[]) => {
    setError("");
    setNotice(`사진 ${files.length}장을 올리는 중…`);
    const names: string[] = [];
    const failed: string[] = [];
    for (const file of files) {
      const body = new FormData();
      body.append("file", file);
      try {
        const r = await fetch(`${API}/sources`, { method: "POST", body });
        if (!r.ok) throw await failure(r);
        names.unshift(((await r.json()) as { name: string }).name);
      } catch (e) {
        failed.push(e instanceof Error ? e.message : String(e));
      }
    }
    setAdded((prev) => [...new Set([...names, ...prev])]);
    setNotice(names.length > 0 ? `사진 ${names.length}장을 추가했습니다.` : "");
    if (failed.length > 0) setError(failed.join(" / "));
    await load();
  };
  const { dragOver, dragReject, dropProps } = useImageDropPaste((_, files) => void addPhotos(files));

  /**
   * 고칠 사진을 고른다 — 참조에 들어 있었으면 뺀다.
   * @param next 고른 사진
   */
  const pickTarget = (next: Photo) => {
    setTarget(next);
    setRefs((prev) => prev.filter((r) => !same(r, next)));
    setPicked([]);
    setError("");
    setNotice("");
  };

  /**
   * 참조 사진에 넣거나 뺀다(상한을 넘기면 넣지 않는다).
   * @param photo 사진
   */
  const toggleRef = (photo: Photo) =>
    setRefs((prev) => {
      if (prev.some((r) => same(r, photo))) return prev.filter((r) => !same(r, photo));
      return prev.length < (model?.max_refs ?? 0) ? [...prev, photo] : prev;
    });

  /**
   * 모델을 고른다 — 고른 결과 크기를 그 모델이 받지 않으면 처음 값으로 되돌린다.
   * @param next 고른 모델
   */
  const pickModel = (next: Model) => {
    setModelId(next.id);
    if (info && !next.resolutions.includes(resolution)) setResolution(info.resolution);
  };

  /** 고칠 사진과 참조의 얼굴 둘레를 모델에 보내 얼굴을 다시 그린다. */
  const run = async () => {
    if (!target) return;
    setError("");
    setNotice("");
    setRunning(true);
    try {
      await call<Run>("/refine/run", "POST", { target, refs, margin, resolution, prompt, model: modelId });
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setRunning(false);
    }
  };

  /** 고른 그림들을 보관 폴더에 저장한다(결과마다 한 번씩 요청). */
  const keep = async () => {
    const byRun = new Map<string, string[]>();
    for (const key of picked) {
      const [id, file] = key.split(":");
      byRun.set(id, [...(byRun.get(id) ?? []), file]);
    }
    try {
      let count = 0;
      for (const [id, files] of byRun) {
        const got = await call<{ saved: string[] }>("/refine/keep", "POST", { id, files });
        count += got.saved.length;
      }
      setPicked([]);
      setNotice(`${count}장을 ${info?.result_dir} 에 보관했습니다.`);
      await load();
    } catch (e) {
      fail(e);
    }
  };

  /**
   * 결과 하나를 지운다(보관한 사진은 그대로).
   * @param id 결과 id
   */
  const removeRun = (id: string) =>
    call(`/refine/runs/${encodeURIComponent(id)}`, "DELETE")
      .then(() => {
        setPicked((prev) => prev.filter((k) => !k.startsWith(`${id}:`)));
        return load();
      })
      .catch(fail);

  // 크게 보기 — Esc 닫기, ← → 넘기기
  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoom(null);
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const step = e.key === "ArrowLeft" ? -1 : 1;
        const count = zoom.items.length;
        setZoom({ ...zoom, index: (zoom.index + step + count) % count });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom]);

  const runs = info && target ? info.runs.filter((r) => same(r.target, target)) : [];
  const sources = info?.images.filter((p) => p.kind === "source") ?? [];
  const fresh = added.flatMap((name) => sources.filter((p) => p.name === name));
  const groups: [string, Photo[]][] = [
    ...(fresh.length > 0 ? [["추가한 사진", fresh] as [string, Photo[]]] : []),
    ["보관한 사진", info?.images.filter((p) => p.kind === "result") ?? []],
    ["소스의 사진", sources.filter((p) => !added.includes(p.name))],
  ];

  return (
    <div className="relative flex-1 flex flex-col min-h-0" {...dropProps}>
      <AppHeader active="refine" />
      {dragOver && <DropOverlay reject={dragReject} />}

      <main className="flex-1 min-h-0 grid grid-cols-[36%_minmax(0,1fr)_minmax(0,1.2fr)] gap-4 p-4 font-sans">
        {/* 왼쪽 — 고를 수 있는 사진 */}
        <aside className={`${CARD} min-h-0 overflow-y-auto`}>
          <div className="flex items-center gap-2">
            <h2 className={HEADING}>사진</h2>
            <button type="button" className={`${SMALL_BUTTON} ml-auto`} onClick={load}>
              새로 고침
            </button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            사진을 누르면 고칠 사진이 되고, 참조에 체크하면 같은 인물의 참고 사진으로 함께 보냅니다.
            탐색기에서 사진을 이 화면에 끌어다 놓으면 소스 폴더에 추가됩니다.
          </p>
          {groups.map(([title, photos]) => (
            <div key={title} className="mt-4">
              <h3 className="text-xs text-muted-foreground">
                {title} {photos.length}
              </h3>
              <div className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-2">
                {photos.map((p) => {
                  const isTarget = target !== null && same(p, target);
                  const isRef = refs.some((r) => same(r, p));
                  return (
                    <div
                      key={p.name}
                      className={`rounded-lg border-2 p-1 ${
                        isTarget ? "border-primary" : "border-transparent"
                      }`}
                    >
                      <button
                        type="button"
                        title={`${p.name} — 고칠 사진으로`}
                        disabled={running}
                        onClick={() => pickTarget(p)}
                        className="block w-full cursor-pointer disabled:cursor-not-allowed"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={photoUrl(p)}
                          alt={p.name}
                          loading="lazy"
                          className="aspect-square w-full rounded-md object-cover"
                        />
                      </button>
                      <label className="mt-1 flex items-center gap-1 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isRef}
                          disabled={isTarget || running}
                          onChange={() => toggleRef(p)}
                        />
                        {isTarget ? "고칠 사진" : "참조"}
                      </label>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </aside>

        {/* 가운데 — 고칠 사진 · 설정 */}
        <div className="min-h-0 overflow-y-auto flex flex-col gap-4">
          {error && <p className="text-xs text-destructive">{error}</p>}
          {notice && <p className="text-xs text-muted-foreground">{notice}</p>}
          {info && !info.configured && (
            <p className="text-xs text-destructive">
              OpenRouter API 키가 없습니다. 서버의 flay-ai 폴더에 .env.openrouter 파일을 만들어 키만 한 줄로
              넣으면 됩니다(API 재시작은 필요 없습니다).
            </p>
          )}
          {!target && <p className="text-sm text-muted-foreground">왼쪽에서 고칠 사진을 고르세요.</p>}

          {target && (
            <section className={CARD}>
              <h2 className={HEADING}>① 고칠 사진</h2>
              <p className="mt-1 text-xs text-muted-foreground break-all">{target.name}</p>
              <div className="mt-3 flex justify-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={photoUrl(target)}
                  alt="고칠 사진"
                  className="block max-h-[40vh] max-w-full rounded-lg"
                />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                이 사진에서 기준 얼굴과 가장 닮은 얼굴(기준 얼굴이 없으면 가장 큰 얼굴)을 고칩니다.
              </p>
            </section>
          )}

          {target && info && model && (
            <section className={CARD}>
              <h2 className={HEADING}>② 설정</h2>
              <div className="mt-3 flex flex-col gap-3">
                <div className="flex items-start gap-2">
                  <span
                    className={`w-20 pt-1 text-xs ${
                      refs.length > model.max_refs ? "text-destructive" : "text-muted-foreground"
                    }`}
                  >
                    참조 {refs.length}/{model.max_refs}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {refs.length === 0 && (
                      <span className="pt-1 text-xs text-muted-foreground">
                        왼쪽에서 같은 인물이 또렷하게 찍힌 사진에 체크하세요. 고칠 사진과 각도가 비슷한
                        것부터 2~4장을 권합니다.
                      </span>
                    )}
                    {refs.map((r) => (
                      <div key={`${r.kind}:${r.name}`} className="relative">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={photoUrl(r)}
                          alt={r.name}
                          title={r.name}
                          className="h-16 w-16 rounded-lg object-cover"
                        />
                        <button
                          type="button"
                          aria-label="참조에서 빼기"
                          onClick={() => toggleRef(r)}
                          className="absolute right-1 top-1 h-5 w-5 rounded-full bg-background/80 text-xs leading-none cursor-pointer"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="w-20 text-xs text-muted-foreground">모델</span>
                  {info.models.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={m.id === modelId}
                      onClick={() => pickModel(m)}
                      className={choiceClass(m.id === modelId)}
                    >
                      {m.label}
                    </button>
                  ))}
                  {!model.zdr && (
                    <span className="text-xs text-destructive">제공사가 보낸 사진을 보관할 수 있습니다</span>
                  )}
                </div>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="w-20">여백</span>
                  <input
                    type="range"
                    min={MARGIN_RANGE[0]}
                    max={MARGIN_RANGE[1]}
                    step={0.2}
                    value={margin}
                    onChange={(e) => setMargin(Number(e.target.value))}
                  />
                  <span className="tabular-nums">얼굴의 {margin.toFixed(1)}배를 잘라 보냄</span>
                </label>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="w-20 text-xs text-muted-foreground">결과 크기</span>
                  {model.resolutions.map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={resolution === value}
                      onClick={() => setResolution(value)}
                      className={choiceClass(resolution === value)}
                    >
                      {value}
                    </button>
                  ))}
                  <span className="text-xs text-muted-foreground">클수록 비쌉니다</span>
                </div>
                <div className="flex items-start gap-2">
                  <span className="w-20 pt-2 text-xs text-muted-foreground">지시문</span>
                  <div className="flex-1">
                    <textarea
                      value={prompt}
                      onChange={(e) => setPrompt(e.target.value)}
                      rows={6}
                      maxLength={2000}
                      className="w-full rounded-[18px] border border-border bg-background px-4 py-3 text-sm"
                      aria-label="지시문"
                    />
                    <button
                      type="button"
                      className={`${SMALL_BUTTON} mt-1`}
                      onClick={() => setPrompt(info.prompt)}
                    >
                      처음 지시문으로
                    </button>
                  </div>
                </div>
              </div>
              <div className="mt-4 flex items-center gap-3 flex-wrap">
                <button
                  type="button"
                  className={PRIMARY_BUTTON}
                  disabled={
                    running || !info.configured || !prompt.trim() || refs.length > model.max_refs
                  }
                  onClick={run}
                >
                  {running ? "그리는 중…" : "얼굴 다시 그리기"}
                </button>
                <span className="text-xs text-muted-foreground">
                  누르면 고칠 사진과 참조 {refs.length}장의 얼굴 둘레만 잘라 OpenRouter({model.id})로
                  보냅니다. {model.zdr ? "보관하지 않는 제공사로만 보냅니다." : "제공사가 보관할 수 있습니다."}
                </span>
              </div>
            </section>
          )}

        </div>

        {/* 오른쪽 — 결과 */}
        <div className="min-h-0 overflow-y-auto">
          {target && (
            <section className={CARD}>
              <div className="flex items-center gap-3 flex-wrap">
                <h2 className={HEADING}>③ 결과 {runs.length}</h2>
                <span className="text-xs text-muted-foreground">
                  닮음은 참조 얼굴들과 닮은 정도입니다 — 다시 그린 뒤 값이 내려가면 본인에게서 멀어진 것입니다.
                </span>
                <button
                  type="button"
                  className={`${PRIMARY_BUTTON} ml-auto`}
                  disabled={picked.length === 0}
                  onClick={keep}
                >
                  고른 {picked.length}장 보관
                </button>
              </div>
              <div className="mt-3 flex flex-col gap-4">
                {runs.map((r) => (
                  <div key={r.id} className="rounded-lg border border-border p-3">
                    <div className="flex items-center gap-2">
                      <p className="text-xs tabular-nums">
                        <span className="font-semibold">
                          {info?.models.find((m) => m.id === r.model)?.label ?? r.model}
                        </span>{" "}
                        · 참조 {r.refs.length}장 · {r.resolution} · 여백 {r.margin.toFixed(1)}배 · 닮음{" "}
                        {r.sim_before === null ? "–" : r.sim_before.toFixed(2)} →{" "}
                        <span className="font-semibold">
                          {r.sim_after === null ? "얼굴 못 찾음" : r.sim_after.toFixed(2)}
                        </span>
                        {r.cost !== null && ` · $${r.cost.toFixed(3)}`}
                        {r.provider && ` · ${r.provider}`}
                      </p>
                      <button
                        type="button"
                        className={`${SMALL_BUTTON} ml-auto`}
                        onClick={() => removeRun(r.id)}
                      >
                        지우기
                      </button>
                    </div>
                    <div className="mt-2 grid grid-cols-3 gap-3">
                      {PICTURES.map(([file, label, keepable], i) => {
                        const key = `${r.id}:${file}`;
                        const size =
                          file === "in" ? `원본 ${r.side}px` : file === "face" ? `${r.width}×${r.height}` : "원본 크기";
                        return (
                          <div
                            key={file}
                            className={`rounded-lg border-2 p-1 ${
                              picked.includes(key) ? "border-primary" : "border-transparent"
                            }`}
                          >
                            <button
                              type="button"
                              title="크게 보기"
                              className="block w-full cursor-zoom-in"
                              onClick={() =>
                                setZoom({
                                  items: PICTURES.map(([f, l]) => ({ url: runUrl(r.id, f), label: l })),
                                  index: i,
                                })
                              }
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={runUrl(r.id, file)}
                                alt={label}
                                loading="lazy"
                                className="aspect-square w-full rounded-md object-contain bg-muted"
                              />
                            </button>
                            <label className="mt-1 flex items-center gap-2 text-xs cursor-pointer">
                              {keepable && (
                                <input
                                  type="checkbox"
                                  checked={picked.includes(key)}
                                  onChange={() =>
                                    setPicked((prev) =>
                                      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
                                    )
                                  }
                                />
                              )}
                              {label}
                              <span className="text-[10px] text-muted-foreground tabular-nums">{size}</span>
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
                {runs.length === 0 && (
                  <p className="text-xs text-muted-foreground">아직 이 사진으로 돌린 결과가 없습니다.</p>
                )}
              </div>
            </section>
          )}
        </div>
      </main>

      {/* 크게 보기 — 아무 곳이나 누르거나 Esc 로 닫고, ← → 로 보낸 얼굴과 결과를 넘기며 견준다 */}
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
            {zoom.items[zoom.index].label}
            <span className="ml-2 text-xs text-muted-foreground">
              {zoom.index + 1} / {zoom.items.length} · ← → 넘기기
            </span>
          </p>
        </div>
      )}
    </div>
  );
}
