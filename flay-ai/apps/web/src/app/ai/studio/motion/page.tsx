"use client";

import { useEffect, useRef, useState } from "react";
import { api, API_BASE, failure, readSse } from "../../../_components/api";
import AppHeader from "../../../_components/AppHeader";
import { DropOverlay, useImageDropPaste } from "../../../_components/useImageDropPaste";
import { SMALL_BUTTON } from "../ui";

/** 직접 지시의 움직임 이름 — 적은 지시문과 끝 사진으로 그린다 */
const FREE = "free";

/** 모델·움직임·지시문을 기억하는 localStorage 키 */
const STORAGE_KEY = "flayai-motion-state";

/** 브라우저가 기억하는 것 */
type Saved = { model?: string; move?: string; prompt?: string; promptEn?: string };

/**
 * 기억해 둔 모델·움직임·지시문을 읽는다.
 * @returns 기억한 값. 없거나 읽지 못하면 빈 객체
 */
function readSaved(): Saved {
  try {
    return (JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null") as Saved | null) ?? {};
  } catch {
    return {};
  }
}

/** 고를 수 있는 모델(ready 는 모델 파일이 서버에 모두 있는지)·움직임·길이 */
type Options = {
  models: { name: string; label: string; ready: boolean }[];
  max_prompt: number;
  moves: { name: string; label: string }[];
  seconds: { min: number; max: number; value: number };
  save_dir: string;
};

/** 서버에 저장된 결과 영상 하나 */
type Item = {
  file: string;
  created: string | number;
  bytes: number;
  move?: string;
  label?: string;
  model?: string;
  prompt?: string;
  prompt_en?: string;
  last_name?: string;
  seconds?: number;
  seed?: number;
  width?: number;
  height?: number;
  source_name?: string;
  elapsed?: number;
};

/** 만들기 요청이 보내는 SSE 이벤트 */
type MotionEvent =
  | { type: "stage"; label: string }
  | { type: "progress"; value: number; max: number }
  | { type: "preview"; image: string }
  | ({ type: "done" } & Item)
  | { type: "error"; message: string };

/**
 * 결과 영상의 주소.
 * @param file 결과 파일 이름
 * @returns 서버가 그 파일을 주는 주소
 */
const resultUrl = (file: string) =>
  `${API_BASE}/api/photo/motion/results/${encodeURIComponent(file)}`;

/**
 * 잡은 오류를 화면에 보일 문구로 바꾼다.
 * @param e 잡은 값
 * @returns 오류 문구
 */
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * 고른 것과 고르지 않은 것을 구분하는 선택 버튼의 클래스.
 * @param on 고른 것인지
 * @returns Tailwind 클래스
 */
const choice = (on: boolean) =>
  `rounded-lg border px-3 py-2 text-sm cursor-pointer active:scale-95 transition-transform disabled:cursor-not-allowed disabled:opacity-40 ${
    on ? "border-primary text-primary font-semibold" : "border-border"
  }`;

/**
 * 사진 한 장을 고르고 보이는 칸.
 * @param label 칸 이름
 * @param file 고른 사진. 없으면 null
 * @param empty 고르지 않았을 때의 안내
 * @param disabled 바꿀 수 없는지
 * @param onPick 사진을 골랐을 때 부르는 함수
 * @param onClear 고른 사진을 뺄 때 부르는 함수. 없으면 빼기 버튼이 없다
 * @returns 칸
 */
function PhotoSlot({
  label,
  file,
  empty,
  disabled,
  onPick,
  onClear,
}: {
  label: string;
  file: File | null;
  empty: string;
  disabled: boolean;
  onPick: (f: File) => void;
  onClear?: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [url, setUrl] = useState("");

  // 미리 보기 주소는 사진을 바꾸거나 화면을 떠날 때 거둔다
  useEffect(() => {
    if (!file) return;
    const next = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-tight">{label}</h2>
        {file && onClear && (
          <button onClick={onClear} disabled={disabled} className={SMALL_BUTTON}>
            빼기
          </button>
        )}
      </div>
      <button
        onClick={() => inputRef.current?.click()}
        disabled={disabled}
        className="flex min-h-48 w-full items-center justify-center rounded-[18px] border border-border bg-muted p-3 cursor-pointer disabled:cursor-not-allowed"
      >
        {file && url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={label} className="max-h-[40vh] max-w-full rounded-lg" />
        ) : (
          <span className="text-xs text-muted-foreground">{empty}</span>
        )}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onPick(f);
          e.target.value = "";
        }}
      />
      {file && <p className="break-all text-xs text-muted-foreground">{file.name}</p>}
    </div>
  );
}

/**
 * 사진 → 영상 화면. 사진 한 장으로 카메라만 조금 움직이거나 적은 지시문대로 움직이는 짧은 영상을 만들고,
 * 저장된 결과를 보고 내려받고 지운다.
 * @returns 화면
 */
export default function MotionPage() {
  const [options, setOptions] = useState<Options | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [last, setLast] = useState<File | null>(null); // 끝 사진(직접 지시에서만)
  const [model, setModel] = useState("");
  const [move, setMove] = useState("");
  const [prompt, setPrompt] = useState(""); // 직접 쓰는 지시문
  const [promptEn, setPromptEn] = useState(""); // 한글 지시문을 옮긴 영문 — 확인하고 고칠 수 있다
  const [translating, setTranslating] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [results, setResults] = useState<Item[]>([]);
  const [shownFile, setShownFile] = useState("");
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState("");
  const [progress, setProgress] = useState<{ value: number; max: number } | null>(null);
  const [preview, setPreview] = useState(""); // 만드는 도중의 모습(data URL)
  const [elapsed, setElapsed] = useState(0); // 만들기를 시작한 뒤 지난 시간(초)
  const [error, setError] = useState("");

  const aborter = useRef<AbortController | null>(null);

  // 화면에 들어올 때 선택지와 저장된 결과를 받는다
  useEffect(() => {
    api<Options>("/api/photo/motion/options")
      .then((o) => {
        setOptions(o);
        const saved = readSaved();
        const usable = o.models.filter((m) => m.ready);
        setModel(
          (usable.find((m) => m.name === saved.model) ?? usable[0] ?? o.models[0])?.name ?? ""
        );
        setMove((o.moves.find((m) => m.name === saved.move) ?? o.moves[0])?.name ?? "");
        setPrompt(saved.prompt ?? "");
        setPromptEn(saved.promptEn ?? "");
        setSeconds(o.seconds.value);
      })
      .catch((e) => setError(`설정을 받지 못했습니다: ${message(e)}`));
    api<{ results: Item[] }>("/api/photo/motion/results")
      .then((j) => {
        setResults(j.results);
        setShownFile((f) => f || (j.results[0]?.file ?? ""));
      })
      .catch((e) => setError(`결과 목록을 받지 못했습니다: ${message(e)}`));
  }, []);

  // 고른 모델·움직임과 지시문을 기억한다 — 선택지를 받아 되살린 뒤부터
  useEffect(() => {
    if (!options) return;
    const saved: Saved = { model, move, prompt, promptEn };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  }, [options, model, move, prompt, promptEn]);

  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(id);
  }, [running]);

  const free = move === FREE;
  const korean = /[가-힣]/.test(prompt); // 번역해야 만들 수 있는 지시문인지
  const promptReady = korean ? !!promptEn.trim() && !/[가-힣]/.test(promptEn) : !!prompt.trim();
  const chosenModel = options?.models.find((m) => m.name === model);

  // 끌어 놓거나 붙여 넣은 사진 — 직접 지시에서 첫 사진만 있으면 끝 사진으로, 한 번에 두 장이면 차례로 넣는다
  const { dragOver, dragReject, dropProps } = useImageDropPaste((f, files) => {
    if (running) return;
    setError("");
    if (free && files.length > 1) {
      setFile(files[0]);
      setLast(files[1]);
    } else if (free && file && !last) setLast(f);
    else setFile(f);
  });

  /** 한글 지시문을 영문으로 옮겨 확인 칸에 넣는다. */
  async function translate() {
    if (translating || running) return;
    setError("");
    setTranslating(true);
    try {
      const j = await api<{ prompt_en: string }>("/api/photo/motion/translate", "POST", { prompt });
      setPromptEn(j.prompt_en);
    } catch (e) {
      setError(`번역하지 못했습니다: ${message(e)}`);
    } finally {
      setTranslating(false);
    }
  }

  /** 고른 사진·모델·움직임·길이로 영상을 만들고, 진행 상황을 받아 보인다. */
  async function run() {
    if (!file || running) return;
    const controller = new AbortController();
    aborter.current = controller;
    setError("");
    setStage("요청하는 중");
    setProgress(null);
    setPreview("");
    setElapsed(0);
    setRunning(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("model", model);
      form.append("move", move);
      form.append("seconds", String(seconds));
      if (free) {
        form.append("prompt", prompt);
        if (korean) form.append("prompt_en", promptEn);
        if (last) form.append("last", last);
      }
      const r = await fetch(`${API_BASE}/api/photo/motion`, {
        method: "POST",
        body: form,
        signal: controller.signal,
      });
      if (!r.ok) throw await failure(r);
      let ended = false; // 끝을 알리는 이벤트를 받았는지
      await readSse<MotionEvent>(r, (ev) => {
        if (ev.type === "stage") {
          setStage(ev.label);
          setProgress(null);
        } else if (ev.type === "progress") setProgress({ value: ev.value, max: ev.max });
        else if (ev.type === "preview") setPreview(ev.image);
        else if (ev.type === "error") {
          ended = true;
          setError(ev.message);
        } else if (ev.type === "done") {
          ended = true;
          setResults((list) => [ev, ...list.filter((x) => x.file !== ev.file)]);
          setShownFile(ev.file);
        }
      });
      if (!ended) throw new Error("응답이 중간에 끊겼습니다");
    } catch (e) {
      setError(controller.signal.aborted ? "중지했습니다" : message(e));
    } finally {
      setRunning(false);
      setPreview("");
    }
  }

  /**
   * 결과 영상을 내려받는다 — 다른 출처의 주소는 `download` 가 먹지 않아 받아서 넘긴다.
   * @param name 결과 파일 이름
   */
  async function save(name: string) {
    try {
      const r = await fetch(resultUrl(name));
      if (!r.ok) throw await failure(r);
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setError("");
    } catch (e) {
      setError(`저장하지 못했습니다: ${message(e)}`);
    }
  }

  /**
   * 확인을 받고 결과 파일을 지운다(되돌릴 수 없다). 이미 없는 파일(404)은 지운 것으로 본다.
   * @param name 결과 파일 이름
   */
  async function remove(name: string) {
    if (!window.confirm(`${name} 을(를) 지울까요? 되돌릴 수 없습니다.`)) return;
    try {
      const r = await fetch(resultUrl(name), { method: "DELETE" });
      if (!r.ok && r.status !== 404) throw await failure(r);
      const rest = results.filter((x) => x.file !== name);
      setResults((list) => list.filter((x) => x.file !== name));
      setShownFile((f) => (f === name ? (rest[0]?.file ?? "") : f));
      setError("");
    } catch (e) {
      setError(`지우지 못했습니다: ${message(e)}`);
    }
  }

  /**
   * 결과 하나를 설명하는 한 줄.
   * @param r 결과
   * @returns 움직임 · 모델 · 길이 · 크기 · 걸린 시간 가운데 있는 것
   */
  function describe(r: Item): string {
    return [
      r.label ?? options?.moves.find((m) => m.name === r.move)?.label ?? r.move,
      r.model,
      r.seconds && `${r.seconds}초`,
      r.width && r.height && `${r.width}×${r.height}px`,
      r.elapsed && `만든 시간 ${Math.round(r.elapsed)}초`,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  const shown = results.find((r) => r.file === shownFile);
  const lengths = options
    ? Array.from(
        { length: options.seconds.max - options.seconds.min + 1 },
        (_, i) => options.seconds.min + i
      )
    : [];

  return (
    <div className="relative flex-1 flex flex-col min-h-0" {...dropProps}>
      {dragOver && <DropOverlay reject={dragReject} />}
      <AppHeader active="motion" />

      <main className="flex-1 min-h-0 overflow-y-auto landscape:lg:overflow-hidden">
        <div className="mx-auto grid w-full max-w-[900px] gap-6 px-4 py-6 landscape:lg:h-full landscape:lg:max-w-none landscape:lg:grid-cols-[440px_minmax(0,1fr)_340px] landscape:lg:grid-rows-[minmax(0,1fr)] landscape:lg:gap-0 landscape:lg:p-0">
          {/* 좌: 사진과 설정 */}
          <section className="space-y-5 landscape:lg:min-h-0 landscape:lg:overflow-y-auto landscape:lg:border-r landscape:lg:border-border landscape:lg:p-4">
            <div className={free ? "grid grid-cols-2 gap-3" : ""}>
              <PhotoSlot
                label={free ? "첫 사진" : "사진"}
                file={file}
                empty="눌러서 고르거나, 끌어 놓거나, 붙여넣으세요"
                disabled={running}
                onPick={(f) => {
                  setError("");
                  setFile(f);
                }}
                onClear={() => setFile(null)}
              />
              {free && (
                <PhotoSlot
                  label="끝 사진 (선택)"
                  file={last}
                  empty="넣으면 이 모습으로 끝납니다"
                  disabled={running}
                  onPick={(f) => {
                    setError("");
                    setLast(f);
                  }}
                  onClear={() => setLast(null)}
                />
              )}
            </div>

            <div className="space-y-2">
              <h2 className="text-sm font-semibold tracking-tight">모델</h2>
              <div className="grid grid-cols-2 gap-2">
                {options?.models.map((m) => (
                  <button
                    key={m.name}
                    onClick={() => setModel(m.name)}
                    aria-pressed={m.name === model}
                    disabled={running}
                    className={choice(m.name === model)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <h2 className="text-sm font-semibold tracking-tight">움직임</h2>
              <div className="grid grid-cols-2 gap-2">
                {options?.moves.map((m) => (
                  <button
                    key={m.name}
                    onClick={() => setMove(m.name)}
                    aria-pressed={m.name === move}
                    disabled={running}
                    className={choice(m.name === move)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              {free && (
                <div className="space-y-2">
                  <textarea
                    value={prompt}
                    onChange={(e) => {
                      setPrompt(e.target.value);
                      setPromptEn(""); // 지시문이 바뀌면 앞서 옮긴 영문은 맞지 않는다
                    }}
                    disabled={running || translating}
                    maxLength={options?.max_prompt}
                    rows={5}
                    aria-label="지시문"
                    placeholder="예: 카메라가 천천히 앞으로 나아가고, 갈대가 바람에 흔들린다"
                    className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm disabled:opacity-60"
                  />
                  {korean && (
                    <>
                      <button
                        onClick={() => void translate()}
                        disabled={running || translating}
                        className={SMALL_BUTTON}
                      >
                        {translating ? "번역하는 중" : "영문으로 번역"}
                      </button>
                      <textarea
                        value={promptEn}
                        onChange={(e) => setPromptEn(e.target.value)}
                        disabled={running || translating}
                        maxLength={options?.max_prompt}
                        rows={5}
                        aria-label="영문 지시문"
                        placeholder="번역 결과가 여기에 나옵니다. 확인하고 고칠 수 있습니다"
                        className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm disabled:opacity-60"
                      />
                    </>
                  )}
                  <p className="text-xs text-muted-foreground">
                    <b>Natural, subtle movement. The camera stays still.</b>
                    <br />
                    <b>A smooth, continuous transition. No cuts.</b>
                  </p>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <h2 className="text-sm font-semibold tracking-tight">길이</h2>
              <div className="flex flex-wrap gap-2">
                {lengths.map((s) => (
                  <button
                    key={s}
                    onClick={() => setSeconds(s)}
                    aria-pressed={s === seconds}
                    disabled={running}
                    className={`${choice(s === seconds)} tabular-nums`}
                  >
                    {s}초
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  onClick={() => void run()}
                  disabled={
                    !file ||
                    !move ||
                    !chosenModel?.ready ||
                    (free && !promptReady) ||
                    running ||
                    translating
                  }
                  className="rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] text-sm cursor-pointer disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground active:scale-95 transition-transform"
                >
                  만들기
                </button>
                {running && (
                  <button onClick={() => aborter.current?.abort()} className={SMALL_BUTTON}>
                    중지
                  </button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">한 개를 만드는 데 약 1~2분 걸립니다.</p>
              {chosenModel && !chosenModel.ready && (
                <p className="text-xs text-destructive">
                  {chosenModel.label} 모델 파일이 서버에 없어 만들 수 없습니다.
                </p>
              )}
              {running && (
                <div role="status" className="space-y-1.5">
                  <p className="text-xs tabular-nums">
                    {stage}
                    {progress && ` ${progress.value}/${progress.max}`} · {elapsed}초
                  </p>
                  {progress && (
                    <progress
                      value={progress.value}
                      max={progress.max}
                      aria-label="진행"
                      className="h-1.5 w-full accent-primary"
                    />
                  )}
                </div>
              )}
              {error && <p className="break-all text-xs text-destructive">{error}</p>}
            </div>
          </section>

          {/* 중앙: 영상 — 가로 화면에서는 남는 자리를 모두 채운다 */}
          <section className="flex min-w-0 flex-col gap-2 landscape:lg:min-h-0 landscape:lg:p-4">
            <h2 className="text-sm font-semibold tracking-tight">영상</h2>
            <div className="flex min-h-64 items-center justify-center rounded-[18px] border border-border bg-muted p-3 landscape:lg:min-h-0 landscape:lg:flex-1">
              {running ? (
                preview ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={preview}
                    alt="만드는 중인 모습"
                    className="h-[60vh] w-full object-contain landscape:lg:h-full"
                  />
                ) : (
                  <span className="text-xs text-muted-foreground">만드는 중입니다</span>
                )
              ) : shown ? (
                <video
                  key={shown.file}
                  src={resultUrl(shown.file)}
                  controls
                  muted
                  autoPlay
                  playsInline
                  className="max-h-[60vh] max-w-full rounded-lg landscape:lg:h-full landscape:lg:max-h-none landscape:lg:w-full landscape:lg:object-contain"
                />
              ) : (
                <span className="text-xs text-muted-foreground">
                  만들면 여기에서 영상이 반복 재생됩니다
                </span>
              )}
            </div>
            {!running && shown && (
              <p className="break-all text-xs text-muted-foreground tabular-nums">
                {describe(shown)} · {shown.file}
              </p>
            )}
            {!running && shown?.prompt && (
              <p className="break-words text-xs text-muted-foreground">
                지시문: {shown.prompt}
                {shown.last_name && ` · 끝 사진: ${shown.last_name}`}
              </p>
            )}
          </section>

          {/* 우: 저장된 결과 */}
          <section className="space-y-2 landscape:lg:min-h-0 landscape:lg:overflow-y-auto landscape:lg:border-l landscape:lg:border-border landscape:lg:p-4">
            <h2 className="text-sm font-semibold tracking-tight">저장된 결과</h2>
            {options && (
              <p className="break-all text-xs text-muted-foreground">
                저장 폴더: {options.save_dir}
              </p>
            )}
            {results.length === 0 ? (
              <p className="text-xs text-muted-foreground">저장된 영상이 없습니다.</p>
            ) : (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-3">
                {results.map((r) => (
                  <li key={r.file} className="space-y-1.5">
                    <button
                      onClick={() => setShownFile(r.file)}
                      aria-pressed={r.file === shownFile}
                      disabled={running}
                      title={r.source_name ?? r.file}
                      className={`block w-full space-y-1 rounded-lg border p-1 text-left cursor-pointer active:scale-95 transition-transform disabled:cursor-not-allowed ${
                        r.file === shownFile ? "border-primary" : "border-border"
                      }`}
                    >
                      <video
                        src={resultUrl(r.file)}
                        preload="metadata"
                        muted
                        playsInline
                        className="pointer-events-none aspect-square w-full rounded-md bg-muted object-contain"
                      />
                      <span className="block text-xs text-muted-foreground tabular-nums">
                        {describe(r) || r.file}
                      </span>
                    </button>
                    <div className="flex gap-1.5">
                      <button onClick={() => void save(r.file)} className={SMALL_BUTTON}>
                        저장
                      </button>
                      <button onClick={() => void remove(r.file)} className={SMALL_BUTTON}>
                        지우기
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
