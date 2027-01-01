"use client";

import { useEffect, useRef, useState } from "react";
import { api, API_BASE, failure, readSse } from "../../../_components/api";
import AppHeader from "../../../_components/AppHeader";
import { DropOverlay, useImageDropPaste } from "../../../_components/useImageDropPaste";
import { SMALL_BUTTON } from "../ui";

/** 고를 수 있는 움직임·길이와 서버의 준비 상태 — label 은 모델 이름, ready 는 모델 파일이 모두 있는지 */
type Options = {
  ready: boolean;
  label: string;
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
 * 사진 → 영상 화면. 사진 한 장으로 카메라만 조금 움직이는 짧은 영상을 만들고, 저장된 결과를 보고 내려받고 지운다.
 * @returns 화면
 */
export default function MotionPage() {
  const [options, setOptions] = useState<Options | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [photoUrl, setPhotoUrl] = useState("");
  const [move, setMove] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [results, setResults] = useState<Item[]>([]);
  const [shownFile, setShownFile] = useState("");
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState("");
  const [progress, setProgress] = useState<{ value: number; max: number } | null>(null);
  const [preview, setPreview] = useState(""); // 만드는 도중의 모습(data URL)
  const [elapsed, setElapsed] = useState(0); // 만들기를 시작한 뒤 지난 시간(초)
  const [error, setError] = useState("");

  const fileRef = useRef<HTMLInputElement | null>(null);
  const aborter = useRef<AbortController | null>(null);

  // 화면에 들어올 때 선택지와 저장된 결과를 받는다
  useEffect(() => {
    api<Options>("/api/photo/motion/options")
      .then((o) => {
        setOptions(o);
        setMove(o.moves[0]?.name ?? "");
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

  // 사진 미리 보기 주소는 바꾸거나 화면을 떠날 때 거둔다
  useEffect(() => {
    if (!photoUrl) return;
    return () => URL.revokeObjectURL(photoUrl);
  }, [photoUrl]);

  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(id);
  }, [running]);

  /**
   * 영상을 만들 사진을 바꾼다. 만드는 동안에는 바꾸지 않는다.
   * @param f 고른 사진
   */
  function onPick(f: File) {
    if (running) return;
    setError("");
    setFile(f);
    setPhotoUrl(URL.createObjectURL(f));
  }

  const { dragOver, dragReject, dropProps } = useImageDropPaste(onPick);

  /** 고른 사진·움직임·길이로 영상을 만들고, 진행 상황을 받아 보인다. */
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
      form.append("move", move);
      form.append("seconds", String(seconds));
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
   * @returns 움직임 · 길이 · 크기 · 걸린 시간 가운데 있는 것
   */
  function describe(r: Item): string {
    return [
      r.label ?? options?.moves.find((m) => m.name === r.move)?.label ?? r.move,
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
        <div className="mx-auto grid w-full max-w-[900px] gap-6 px-4 py-6 landscape:lg:h-full landscape:lg:max-w-none landscape:lg:grid-cols-[320px_minmax(0,1fr)_340px] landscape:lg:grid-rows-[minmax(0,1fr)] landscape:lg:gap-0 landscape:lg:p-0">
          {/* 좌: 사진과 설정 */}
          <section className="space-y-5 landscape:lg:min-h-0 landscape:lg:overflow-y-auto landscape:lg:border-r landscape:lg:border-border landscape:lg:p-4">
            <div className="space-y-2">
              <h2 className="text-sm font-semibold tracking-tight">사진</h2>
              <button
                onClick={() => fileRef.current?.click()}
                disabled={running}
                className="flex min-h-48 w-full items-center justify-center rounded-[18px] border border-border bg-muted p-3 cursor-pointer disabled:cursor-not-allowed"
              >
                {photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={photoUrl} alt="고른 사진" className="max-h-[50vh] max-w-full rounded-lg" />
                ) : (
                  <span className="text-xs text-muted-foreground">
                    눌러서 고르거나, 끌어 놓거나, 붙여넣으세요
                  </span>
                )}
              </button>
              <input
                ref={fileRef}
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

            <div className="space-y-2">
              <h2 className="text-sm font-semibold tracking-tight">카메라 움직임</h2>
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
                  disabled={!file || !move || !options?.ready || running}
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
              <p className="text-xs text-muted-foreground">
                {options?.label && `${options.label} · `}한 개를 만드는 데 약 1~2분 걸립니다.
              </p>
              {options && !options.ready && (
                <p className="text-xs text-destructive">
                  {options.label} 모델 파일이 서버에 없어 만들 수 없습니다.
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
                  loop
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
