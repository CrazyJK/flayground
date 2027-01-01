"use client";

import {
  memo,
  type MouseEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { API_BASE, failure } from "../../../_components/api";
import { SMALL_BUTTON } from "../ui";
import {
  deleteResult as deleteStored,
  fetchModels,
  type GalleryMessage,
  GALLERY_CHANNEL,
  isMerge,
  notifyGallery,
  PARAM_TEXT,
  REDO_MESSAGE,
  REDO_REPLY,
  type RedoMessage,
  type RedoReply,
  resultUrl,
  sourceUrl,
  type StoredResult,
  WHEEL_GAP_MS,
} from "./editApi";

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
// 도구 막대의 입력 칸·select — 동그란 버튼(ROUND_BUTTON)·보기 방식 칸과 높이(h-9)·모양을 맞춘다
const FIELD =
  "h-9 rounded-full border border-border bg-card px-3 text-sm outline-none focus:border-primary";
const STAR = "M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"; // 별 아이콘의 경로(24 viewBox)
const SOURCE_WAIT_MS = 250; // 자세히 보는 결과에 이만큼 머물러야 원본(그 결과와 앞뒤 결과의 것)을 받기 시작한다 — 빠르게 넘길 때는 받지 않는다
const RECENT = 20; // 새 결과 알림에 받는 최신 결과 수 — 연달아 만들어 알림이 겹쳐도 빠지지 않게 여유를 둔다
const REPLY_WAIT_MS = 500; // 다시 만들기를 보낸 뒤 연 화면의 답을 기다리는 시간 — 넘으면 연 화면이 없다고 본다
const VIEW_KEY = "flayai-gallery-view"; // 보기 설정(정렬·보기 방식·그림 크기·묶기)을 기억하는 localStorage 키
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
/**
 * 기억하는 보기 설정 — sort·desc 는 정렬 열과 방향(true = 내림), view 는 격자/목록, size 는 격자 칸의 최소 너비(px),
 * group 은 격자에서 묶는 방식(빈 값 = 묶지 않음, source = 같은 원본끼리, similar = 비슷한 그림끼리)
 */
type ViewPrefs = {
  sort: SortKey;
  desc: boolean;
  view: "grid" | "list";
  size: number;
  group: "" | "source" | "similar";
};

const DEFAULT_PREFS: ViewPrefs = { sort: "created", desc: true, view: "grid", size: 150, group: "" };

/**
 * 받고 있거나 받아 둔 원본(파일 이름 → 받기를 멈추는 손잡이와 받은 그림의 object URL). 원본은 20MB 안팎까지 있어 그림
 * 태그에 맡기지 않고 fetch 로 따로 받는다 — 다른 결과로 넘어가면 받기를 멈출 수 있고, 브라우저의 디스크 캐시에 쌓이지
 * 않으며, 들고 있는 것을 자세히 보는 결과와 그 앞뒤 결과의 것으로 묶어 둔다(keepSources).
 */
const heldSources = new Map<string, { ctrl: AbortController; url: Promise<string> }>();

/**
 * 원본을 받는다 — 이미 받고 있거나 받아 둔 것이면 그것을 준다.
 * @param name 서버가 보관한 원본의 파일 이름
 * @returns 받은 그림의 object URL(받지 못했거나 받기를 멈추면 거절된다)
 */
function holdSource(name: string): Promise<string> {
  let held = heldSources.get(name);
  if (!held) {
    const ctrl = new AbortController();
    const url = fetch(sourceUrl(name), { signal: ctrl.signal, cache: "no-store" }).then(
      async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return URL.createObjectURL(await res.blob());
      }
    );
    url.catch(() => {}); // 기다리는 곳이 없어도(미리 받기) 거절이 오류로 남지 않게
    held = { ctrl, url };
    heldSources.set(name, held);
  }
  return held.url;
}

/**
 * 남길 원본만 두고 나머지는 놓는다 — 받는 중이면 받기를 멈추고, 받아 둔 그림은 메모리에서 푼다.
 * @param names 남길 원본의 파일 이름
 */
function keepSources(names: Set<string>) {
  for (const [name, held] of heldSources)
    if (!names.has(name)) {
      heldSources.delete(name);
      held.ctrl.abort();
      void held.url.then(URL.revokeObjectURL, () => {});
    }
}

/**
 * 자세히 보기의 작은 원본 그림 — 원본을 결과 그림과 따로 받아(holdSource) 다 받으면 보인다. 이미 들고 있는 원본은
 * 바로 쓰고, 아니면 이 결과에 잠깐(SOURCE_WAIT_MS) 머문 뒤에 받기 시작한다. 받는 중이거나 받지 못한 원본(서버에 없다
 * 등)은 아무것도 그리지 않는다. 받기를 멈추는 것은 갤러리가 맡는다(다른 결과로 넘어갈 때).
 * 초점을 받을 수 있게 버튼으로 감싼다 — 초점이 있는 동안 Ctrl+C 는 data-source 의 원본을 복사한다(갤러리의 키 처리).
 * @param props name 은 서버가 보관한 원본의 파일 이름
 * @returns 받은 원본 그림(없으면 null)
 */
function SourceThumb({ name }: { name: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let alive = true;
    const start = () =>
      holdSource(name).then(
        (u) => alive && setUrl(u),
        () => {}
      );
    const timer = heldSources.has(name) ? void start() : window.setTimeout(start, SOURCE_WAIT_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [name]);
  if (!url) return null;
  return (
    <button
      type="button"
      data-source={name}
      title="누른 뒤 Ctrl+C 로 원본을 복사합니다"
      className="pointer-events-auto cursor-pointer rounded-lg outline-none focus:ring-2 focus:ring-primary"
    >
      {/* 휠·끌기가 결과 그림을 다루는 것으로 보이지 않게 그림은 포인터를 받지 않는다 */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt="원본"
        draggable={false}
        decoding="async"
        className="pointer-events-none max-h-[24vh] max-w-[16vw] rounded-lg border border-border bg-card object-contain"
      />
    </button>
  );
}

/**
 * 결과를 만든 화면.
 * @param r 결과
 * @returns 사진 합성(isMerge) · 지시 편집(그 밖에 만든 정보가 있다) · 정보가 없으면 null
 */
const originOf = (r: StoredResult): Origin | null =>
  isMerge(r) ? "merge" : r.model ? "edit" : null;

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

/** 자세히 보기가 받는 것 — order 는 보이는 목록에서의 순번("4/20", 필터에서 빠진 결과는 빈 값), notice 는 오류·진행 표시 */
type DetailProps = {
  item: StoredResult;
  order: string;
  notice: string;
  failed: boolean;
  infoOpen: boolean;
  onInfo: () => void;
  onRedo: () => void;
  onFavorite: () => void;
  onRemove: () => void;
  onClose: () => void;
  onStep: (delta: number) => void; // 이전(-1)·다음(1) 결과로
};

/**
 * 자세히 보기 — 목록 위를 덮는 층으로 결과 한 장이 창을 가득 쓴다. 그림 위의 휠은 포인터 자리를 기준으로 확대·축소하고
 * 확대한 뒤에는 끌어서 옮긴다. 그림 밖(칸의 빈 자리·버튼)의 휠은 이전(위)·다음(아래) 결과로 넘긴다. 만들 때 보낸 원본은 왼쪽 아래에 작게, 아이콘 버튼은 오른쪽 아래에 늘 떠 있고, 만든 정보는 그중 ! 를 누르면 그림 위에 겹쳐 보인다
 * (겹친 것들은 그림 위에서도 읽히게 bg-card). 확대 상태를 여기에 두어, 확대하거나 끄는 동안 밑의 목록은 다시 그리지 않는다.
 * @param props 보는 결과·순번·알림과 버튼이 부를 동작(DetailProps)
 * @returns 창을 덮는 바탕과 그림 칸
 */
function Detail({
  item,
  order,
  notice,
  failed,
  infoOpen,
  onInfo,
  onRedo,
  onFavorite,
  onRemove,
  onClose,
  onStep,
}: DetailProps) {
  // 확대 — z 는 배율, x·y 는 옮긴 거리(px). 다른 결과로 넘겨도 그대로 두어 같은 배율·같은 자리로 이어 본다
  const [zoom, setZoom] = useState({ z: 1, x: 0, y: 0 });
  const panFrom = useRef<{ px: number; py: number; x: number; y: number } | null>(null); // 확대한 그림을 끄는 중
  const wheeledAt = useRef(0); // 휠로 마지막으로 결과를 넘긴 때
  // 아이콘 버튼 이름 — 툴팁과 aria-label 이 함께 쓴다
  const redoText = isMerge(item) ? "사진 합성에서 다시 만들기" : "이 설정으로 다시 만들기";
  const favoriteText = item.favorite ? "favorite 에서 빼기" : "favorite 로 이동";

  return (
    <>
      <div className="absolute inset-0 z-20 bg-background" />
      <div
        onWheel={(e) => {
          // 그림 밖에서는 결과를 넘긴다(위 = 이전, 아래 = 다음) — 한 번 굴림에 여러 장 넘어가지 않게 사이를 둔다
          if (!(e.target instanceof HTMLImageElement)) {
            if (e.timeStamp - wheeledAt.current < WHEEL_GAP_MS) return;
            wheeledAt.current = e.timeStamp;
            onStep(e.deltaY > 0 ? 1 : -1);
            return;
          }
          // 포인터 아래의 그림 자리가 확대한 뒤에도 포인터 아래에 오게 옮긴 거리를 다시 잡는다(칸 가운데가 원점)
          const r = e.currentTarget.getBoundingClientRect();
          const [mx, my] = [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2];
          const z = Math.min(ZOOM_MAX, Math.max(1, zoom.z * (e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP)));
          const k = z / zoom.z;
          setZoom({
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
          setZoom({
            ...zoom,
            x: clampPan(from.x + e.clientX - from.px, zoom.z, r.width),
            y: clampPan(from.y + e.clientY - from.py, zoom.z, r.height),
          });
        }}
        onPointerUp={() => (panFrom.current = null)}
        onPointerCancel={() => (panFrom.current = null)}
        className="group absolute inset-2 z-20 flex touch-none select-none items-center justify-center overflow-hidden rounded-[18px] border border-border bg-muted"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={resultUrl(item.file)}
          alt="편집 결과"
          draggable={false}
          style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.z})` }}
          className={`max-h-full max-w-full rounded-[18px] object-contain ${zoom.z > 1 ? "cursor-grab" : ""}`}
        />
        {/* 만들 때 보낸 원본(사진 합성은 둘째 그림까지) — 왼쪽 아래에 작게 떠 있다. 누르면 초점을 받아 Ctrl+C 로 복사되고,
            서버에 원본이 없으면(만든 정보를 적기 전의 결과 등) 그 그림은 보이지 않는다. 확대한 동안에는 그림을 가리지 않게 숨긴다 */}
        <div
          className={`pointer-events-none absolute bottom-3 left-3 items-end gap-2 ${zoom.z > 1 ? "hidden" : "flex"}`}
        >
          {[item.source, item.source2].map(
            (name) => name && <SourceThumb key={name} name={name} />
          )}
        </div>
        {order && (
          <p className="absolute right-3 top-3 rounded-lg border border-border bg-card px-2 py-1 text-xs tabular-nums text-muted-foreground">
            {order}
          </p>
        )}
        {notice && (
          <p
            className={`absolute left-3 top-3 max-w-[60%] rounded-lg border border-border bg-card px-3 py-1.5 text-xs ${failed ? "text-destructive" : "text-muted-foreground"}`}
          >
            {notice}
          </p>
        )}
        {infoOpen && (
          // 그림 칸은 끌 때 글자가 긁히지 않게 select-none 이라, 지시문을 복사할 수 있게 이 칸만 선택을 되살린다
          <div
            onWheel={(e) => e.stopPropagation()}
            className="absolute bottom-14 right-3 max-h-[60%] w-[min(40rem,calc(100%-1.5rem))] select-text space-y-1 overflow-y-auto rounded-[18px] border border-border bg-card p-4 text-xs text-muted-foreground"
          >
            <p className="break-all tabular-nums">
              {/* 필터에서 빠진 결과(보는 중에 favorite 에서 뺀 것)는 순번 없이 보인다 */}
              {order && `${order} · `}
              {item.file} ·{" "}
              {item.created.replace("T", " ")}
              {item.model &&
                ` · ${item.label} · ${item.width}×${item.height}px · ${item.seconds}초`}
            </p>
            {item.model ? (
              <>
                <p className="break-all tabular-nums">
                  {[
                    ...Object.entries(item.options ?? {}).map(
                      ([name, value]) => `${PARAM_TEXT[name]?.label ?? name} ${value}`
                    ),
                    `시드 ${item.seed}`,
                    ...(item.lora ? [`기본 LoRA ${item.lora.replace(/\.safetensors$/, "")}`] : []),
                    ...(item.loras ?? []).map(
                      (l) => `LoRA ${l.name.replace(/\.safetensors$/, "")} ${l.strength}`
                    ),
                  ].join(" · ")}
                </p>
                {item.change && (
                  <p className="whitespace-pre-wrap break-words">
                    <span className="block text-foreground">바꿀 것</span>
                    {item.change}
                  </p>
                )}
                {item.keep && (
                  <p className="whitespace-pre-wrap break-words">
                    <span className="block text-foreground">지킬 것</span>
                    {item.keep}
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
            onClick={() => onRedo()}
            disabled={!item.model || !item.source}
            aria-label={redoText}
            title={`${redoText} — ${
              isMerge(item)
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
            onClick={() => onFavorite()}
            aria-label={favoriteText}
            title={`${favoriteText} — ${
              item.favorite
                ? "파일을 저장 폴더로 되돌립니다"
                : "파일을 저장 폴더 아래 favorite 폴더로 옮깁니다"
            }`}
            className={`${ROUND_BUTTON} border-border text-warning`}
          >
            <svg {...ICON} fill={item.favorite ? "currentColor" : "none"}>
              <path d={STAR} />
            </svg>
          </button>
          <button
            onClick={() => onRemove()}
            aria-label="지우기"
            title="지우기 (R) — 저장된 파일도 지웁니다"
            className={`${ROUND_BUTTON} border-border text-destructive`}
          >
            <svg {...ICON}>
              <path d="M3 6h18" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              <path d="M10 11v6M14 11v6" />
            </svg>
          </button>
          <button
            onClick={() => onClose()}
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
            onClick={() => onInfo()}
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
    </>
  );
}

/**
 * 목록의 칸들이 받는 것 — cells 는 보이는 순서의 칸(낱장이거나, 접힌 묶음 목록에서 두 장 이상인 묶음),
 * bySource 는 묶음 이름을 대표의 올린 파일 이름으로 적는지(같은 원본으로 묶었을 때)
 */
type CellsProps = {
  view: ViewPrefs["view"];
  cells: (StoredResult | StoredResult[])[];
  bySource: boolean;
  selected: Set<string>;
  onOpen: (file: string) => void; // 자세히 보기
  onSelect: (files: Set<string>) => void;
  onOpenGroup: (files: string[]) => void; // 묶음 펼치기
};

/**
 * 목록의 칸들 — 격자의 칸(낱장·묶음)이나 표의 행. 받는 것이 그대로면 다시 그리지 않아(memo), 자세히 보기에서 결과를
 * 넘기거나 알림이 바뀌는 동안 수백 칸을 다시 만들지 않는다 — 그래서 받는 것은 렌더마다 새로 만들지 않은 값이어야 한다.
 * 결과를 그냥 누르면 자세히 보기, Ctrl(⌘) 이면 선택 토글, Shift 면 범위 선택이다.
 * @param props 칸과 선택, 누를 때 부를 동작(CellsProps)
 * @returns 격자의 칸들이나 표의 행들
 */
const ResultCells = memo(function ResultCells({
  view,
  cells,
  bySource,
  selected,
  onOpen,
  onSelect,
  onOpenGroup,
}: CellsProps) {
  const anchor = useRef<string | null>(null); // Shift 범위 선택의 시작 — 마지막으로 토글한 결과의 파일 이름
  const shown = cells.filter((c): c is StoredResult => !Array.isArray(c)); // 낱장 칸 — 범위 선택의 기준
  const any = selected.size > 0; // 선택이 하나라도 있는지 — 있으면 체크박스를 늘 보인다

  /**
   * 선택을 바꾼다 — range 이고 범위의 시작이 보이면 시작부터 이 결과까지(보이는 순서) 선택에 더하고(시작은 그대로),
   * 아니면 이 결과를 토글하고 범위의 시작으로 삼는다.
   * @param r 대상 결과
   * @param range Shift 를 눌렀는지
   */
  function check(r: StoredResult, range: boolean) {
    const files = new Set(selected);
    const from = range ? shown.findIndex((x) => x.file === anchor.current) : -1;
    if (from >= 0) {
      const to = shown.indexOf(r);
      for (const x of shown.slice(Math.min(from, to), Math.max(from, to) + 1)) files.add(x.file);
    } else {
      if (files.has(r.file)) files.delete(r.file);
      else files.add(r.file);
      anchor.current = r.file;
    }
    onSelect(files);
  }

  /**
   * 결과(그림·행)를 누른 것을 처리한다 — 그냥 누르면 자세히 보기, Ctrl(⌘) 이면 선택 토글, Shift 면 범위 선택.
   * @param e 마우스 이벤트(보조 키를 읽는다)
   * @param r 누른 결과
   */
  function pick(e: MouseEvent, r: StoredResult) {
    if (e.shiftKey || e.ctrlKey || e.metaKey) check(r, e.shiftKey);
    else onOpen(r.file);
  }

  if (view === "list")
    return shown.map((r) => {
      const on = selected.has(r.file);
      const origin = originOf(r);
      return (
        <tr
          key={r.file}
          data-file={r.file}
          onClick={(e) => pick(e, r)}
          title={r.change ?? r.file}
          className={`scroll-mt-10 cursor-pointer border-b border-border hover:bg-muted ${on ? "bg-muted ring-2 ring-inset ring-primary" : ""}`}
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
          {/* 이름 열이 남는 너비를 다 쓴다(w-full) — 넘치는 이름만 줄인다 */}
          <td className="w-full max-w-0 truncate p-2">{r.file}</td>
          <td className="whitespace-nowrap p-2 text-muted-foreground">{r.model ?? "—"}</td>
          <td className="whitespace-nowrap p-2 text-muted-foreground">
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
    });

  return cells.map((r) => {
    if (Array.isArray(r)) {
      // 두 장 이상인 묶음 — 대표 그림 + 장수(그림 오른쪽 아래), 누르면 펼친다. 체크박스는 그 묶음의 그림
      // 전체를 고르거나 푼다(일부만 골라져 있으면 가운데 줄 표시)
      const n = r.filter((m) => selected.has(m.file)).length;
      return (
        <div
          key={`group:${r[0].file}`}
          className={`group relative rounded-lg border p-1 ${n > 0 ? "border-primary ring-2 ring-primary" : "border-border"}`}
        >
          <button
            onClick={() => onOpenGroup(r.map((m) => m.file))}
            className="block w-full cursor-pointer space-y-1 text-left active:scale-95 transition-transform"
          >
            <span className="relative block">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={resultUrl(r[0].file)}
                alt=""
                loading="lazy"
                decoding="async"
                className="aspect-[2/3] w-full rounded-md bg-muted object-cover object-top"
              />
              <span className="absolute bottom-1.5 right-1.5 rounded-lg border border-border bg-card px-1.5 text-xs tabular-nums">
                {r.length}
              </span>
            </span>
            <span className="block truncate text-xs">
              {bySource ? (r[0].source_name ?? r[0].file) : r[0].file}
            </span>
            <span className="block text-xs text-muted-foreground tabular-nums">{r.length}장</span>
          </button>
          <input
            type="checkbox"
            checked={n === r.length}
            ref={(el) => {
              if (el) el.indeterminate = n > 0 && n < r.length;
            }}
            readOnly
            onClick={() => {
              const next = new Set(selected);
              for (const m of r) {
                if (n === r.length) next.delete(m.file);
                else next.add(m.file);
              }
              onSelect(next);
            }}
            aria-label={`묶음 ${r.length}장 선택`}
            className={`absolute left-2.5 top-2.5 size-4 cursor-pointer accent-primary ${any ? "" : "opacity-0 group-hover:opacity-100 focus:opacity-100"}`}
          />
        </div>
      );
    }
    const on = selected.has(r.file);
    return (
      <div
        key={r.file}
        data-file={r.file}
        className={`group relative rounded-lg border p-1 ${on ? "border-primary ring-2 ring-primary" : "border-border"}`}
      >
        {/* 누르는 동안 줄어드는 것은 이 버튼만 — 칸 전체가 줄면 체크박스가 포인터 밑에서 벗어나 눌리지 않는다 */}
        <button
          onClick={(e) => pick(e, r)}
          className="block w-full space-y-1 text-left cursor-pointer active:scale-95 transition-transform"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={resultUrl(r.file)}
            alt=""
            loading="lazy"
            decoding="async"
            className="aspect-[2/3] w-full rounded-md bg-muted object-cover object-top"
          />
          <span className="block truncate text-xs">{r.file}</span>
          {/* 만든 때 · 가로×세로 · 파일 크기 — 칸이 좁으면 줄을 바꾼다 */}
          <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground tabular-nums">
            <span>{r.created.replace("T", " ")}</span>
            {r.width && r.height && (
              <span>
                {r.width}×{r.height}
              </span>
            )}
            <span>
              {r.bytes >= 1048576
                ? `${(r.bytes / 1048576).toFixed(1)}MB`
                : `${Math.max(1, Math.round(r.bytes / 1024))}KB`}
            </span>
          </span>
        </button>
        {/* favorite 표시 — 그림 오른쪽 위의 채운 별 */}
        {r.favorite && (
          <svg
            {...ICON}
            width={18}
            height={18}
            fill="currentColor"
            className="pointer-events-none absolute right-2.5 top-2.5 text-warning"
          >
            <path d={STAR} />
          </svg>
        )}
        {/* 선택 체크박스 — 마우스를 올렸거나 선택이 하나라도 있을 때 보인다 */}
        <input
          type="checkbox"
          checked={on}
          readOnly
          onClick={(e) => check(r, e.shiftKey)}
          aria-label={`${r.file} 선택`}
          className={`absolute left-2.5 top-2.5 size-4 cursor-pointer accent-primary ${on || any ? "" : "opacity-0 group-hover:opacity-100 focus:opacity-100"}`}
        />
      </div>
    );
  });
});

/**
 * 갤러리 — 서버 저장 폴더에 있는 편집 결과를 전부 보여 준다(팝업 창 /studio/gallery 를 가득 채운다).
 * 위의 도구 막대에서 이름 검색·모델·만든 화면·favorite 필터(모두 겹쳐 적용), 정렬(만든 때·이름·모델, 오름/내림),
 * 보기 방식(격자·목록 표), 격자 그림 크기, 격자의 묶기(같은 원본끼리 · 비슷한 그림끼리)를 고른다. 정렬·보기 방식·그림 크기·
 * 묶기는 브라우저가 기억한다.
 * 묶으면 격자에서 두 장 이상인 묶음은 대표 한 장 + 장수의 칸 하나로 보이고(선택 대상이 아니다), 누르면 그 묶음의 그림만
 * 펼쳐 보며 도구 막대 맨 앞의 ← 버튼(또는 Esc)으로 펼치기 전의 스크롤 자리로 돌아간다. 비슷한 그림 묶음은 서버(GET /similar)가 정한다.
 * 여러 건 선택 — Ctrl(⌘)+클릭 = 토글, Shift+클릭 = 마지막으로 토글한 건부터 범위, 체크박스, Ctrl(⌘)+A = 보이는 것 전체,
 * Delete = 선택한 것 지우기 — 하면 선택 막대에서 한꺼번에 지우거나 favorite 로 옮긴다(한 건씩 차례로 요청). 선택은 보이는
 * 목록 기준이라 필터로 가려지거나 지워진 건은 빠진다.
 * 다른 창(지시 편집·사진 합성·다른 갤러리)이 GALLERY_CHANNEL 로 알린 결과의 생성·지우기·favorite 이동을 바로 반영한다.
 * 그림을 누르면 그 결과만 목록 위를 덮어 창 가득 크게 보이고(Detail), 오른쪽 아래에 동그란 SVG 아이콘 버튼(다시 만들기(강조색
 * 화살표) · favorite 로 이동(주황색 별 — 옮긴 것은 채운 별) · 지우기(붉은색 휴지통) · 목록으로 · 만든 정보(!) — 이름은
 * 툴팁, 원 테두리는 모두 같은 색)이 늘 떠 있으며, ! 를 누르면 만든 정보(모델·쓴
 * 값·시드·LoRA·지시문)가 그림 위에 겹쳐 보이며, 만들 때 보낸 원본 사진(사진 합성은 둘째 그림까지)은 왼쪽 아래에 작게 떠 있다.
 * 방향키나 A · D 를 누르면 이전(← ↑ A)·다음(→ ↓ D) 결과로 넘어가고, 오른쪽 위에 보이는 목록에서 몇 번째인지(4/20) 나온다. 그림 위의
 * 그림 위의 휠은 포인터 자리를 기준으로 확대·축소(1~8배)하고(그림 밖의 휠은 이전·다음 결과로 넘긴다), 확대한 뒤에는 끌어서 옮긴다 — 다른 결과로 넘겨도 배율과 자리는 그대로이고, 목록으로 돌아가면 풀린다.
 * "favorite 로 이동"은 파일을 서버의 favorite 폴더로 옮기고(목록과 자세히 보기의 별이 주황색 — warning 토큰 — 으로 채워져 보인다) 다시 누르면 저장 폴더로 되돌린다.
 * 이전·다음과 지운 뒤 넘어가는 결과는 정렬·필터를 거친 보이는 순서를 따른다.
 * "이 설정으로 다시 만들기"는 그 결과를 갤러리를 (마지막으로) 연 화면에 보내고(window.opener), 그 화면이 지시 편집
 * 화면에(사진 합성으로 만든 결과는 사진 합성 화면에) 채운다. 답이 없으면 연 화면이 없다고 알린다.
 * "지우기"(버튼이나 R)는 지울지 묻는 창을 띄우고, 그 창의 지우기 버튼이나 R 을 한 번 더 누르면 저장된 파일을 지운다
 * (Esc · 취소 · 창 바깥을 누르면 그만둔다).
 * 만든 정보가 없는 결과(정보를 적기 전에 만든 파일)는 그림만 보고 지울 수 있다.
 * Esc 는 자세히 보기에서 목록으로, 목록에서는 선택 해제, 선택이 없으면 펼친 묶음 닫기(창은 닫지 않는다).
 */
export default function Gallery() {
  const [items, setItems] = useState<StoredResult[] | null>(null);
  const [saveDir, setSaveDir] = useState(""); // 서버의 저장 폴더(안내용)
  const [openFile, setOpenFile] = useState<string | null>(null); // 자세히 보는 결과의 파일 이름
  const [removing, setRemoving] = useState<string | null>(null); // 지울지 묻는 중인 결과의 파일 이름
  const [onlyFavorite, setOnlyFavorite] = useState(false); // favorite 폴더의 결과만 보는지
  const [query, setQuery] = useState(""); // 파일 이름 검색어
  const [modelFilter, setModelFilter] = useState(""); // 빈 값 = 전체, NO_MODEL = 정보 없음, 그 밖 = 모델 이름
  const [originFilter, setOriginFilter] = useState<Origin | "">(""); // 빈 값 = 전체
  const [prefs, setPrefs] = useState<ViewPrefs>(DEFAULT_PREFS);
  const [selected, setSelected] = useState<Set<string>>(new Set()); // 선택한 결과의 파일 이름
  const [busy, setBusy] = useState(""); // 한꺼번에 처리하는 중의 진행 표시(빈 값 = 쉬는 중)
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(""); // 자세히 보던 그림이나 원본을 방금 복사했다는 알림(잠깐 보인다)
  const [infoOpen, setInfoOpen] = useState(false); // 자세히 보기에서 만든 정보를 펴 두었는지
  // 펼쳐 보는 묶음 — 펼칠 때 든 그림들의 파일 이름. 비슷한 그림 묶음의 키(순번)는 다시 받으면 바뀌므로 그림으로 기억한다
  const [openGroup, setOpenGroup] = useState<string[] | null>(null);
  const [similar, setSimilar] = useState<string[][] | null>(null); // 서버가 준 비슷한 그림 묶음(파일 이름)

  const replied = useRef(false); // 마지막으로 보낸 다시 만들기에 연 화면이 답했는지
  const listRef = useRef<HTMLDivElement>(null); // 목록 스크롤 칸
  const savedTop = useRef(0); // 묶음을 펼칠 때의 목록 스크롤 자리 — 닫으면 되돌린다

  // 조건에 맞는 목록 — 필터(favorite·이름·모델·만든 화면)를 모두 거친 뒤 정렬한다. 같은 값끼리는 만든 때 순서.
  // 여기서 cells 까지는 재료가 바뀔 때만 다시 만든다(useMemo) — 자세히 보기에서 결과를 넘기는 동안 같은 배열이어야
  // 목록의 칸들(ResultCells)이 다시 그려지지 않는다
  const needle = query.trim().toLowerCase();
  const { sort, desc } = prefs;
  const matched = useMemo(() => {
    const dir = desc ? -1 : 1;
    const sortValue = (r: StoredResult) =>
      sort === "name" ? r.file : sort === "model" ? (r.model ?? "") : r.created;
    return (items ?? [])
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
  }, [items, onlyFavorite, needle, modelFilter, originFilter, sort, desc]);

  // 묶음 — 격자에서 묶는 방식을 골랐을 때만. 묶음 키별로 matched 순서를 지켜 모은다(Map 순서 = 첫 결과가 나온 순서)
  const grouping = prefs.view === "grid" && prefs.group !== "";
  const groupBy = prefs.group;
  const { groups, keyOf } = useMemo(() => {
    const simKey = new Map(
      (similar ?? []).flatMap((g, i) => g.map((f) => [f, `sim:${i}`] as const))
    );
    /**
     * 결과가 속한 묶음의 키 — 어느 묶음에도 없으면 자기 파일 이름(한 장짜리).
     * @param r 결과
     * @returns 원본 방식은 사진 합성의 배경 원본 · 원본 사진 이름, 비슷한 그림 방식은 서버 묶음의 순번(sim:i)
     */
    const keyOf = (r: StoredResult) => {
      if (groupBy === "similar") return simKey.get(r.file) ?? r.file;
      const bg = r.merge?.bg;
      return typeof bg === "string" ? bg : (r.source ?? r.file);
    };
    const groups = new Map<string, StoredResult[]>();
    if (grouping)
      for (const r of matched) {
        const g = groups.get(keyOf(r));
        if (g) g.push(r);
        else groups.set(keyOf(r), [r]);
      }
    return { groups, keyOf };
  }, [matched, grouping, groupBy, similar]);
  const collapsed = grouping && openGroup === null; // 묶음 목록(접힌 상태)을 보는 중
  // 보이는 목록 — 낱장으로 보이는 칸(선택·자세히 보기·순번의 기준). 접힌 묶음 목록에서는 한 장짜리 묶음만,
  // 펼친 묶음에서는 펼칠 때 든 그림 중 아직 조건에 맞는 첫 그림이 속한 묶음의 지금 그림들(없으면 빈 목록)
  const shown = useMemo(() => {
    if (!grouping) return matched;
    if (openGroup === null) return matched.filter((r) => groups.get(keyOf(r))?.length === 1);
    const openAt = matched.find((r) => openGroup.includes(r.file));
    return (openAt && groups.get(keyOf(openAt))) ?? [];
  }, [grouping, openGroup, matched, groups, keyOf]);
  // 펼친 묶음의 대표
  const openFirst = grouping && openGroup !== null ? (shown[0] as StoredResult | undefined) : undefined;
  // 목록의 칸 — 접힌 묶음 목록은 묶음마다 한 칸(한 장짜리는 낱장 칸), 그 밖에는 보이는 목록 그대로
  const cells = useMemo(
    () => (collapsed ? [...groups.values()].map((g) => (g.length === 1 ? g[0] : g)) : shown),
    [collapsed, groups, shown]
  );
  const models = [...new Set((items ?? []).map((r) => r.model ?? NO_MODEL))].sort(); // 모델 필터의 항목
  const open = items?.find((r) => r.file === openFile) ?? null;
  const asked = items?.find((r) => r.file === removing) ?? null; // 지울지 묻는 결과(다른 창이 먼저 지웠으면 없다)
  // 고를 수 있는 결과 — 접힌 묶음 목록에서는 묶음 칸의 체크박스가 그 묶음의 그림 전체를 고르므로 조건에 맞는 것 전부
  const selectable = collapsed ? matched : shown;
  const picked = selectable.filter((r) => selected.has(r.file)); // 선택한 결과(보이는 순서)

  // 선택은 보이는 목록 기준 — 필터로 가려지거나 지워진 건은 선택에서 뺀다(렌더 중 조정, 맞춰지면 멈춘다)
  if (items && picked.length !== selected.size) setSelected(new Set(picked.map((r) => r.file)));

  /**
   * 자세히 보는 결과를 보이는 목록에서 앞뒤로 옮긴다 — 끝에서는 그대로 둔다.
   * @param delta -1 = 이전(보이는 순서의 앞), 1 = 다음
   */
  function step(delta: number) {
    const next = shown[shown.findIndex((r) => r.file === openFile) + delta];
    if (open && next) setOpenFile(next.file);
  }

  /**
   * 자세히 보기를 닫고 목록으로 돌아간다 — 마지막으로 본 결과가 목록에서 보이게 스크롤한다(이미 보이면 그대로 둔다).
   */
  function closeDetail() {
    if (!openFile) return;
    document
      .querySelector(`[data-file="${CSS.escape(openFile)}"]`)
      ?.scrollIntoView({ block: "nearest" });
    setOpenFile(null);
  }

  /**
   * 보기 설정을 바꾸고 브라우저에 기억한다 — 보기 방식이나 묶는 방식을 바꾸면 펼친 묶음을 닫는다.
   * @param patch 바꿀 설정
   */
  function changePrefs(patch: Partial<ViewPrefs>) {
    const next = { ...prefs, ...patch };
    if ("view" in patch || "group" in patch) setOpenGroup(null);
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
   * 묶음을 펼친다 — 닫을 때 돌아올 목록의 스크롤 자리를 기억해 둔다. 목록의 칸들에 넘기므로 늘 같은 함수다.
   * @param files 묶음에 든 그림들의 파일 이름
   */
  const openGroupAt = useCallback((files: string[]) => {
    savedTop.current = listRef.current?.scrollTop ?? 0;
    setOpenGroup(files);
  }, []);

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

  /**
   * 새로 받은 최신 결과들을 목록에 합친다 — 목록에 없는 것은 앞에 더하고, 있는 것은 새 내용으로 바꾼다.
   * @param recent 서버가 준 최신 결과(최근 것부터)
   * @returns 합쳤으면 true. 아직 목록이 없거나 모두 새것이라 그 사이의 결과가 더 빠졌을 수 있으면 false
   */
  const mergeRecent = useEffectEvent((recent: StoredResult[]) => {
    if (!items || !recent.some((r) => items.some((x) => x.file === r.file))) return false;
    setItems((list) => {
      if (!list) return list;
      const known = new Set(list.map((x) => x.file));
      const fresh = new Map(recent.map((r) => [r.file, r]));
      return [
        ...recent.filter((r) => !known.has(r.file)),
        ...list.map((x) => fresh.get(x.file) ?? x),
      ];
    });
    return true;
  });

  // 결과 목록과 저장 폴더를 받고, 다른 창의 알림과 연 화면의 다시 만들기 답을 받는다
  useEffect(() => {
    const fetchResults = async (query = "") => {
      const r = await fetch(`${API_BASE}/api/photo/edit/results${query}`);
      if (!r.ok) throw await failure(r);
      return ((await r.json()) as { results: StoredResult[] }).results;
    };
    const onFail = () => setError("결과 목록을 가져오지 못했습니다(API 서버 확인)");
    const load = () => fetchResults().then(setItems).catch(onFail);
    const loadRecent = () =>
      fetchResults(`?limit=${RECENT}`)
        .then((recent) => (mergeRecent(recent) ? undefined : load()))
        .catch(onFail);
    void load();
    fetchModels()
      .then((j) => setSaveDir(j.save_dir))
      .catch(() => {});
    // 새 결과는 최신 몇 건만 받아 합치고(보던 자세히 보기·필터는 그대로), 지운 결과·favorite 이동은 서버에 묻지 않고 반영한다
    const channel = new BroadcastChannel(GALLERY_CHANNEL);
    channel.onmessage = (e: MessageEvent<GalleryMessage>) => {
      const msg = e.data;
      if (msg.type === "added") void loadRecent();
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

  // 비슷한 그림 묶음 — 그 방식을 골랐을 때 받고, 결과 장수가 바뀌면(새 결과·지우기) 다시 받는다. 받기 전·실패는 모두 한 장짜리
  const similarOn = prefs.group === "similar";
  const count = items?.length ?? 0;
  useEffect(() => {
    if (!similarOn) return;
    let alive = true;
    fetch(`${API_BASE}/api/photo/edit/similar`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((j: { groups: string[][] }) => alive && setSimilar(j.groups))
      .catch(() => {
        if (!alive) return;
        setSimilar(null);
        setError("비슷한 그림 묶음을 가져오지 못했습니다(API 서버 확인)");
      });
    return () => {
      alive = false;
    };
  }, [similarOn, count]);

  // 묶음을 펼치면 맨 위에서 시작하고, 닫으면 펼칠 때의 스크롤 자리로 되돌린다(그리기 전에 — 맨 위로 튀지 않게)
  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = openGroup === null ? savedTop.current : 0;
  }, [openGroup]);

  // 자세히 보는 결과의 앞뒤 결과는 그림을 미리 받아 둔다 — 넘길 때 받기를 기다리지 않고 바로 보인다(이미 받은 그림은
  // 브라우저가 다시 받지 않는다). 더는 앞뒤가 아닌 것은 놓아 주고, 받는 중이었으면 그만 받게 주소를 비운다.
  // 원본은 크므로 따로 다룬다(holdSource) — 보는 결과의 것과 이미 들고 있는 앞뒤 것만 남겨 나머지는 받기를 멈추고,
  // 잠깐 머물렀을 때만 앞뒤 결과의 원본을 미리 받는다(보는 결과의 원본은 SourceThumb 가 같은 시간을 기다려 받는다 —
  // 빠르게 넘기는 동안에는 아무 원본도 받지 않는다)
  const preloads = useRef(new Map<string, HTMLImageElement>());
  const openSource = open?.source;
  const openSource2 = open?.source2;
  useEffect(() => {
    const at = openFile ? shown.findIndex((r) => r.file === openFile) : -1;
    const near = (at < 0 ? [] : [shown[at - 1], shown[at + 1]]).filter((r) => !!r);
    const urls = new Set(near.map((r) => resultUrl(r.file)));
    const held = preloads.current;
    for (const [url, img] of held)
      if (!urls.has(url)) {
        img.src = "";
        held.delete(url);
      }
    for (const url of urls)
      if (!held.has(url)) {
        const img = new Image();
        img.src = url;
        held.set(url, img);
      }
    const named = (names: (string | undefined)[]) => names.filter((n): n is string => !!n);
    const ahead = named(near.flatMap((r) => [r.source, r.source2]));
    keepSources(new Set([...named([openSource, openSource2]), ...ahead]));
    const timer = window.setTimeout(() => ahead.forEach(holdSource), SOURCE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [openFile, shown, openSource, openSource2]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 글을 적는 칸(검색 칸·select)에서는 Ctrl+A·Delete 를 브라우저에 맡긴다
      const t = e.target;
      const typing =
        t instanceof HTMLTextAreaElement ||
        t instanceof HTMLSelectElement ||
        (t instanceof HTMLInputElement && t.type !== "checkbox" && t.type !== "range");
      // 글자 키는 한글 입력 상태와 상관없이 자리(code)로 알아보고, Ctrl+R 같은 조합은 브라우저에 맡긴다
      const letter =
        typing || e.ctrlKey || e.metaKey || e.altKey
          ? ""
          : e.code.replace(/^Key/, "").toLowerCase();
      if (asked) {
        // 지울지 묻는 창 — R 을 한 번 더 누르면 지우고 Esc 는 그만둔다(Enter 는 초점이 있는 지우기 버튼이 받는다).
        // 그 밖의 키는 밑의 자세히 보기에 닿지 않는다. 누르고 있어 반복되는 R 은 세지 않는다
        if (e.key === "Escape") setRemoving(null);
        else if (letter === "r" && !e.repeat) void remove(asked);
        return;
      }
      if (open && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === "KeyC") {
        // 작은 원본에 초점이 있으면 그 원본을, 아니면 자세히 보는 그림을 복사한다 — 만든 정보에서 끌어 고른 글이 있으면
        // 그 글을 브라우저가 복사하게 둔다
        const source = t instanceof HTMLElement ? t.dataset.source : undefined;
        if (!source && window.getSelection()?.toString()) return;
        e.preventDefault();
        if (e.repeat) return;
        if (source) void copyImage(holdSource(source), "원본을 복사했습니다");
        else void copyImage(resultUrl(open.file), "그림을 복사했습니다");
      } else if (e.key === "Escape") {
        if (typing && t instanceof HTMLInputElement && t.value) return; // 검색 칸의 글은 브라우저가 지운다
        if (openFile) closeDetail();
        else if (picked.length > 0) setSelected(new Set());
        else if (openGroup !== null) setOpenGroup(null);
      } else if (!openFile && !typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelected(new Set(selectable.map((r) => r.file)));
      } else if (!openFile && !typing && e.key === "Delete" && picked.length > 0) {
        e.preventDefault();
        void removeMany();
      } else if (openFile && (e.key === "ArrowLeft" || e.key === "ArrowUp" || letter === "a")) {
        e.preventDefault();
        step(-1);
      } else if (openFile && (e.key === "ArrowRight" || e.key === "ArrowDown" || letter === "d")) {
        e.preventDefault();
        step(1);
      } else if (open && letter === "r" && !e.repeat) {
        setRemoving(open.file);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /**
   * 그림을 클립보드에 PNG 로 복사한다 — 지시 편집 같은 화면에 붙여 넣어 원본으로 쓴다. 클립보드는 PNG 만 받으므로
   * 다른 형식(원본은 JPEG 등일 수 있다)은 PNG 로 바꾼다.
   * 그림은 받는 대로 넘기게 약속(Promise)째로 건넨다(받기를 기다렸다가 쓰면 브라우저가 키를 누른 동작으로 보지 않는다).
   * @param url 복사할 그림의 주소(원본은 받는 중일 수 있어 약속으로도 받는다)
   * @param done 복사한 뒤 잠깐 보일 알림
   */
  async function copyImage(url: string | Promise<string>, done: string) {
    try {
      const png = Promise.resolve(url).then(async (u) => {
        const res = await fetch(u);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        if (blob.type === "image/png") return blob;
        const bitmap = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
        bitmap.close();
        return canvas.convertToBlob({ type: "image/png" });
      });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    } catch (e) {
      setError(`복사하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    setError("");
    setCopied(done);
    window.setTimeout(() => setCopied(""), 1500);
  }

  /**
   * 결과 하나를 지운다(지울지 묻는 창에서 지우기로 답했을 때) — 저장 폴더의 파일도 함께 지운다(되돌릴 수 없다).
   * 자세히 보던 결과면 목록으로 돌아가지 않고 보이는 목록의 이전 결과(처음이었으면 다음 결과, 남은 것이 없으면 목록)를
   * 보여 준다.
   * @param r 지울 결과
   */
  async function remove(r: StoredResult) {
    setRemoving(null);
    const at = shown.findIndex((x) => x.file === r.file);
    const next = shown[at - 1] ?? shown[at + 1];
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
   * 결과 파일 하나를 서버에서 지우고(다른 창에도 알린다) 목록·선택에서 뺀다.
   * @param file 지울 결과의 파일 이름
   * @throws 서버가 지우지 못했을 때
   */
  async function deleteResult(file: string) {
    await deleteStored(file);
    setItems((list) => list && list.filter((x) => x.file !== file));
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

  // 목록의 칸들 — 받는 것이 그대로면 다시 그리지 않는다(자세히 보기에서 넘기는 동안 그대로다)
  const list = (
    <ResultCells
      view={prefs.view}
      cells={cells}
      bySource={prefs.group === "source"}
      selected={selected}
      onOpen={setOpenFile}
      onSelect={setSelected}
      onOpenGroup={openGroupAt}
    />
  );

  return (
    <main
      aria-label="갤러리"
      className="relative flex min-h-0 flex-1 flex-col gap-4 p-5"
    >
      {/* 도구 막대 — 목록만 스크롤되므로 늘 위에 붙어 있다 */}
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-semibold tracking-tight">갤러리</h1>
        <p className="min-w-0 flex-1 break-all text-xs text-muted-foreground tabular-nums">
          {items
            ? `${matched.length}/${items.length}장${collapsed ? ` · ${groups.size}묶음` : ""}`
            : "불러오는 중"}
          {/* 펼친 묶음 — 그 묶음의 장수는 전체 장수 옆에, 이름은 저장 폴더 옆에 */}
          {openGroup !== null && ` · 묶음 ${shown.length}장`} · 저장 폴더: {saveDir}
          {openFirst && (
            <span className="text-foreground">
              {" › "}
              {prefs.group === "source" ? (openFirst.source_name ?? openFirst.file) : openFirst.file}
            </span>
          )}
        </p>
        {busy && <p className="text-xs text-muted-foreground tabular-nums">{busy}</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
      </div>
      <div inert={!!open} className="-mt-1 flex flex-wrap items-center gap-2">
        {/* 펼친 묶음에서 묶음 목록으로 돌아가기 — 스크롤 칸 밖이라 늘 보인다 */}
        {openGroup !== null && (
          <button
            onClick={() => setOpenGroup(null)}
            aria-label="묶음 목록으로"
            title="묶음 목록으로 (Esc)"
            className={`${ROUND_BUTTON} border-primary text-primary`}
          >
            <svg {...ICON}>
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
          </button>
        )}
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="이름 검색"
          aria-label="파일 이름 검색"
          spellCheck={false}
          className={`${FIELD} w-44`}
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
        {/* 정렬 — 열과 방향을 한 목록에서 고른다. 열마다 처음 방향(만든 때는 내림, 그 밖은 오름)을 먼저 둔다 */}
        <select
          value={`${prefs.sort}:${prefs.desc}`}
          onChange={(e) => {
            const [sort, desc] = e.target.value.split(":");
            changePrefs({ sort: sort as SortKey, desc: desc === "true" });
          }}
          aria-label="정렬"
          className={FIELD}
        >
          {(Object.keys(SORT_TEXT) as SortKey[]).flatMap((k) =>
            [k === "created", k !== "created"].map((desc) => (
              <option key={`${k}:${desc}`} value={`${k}:${desc}`}>
                {SORT_TEXT[k]} {desc ? "↓ 내림" : "↑ 오름"}
              </option>
            ))
          )}
        </select>
        {prefs.view === "grid" && (
          <select
            value={prefs.group}
            onChange={(e) => changePrefs({ group: e.target.value as ViewPrefs["group"] })}
            aria-label="묶기"
            className={`${FIELD} ${prefs.group ? "border-primary text-primary" : ""}`}
          >
            <option value="">묶지 않음</option>
            <option value="source">같은 원본</option>
            <option value="similar">비슷한 그림</option>
          </select>
        )}
        {/* favorite 만 보기 — 켜면 채운 별 */}
        <button
          onClick={() => setOnlyFavorite(!onlyFavorite)}
          aria-pressed={onlyFavorite}
          aria-label="favorite 만 보기"
          title="favorite 폴더로 옮긴 결과만 봅니다"
          className={`${ROUND_BUTTON} text-warning ${onlyFavorite ? "border-primary" : "border-border"}`}
        >
          <svg {...ICON} fill={onlyFavorite ? "currentColor" : "none"}>
            <path d={STAR} />
          </svg>
        </button>
        {/* 보기 방식 — 한 알약 안의 두 칸(격자 · 목록), 고른 쪽만 바탕이 깔린다 */}
        <div
          role="group"
          aria-label="보기 방식"
          className="flex h-9 items-center rounded-full border border-border bg-card p-0.5"
        >
          {(["grid", "list"] as const).map((v) => (
            <button
              key={v}
              onClick={() => changePrefs({ view: v })}
              aria-pressed={prefs.view === v}
              aria-label={v === "grid" ? "격자 보기" : "목록 보기"}
              title={v === "grid" ? "격자 보기" : "목록 보기"}
              className={`flex h-full cursor-pointer items-center rounded-full px-2.5 ${prefs.view === v ? "bg-muted text-primary" : "text-muted-foreground"}`}
            >
              <svg {...ICON}>
                {v === "grid" ? (
                  <>
                    <rect x="3" y="3" width="7" height="7" />
                    <rect x="14" y="3" width="7" height="7" />
                    <rect x="3" y="14" width="7" height="7" />
                    <rect x="14" y="14" width="7" height="7" />
                  </>
                ) : (
                  <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
                )}
              </svg>
            </button>
          ))}
        </div>
        {prefs.view === "grid" && (
          <input
            type="range"
            min={SIZE_MIN}
            max={SIZE_MAX}
            step={10}
            value={prefs.size}
            onChange={(e) => changePrefs({ size: Number(e.target.value) })}
            aria-label="격자 그림 크기"
            title="격자 그림 크기"
            className="w-24 accent-primary"
          />
        )}
      </div>

      {/* 선택 막대 — 하나 이상 선택했을 때. 창 아래쪽에 떠 있어 목록을 밀지 않는다(체크박스를 누른 자리가 그대로 남는다).
          그림 위에서도 읽히게 bg-card */}
      {picked.length > 0 && (
        <div
          inert={!!open}
          className="absolute bottom-5 left-1/2 z-10 flex w-max max-w-[calc(100%-2.5rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-[18px] border border-border bg-card px-4 py-2 text-sm"
        >
          <span className="tabular-nums">{picked.length}개 선택</span>
          <button
            onClick={() => setSelected(new Set(selectable.map((r) => r.file)))}
            disabled={!!busy || picked.length === selectable.length}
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

      {/* 자세히 보기 — 목록은 그대로 두고(스크롤 자리가 남는다) 그 위를 덮는다. 덮인 도구 막대·목록은 inert 로
          초점과 키가 가지 않는다 */}
      {open && (
        <Detail
          item={open}
          order={shown.includes(open) ? `${shown.indexOf(open) + 1}/${shown.length}` : ""}
          notice={error || busy || copied}
          failed={!!error}
          infoOpen={infoOpen}
          onInfo={() => setInfoOpen(!infoOpen)}
          onRedo={() => redo(open)}
          onFavorite={() => void toggleFavorite(open)}
          onRemove={() => setRemoving(open.file)}
          onClose={closeDetail}
          onStep={step}
        />
      )}

      {/* 지울지 묻는 창 — 자세히 보기 위에 뜬다. 지우기 버튼에 초점을 두어 Enter 로도 지우고, 바깥을 누르면 그만둔다 */}
      {asked && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="지우기 확인"
          onClick={() => setRemoving(null)}
          className="absolute inset-0 z-30 flex items-center justify-center bg-black/55 p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm space-y-4 rounded-[18px] border border-border bg-card p-5"
          >
            <h2 className="text-base font-semibold tracking-tight">이 결과를 지울까요?</h2>
            <p className="break-all text-sm text-muted-foreground">
              {asked.file} — 저장된 파일도 지웁니다. 되돌릴 수 없습니다.
            </p>
            <div className="flex items-center justify-end gap-2">
              <span className="mr-auto text-xs text-muted-foreground">R 지우기 · Esc 취소</span>
              <button onClick={() => setRemoving(null)} className={SMALL_BUTTON}>
                취소
              </button>
              <button
                autoFocus
                onClick={() => void remove(asked)}
                className="cursor-pointer rounded-full bg-destructive px-[22px] py-[11px] text-sm text-white transition-transform active:scale-95"
              >
                지우기
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 목록 — 보이는 것만 그림을 불러온다. Shift 클릭이 글자를 긁지 않게 select-none */}
      {items && (
        <div
          ref={listRef}
          inert={!!open}
          className={`min-h-0 flex-1 select-none overflow-y-auto ${picked.length > 0 ? "pb-16" : ""}`}
        >
          {(collapsed ? matched : shown).length === 0 && (
            <p className="text-sm text-muted-foreground">
              {items.length === 0 ? "저장된 결과가 없습니다." : "조건에 맞는 결과가 없습니다."}
            </p>
          )}
          {prefs.view === "grid" ? (
            <div
              className="grid gap-3"
              style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${prefs.size}px, 1fr))` }}
            >
              {list}
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 whitespace-nowrap bg-background text-left text-xs text-muted-foreground">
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
                {list}
              </tbody>
            </table>
          )}
        </div>
      )}
    </main>
  );
}
