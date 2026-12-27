import { useEffect, useRef, useState } from "react";
import { SMALL_BUTTON } from "../ui";
import { API, call, query, stream, type Info, type Result, type Variant } from "./api";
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
export default function EnhanceLayer({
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
