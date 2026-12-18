"use client";

import { useEffect, useRef, useState } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";

const SMALL_BUTTON =
  "rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform disabled:cursor-not-allowed disabled:opacity-40";
export const WHEEL_GAP_MS = 200; // 휠로 그림을 넘긴 뒤 다음 넘김까지 기다리는 시간 — 한 번 굴림에 여러 장 넘어가지 않게

/**
 * 서버 저장 폴더의 결과 하나 — file·created·favorite(favorite 폴더에 있는지)는 늘 있고, 나머지(만든 정보)는 정보 파일이 있는 결과에만 있다.
 * options 는 만들 때 쓴 값(값 이름 -> 값), source 는 서버가 보관한 원본 사진의 이름, source_name 은 올린 파일 이름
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
 * 갤러리 — 서버 저장 폴더에 있는 편집 결과를 전부 최근 것부터 보여 준다(지시 편집 화면 위에 가득 덮는다).
 * 그림을 누르면 그 결과를 크게 놓고 만든 정보(모델·쓴 값·시드·LoRA·지시문)를 보여 주며(원본 사진은 보이지 않는다),
 * 그림 위에서 휠을 굴리거나 방향키를 누르면 이전(← ↑ · 휠 위 = 더 최근)·다음(→ ↓ · 휠 아래) 결과로 넘어간다.
 * "favorite 로 이동"은 파일을 서버의 favorite 폴더로 옮기고(목록에 ★ 로 보인다) 다시 누르면 모델 폴더로 되돌린다.
 * 위의 "favorite 만" 버튼을 켜면 favorite 폴더의 결과만 보이고, 이전·다음도 그 안에서 넘어간다.
 * "이 설정으로 다시 만들기"는 그 정보를 지시 편집 화면에 넘기고, "지우기"는 저장된 파일을 지운다.
 * 만든 정보가 없는 결과(정보를 적기 전에 만든 파일)는 그림만 보고 지울 수 있다.
 * Esc 는 자세히 보기에서 목록으로, 목록에서 갤러리 닫기.
 * @param saveDir 서버의 저장 폴더(안내용)
 * @param busy 편집이 도는 중인지 — 도는 동안은 다시 만들기를 막는다
 * @param paramLabel 값 이름(steps 등)을 화면 이름으로 바꾸는 함수
 * @param onRedo 고른 결과의 설정으로 다시 만들기를 눌렀을 때
 * @param onClose 갤러리를 닫을 때
 */
export default function Gallery({
  saveDir,
  busy,
  paramLabel,
  onRedo,
  onClose,
}: {
  saveDir: string;
  busy: boolean;
  paramLabel: (name: string) => string;
  onRedo: (item: StoredResult) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<StoredResult[] | null>(null);
  const [openFile, setOpenFile] = useState<string | null>(null); // 자세히 보는 결과의 파일 이름
  const [onlyFavorite, setOnlyFavorite] = useState(false); // favorite 폴더의 결과만 보는지
  const [error, setError] = useState("");

  const wheeledAt = useRef(0); // 휠로 마지막에 그림을 넘긴 때

  const shown = items && (onlyFavorite ? items.filter((r) => r.favorite) : items); // 필터를 거친 목록
  const open = items?.find((r) => r.file === openFile) ?? null;

  /**
   * 자세히 보는 결과를 보이는 목록에서 앞뒤로 옮긴다 — 끝에서는 그대로 둔다.
   * @param delta -1 = 이전(더 최근), 1 = 다음
   */
  function step(delta: number) {
    const next = shown?.[(shown?.findIndex((r) => r.file === openFile) ?? -1) + delta];
    if (open && next) setOpenFile(next.file);
  }

  useEffect(() => {
    fetch(`${API_BASE}/api/photo/edit/results`)
      .then((r) => r.json())
      .then((j: { results: StoredResult[] }) => setItems(j.results))
      .catch(() => setError("결과 목록을 가져오지 못했습니다(API 서버 확인)"));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (openFile) setOpenFile(null);
        else onClose();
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
   * 결과 하나를 지운다 — 저장 폴더의 파일도 함께 지운다(되돌릴 수 없다).
   * @param r 지울 결과
   */
  async function remove(r: StoredResult) {
    if (!window.confirm(`${r.file} 을(를) 지울까요? 저장된 파일도 지웁니다.`)) return;
    try {
      const res = await fetch(resultUrl(r.file), { method: "DELETE" });
      // 404 = 파일이 이미 없다 — 목록에서만 뺀다
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      setError(`지우지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    setItems((list) => list && list.filter((x) => x.file !== r.file));
    setOpenFile(null);
    setError("");
  }

  /**
   * 결과를 favorite 폴더로 옮기거나, 이미 거기 있으면 모델 폴더로 되돌린다.
   * @param r 옮길 결과
   */
  async function toggleFavorite(r: StoredResult) {
    const on = !r.favorite;
    try {
      const res = await fetch(`${resultUrl(r.file)}/favorite`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ on }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      setError(`옮기지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    setItems(
      (list) => list && list.map((x) => (x.file === r.file ? { ...x, favorite: on } : x))
    );
    setError("");
  }

  return (
    <div
      role="dialog"
      aria-label="갤러리"
      className="fixed inset-0 z-50 flex flex-col gap-4 bg-background p-5"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold tracking-tight">갤러리</h2>
        <p className="min-w-0 flex-1 break-all text-xs text-muted-foreground">
          {shown ? `${shown.length}장` : "불러오는 중"} · 저장 폴더: {saveDir}
        </p>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <button
          onClick={() => setOnlyFavorite(!onlyFavorite)}
          aria-pressed={onlyFavorite}
          title="favorite 폴더로 옮긴 결과만 봅니다"
          className={`${SMALL_BUTTON} ${onlyFavorite ? "border-primary text-primary" : ""}`}
        >
          ★ favorite 만
        </button>
        {open && (
          <button onClick={() => setOpenFile(null)} className={SMALL_BUTTON}>
            목록으로
          </button>
        )}
        <button onClick={onClose} className={SMALL_BUTTON}>
          닫기
        </button>
      </div>

      {/* 자세히 보기 — 결과를 남는 높이에 맞춰 크게, 그 아래에 만든 정보. 그림 위의 휠은 이전·다음으로 넘긴다 */}
      {open && (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <div
            onWheel={(e) => {
              if (e.timeStamp - wheeledAt.current < WHEEL_GAP_MS) return;
              wheeledAt.current = e.timeStamp;
              step(e.deltaY > 0 ? 1 : -1);
            }}
            className="flex min-h-0 flex-1 items-center justify-center rounded-[18px] border border-border bg-muted"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={resultUrl(open.file)}
              alt="편집 결과"
              className="max-h-full max-w-full rounded-[18px] object-contain"
            />
          </div>
          <div className="max-h-[30vh] shrink-0 space-y-1 overflow-y-auto text-xs text-muted-foreground">
            <p className="break-all tabular-nums">
              {/* 필터에서 빠진 결과(보는 중에 favorite 에서 뺀 것)는 순번 없이 보인다 */}
              {shown?.includes(open) && `${shown.indexOf(open) + 1}/${shown.length} · `}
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
                      ([name, value]) => `${paramLabel(name)} ${value}`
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
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => onRedo(open)}
              disabled={busy || !open.model || !open.source}
              title="원본 사진·모델·값·시드·LoRA·지시문을 지시 편집 화면에 채웁니다"
              className="rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] text-sm disabled:bg-muted disabled:text-muted-foreground active:scale-95 transition-transform"
            >
              이 설정으로 다시 만들기
            </button>
            <button
              onClick={() => void toggleFavorite(open)}
              title={
                open.favorite
                  ? "파일을 원래 모델 폴더로 되돌립니다"
                  : "파일을 저장 폴더 아래 favorite 폴더로 옮깁니다"
              }
              className={SMALL_BUTTON}
            >
              {open.favorite ? "★ favorite 에서 빼기" : "☆ favorite 로 이동"}
            </button>
            <button onClick={() => void remove(open)} className={SMALL_BUTTON}>
              지우기
            </button>
          </div>
        </div>
      )}

      {/* 목록 — 보이는 것만 그림을 불러온다 */}
      {!open && shown && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {shown.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {onlyFavorite ? "favorite 로 옮긴 결과가 없습니다." : "저장된 결과가 없습니다."}
            </p>
          )}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
            {shown.map((r) => (
              <button
                key={r.file}
                onClick={() => setOpenFile(r.file)}
                title={r.change ?? r.file}
                className="space-y-1 rounded-lg border border-border p-1 text-left cursor-pointer active:scale-95 transition-transform"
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
                  {r.favorite && "★ "}
                  {r.label ?? r.file}
                </span>
                <span className="block text-xs text-muted-foreground tabular-nums">
                  {r.created.replace("T", " ")}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
