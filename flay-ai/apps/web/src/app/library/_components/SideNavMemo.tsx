"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { getJson, sendJson } from "../_lib/client";
import { formatDate } from "../_lib/format";
import { useWindowSize } from "../_lib/hooks";
import { notify } from "../_lib/notify";
import { readStored, writeStored } from "../_lib/storage";
import styles from "./SideNavMemo.module.css";

/** 창과 화면 가장자리 사이 */
const GAP = 4;
const MIN_WIDTH = 200;
const MIN_HEIGHT = 100;
const SAVED_KEY = "flay-memo";
const COLORS = ["#f85149", "#f7ca88", "#3fb950", "#58a6ff", "#bc8cff", "#f778ba"];

type Side = "top" | "left" | "right" | "bottom";
type Mode = "normal" | "minimize" | "maximize";

interface Place {
  top: number;
  left: number;
  width: number;
  height: number;
  /** 붙어 있는 화면 가장자리. 화면 크기가 바뀌어도 붙어 있는다 */
  edges: Side[];
}
interface Memo {
  html: string;
  lastModified: string;
}
/** 끌기 시작한 때의 마우스와 창. `sides` 가 비면 창을 옮기고, 있으면 그쪽 크기를 바꾼다 */
interface Drag {
  sides: Side[];
  x: number;
  y: number;
  from: Place;
}

const FIRST_PLACE: Place = { top: 60, left: 0, width: 300, height: 200, edges: ["right"] };
const HANDLES: Side[][] = [
  ["top"],
  ["left"],
  ["right"],
  ["bottom"],
  ["top", "left"],
  ["top", "right"],
  ["bottom", "left"],
  ["bottom", "right"],
];
const MODES: { mode: Mode; label: string; path: string }[] = [
  { mode: "minimize", label: "말기", path: "M6 12h12" },
  { mode: "maximize", label: "최대화", path: "M7 7h10v10H7z" },
];

/**
 * 창을 화면 안으로 들이고 붙은 가장자리에 맞춘다. 가장자리에 닿았으면 붙은 것으로 친다.
 * @param shownHeight 화면에 보이는 높이 — 말아 두면 제목 높이
 */
function fit(place: Place, view: { width: number; height: number }, shownHeight?: number): Place {
  const [fullWidth, fullHeight] = [view.width - GAP * 2, view.height - GAP * 2];
  let width = Math.max(Math.min(place.width, fullWidth), MIN_WIDTH);
  let height = Math.max(Math.min(place.height, fullHeight), MIN_HEIGHT);
  const lastTop = view.height - (shownHeight ?? height) - GAP;
  const lastLeft = view.width - width - GAP;
  let top = Math.max(Math.min(place.top, lastTop), GAP);
  let left = Math.max(Math.min(place.left, lastLeft), GAP);

  let { edges } = place;
  if (edges.length === 0) {
    const touching: [Side, boolean][] = [
      ["top", top === GAP],
      ["left", left === GAP],
      ["right", left === lastLeft],
      ["bottom", top === lastTop],
    ];
    edges = touching.filter(([, touches]) => touches).map(([side]) => side);
  }
  const has = (side: Side) => edges.includes(side);
  if (has("top")) top = GAP;
  else if (has("bottom")) top = lastTop;
  if (has("left")) left = GAP;
  else if (has("right")) left = lastLeft;
  if (has("top") && has("bottom")) height = fullHeight;
  if (has("left") && has("right")) width = fullWidth;
  return { top, left, width, height, edges };
}

/** 끈 만큼 옮기거나 크기를 바꾼 창 */
function drag({ sides, x, y, from }: Drag, e: React.PointerEvent): Place {
  const [dx, dy] = [e.clientX - x, e.clientY - y];
  const place: Place = { ...from, edges: [] };
  if (sides.length === 0) return { ...place, top: from.top + dy, left: from.left + dx };
  if (sides.includes("top")) {
    place.top += dy;
    place.height -= dy;
  }
  if (sides.includes("bottom")) place.height += dy;
  if (sides.includes("left")) {
    place.left += dx;
    place.width -= dx;
  }
  if (sides.includes("right")) place.width += dx;
  return place;
}

/**
 * 서버에 저장하는 메모 창. 제목을 끌어 옮기고 테두리를 끌어 크기를 바꾼다.
 * @param storageKey 창의 자리를 기억할 이름
 * @param onClose 닫기를 눌렀을 때 부를 함수
 */
export default function SideNavMemo({
  storageKey,
  onClose,
}: {
  storageKey: string;
  onClose: () => void;
}) {
  const view = useWindowSize();
  const [stored] = useState(() =>
    readStored<Partial<Place & { initialMode: Mode }>>(storageKey, {})
  );
  const [place, setPlace] = useState<Place>({
    top: stored.top ?? FIRST_PLACE.top,
    left: stored.left ?? FIRST_PLACE.left,
    width: stored.width ?? FIRST_PLACE.width,
    height: stored.height ?? FIRST_PLACE.height,
    edges: stored.edges ?? FIRST_PLACE.edges,
  });
  const [mode, setMode] = useState<Mode>(stored.initialMode ?? "normal");
  const [dragging, setDragging] = useState<Drag | null>(null);
  const [memo, setMemo] = useState<Memo | null>(null);

  const fitted = (target: Place): Place => {
    const titleHeight = 2 * parseFloat(getComputedStyle(document.documentElement).fontSize);
    return fit(target, view, mode === "minimize" ? titleHeight : undefined);
  };
  const shown = dragging ? place : fitted(place);

  useEffect(() => {
    writeStored(storageKey, {
      ...place,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      initialMode: mode,
    });
  }, [storageKey, place, mode]);

  /** 끌 수 있는 곳에 붙이는 처리 */
  const handle = (sides: Side[]) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0 || mode === "maximize") return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setPlace(shown);
      setDragging({ sides, x: e.clientX, y: e.clientY, from: shown });
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      if (dragging && (e.clientX !== dragging.x || e.clientY !== dragging.y)) {
        setPlace(drag(dragging, e));
      }
    },
    onLostPointerCapture: () => {
      setDragging(null);
      setPlace((last) => fitted(last));
    },
  });

  return (
    <section
      data-nowheel
      aria-label="메모"
      className={styles.window}
      data-mode={mode}
      style={{ top: shown.top, left: shown.left, width: shown.width, height: shown.height }}
    >
      {HANDLES.map((sides) => (
        <div
          key={sides.join(" ")}
          data-side={sides.join(" ")}
          className={styles.edge}
          {...handle(sides)}
        />
      ))}
      <header className={styles.title}>
        <div {...handle([])}>
          Memo
          {memo?.lastModified && (
            <small>
              updated: {formatDate(memo.lastModified, "MM/dd HH:mm")} {memo.html.length} characters
            </small>
          )}
        </div>
        {MODES.map(({ mode: target, label, path }) => (
          <button
            key={target}
            type="button"
            title={label}
            aria-pressed={mode === target}
            onClick={() => setMode(mode === target ? "normal" : target)}
          >
            <svg viewBox="0 0 24 24" aria-hidden>
              <path d={path} />
            </svg>
          </button>
        ))}
        <button type="button" title="닫기" onClick={onClose}>
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M7 7l10 10M17 7L7 17" />
          </svg>
        </button>
      </header>
      <MemoEditor onChange={setMemo} />
    </section>
  );
}

/** 편집 명령을 실행한다. 색은 `<span style="color">` 로 남는다 */
function format(command: string, value?: string) {
  document.execCommand("styleWithCSS", false, "true");
  document.execCommand(command, false, value);
}

/**
 * 글자색·굵게·링크만 넣을 수 있는 메모 편집기. 편집기를 벗어나면 저장하고, 다른 창에서 저장하면 다시 읽는다.
 * @param onChange 메모를 읽거나 저장했을 때 부를 함수
 */
function MemoEditor({ onChange }: { onChange: (memo: Memo) => void }) {
  const content = useRef<HTMLDivElement>(null);
  // 마지막으로 읽거나 저장한 내용. 읽기 전에는 null 이고, 그동안은 고칠 수도 저장할 수도 없다
  const synced = useRef<string | null>(null);
  const [ready, setReady] = useState(false);

  const onLoaded = useEffectEvent((memo: Memo) => {
    const element = content.current!;
    // 저장하지 않은 글이 있으면 덮어쓰지 않는다
    if (synced.current !== null && element.innerHTML !== synced.current) return;
    element.innerHTML = memo.html;
    synced.current = element.innerHTML;
    setReady(true);
    onChange(memo);
  });

  useEffect(() => {
    let loading: AbortController | undefined;
    const load = () => {
      loading?.abort();
      const { signal } = (loading = new AbortController());
      getJson<Memo>("/memos", signal)
        .then((memo) => {
          if (memo && !signal.aborted) onLoaded(memo);
        })
        .catch((error) => {
          if (signal.aborted) return;
          console.error(error);
          notify("메모를 불러오지 못했습니다", true);
        });
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === SAVED_KEY) load();
    };
    document.execCommand("defaultParagraphSeparator", false, "p");
    load();
    window.addEventListener("storage", onStorage);
    return () => {
      loading?.abort();
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const save = async () => {
    const html = content.current!.innerHTML;
    if (synced.current === null || html === synced.current) return;
    try {
      const memo = await sendJson<Memo>("POST", "/memos", { html });
      synced.current = html;
      if (!memo) return;
      localStorage.setItem(SAVED_KEY, memo.lastModified);
      onChange(memo);
    } catch (error) {
      console.error(error);
      notify("메모를 저장하지 못했습니다", true);
    }
  };
  const apply = (command: string, value?: string) => {
    content.current!.focus();
    format(command, value);
  };
  const link = () => {
    const url = window.prompt("URL", "https://")?.trim();
    if (url === undefined) return;
    if (url === "") apply("unlink");
    else apply("createLink", url);
  };

  return (
    <div className={styles.editor}>
      <div
        className={styles.toolbar}
        onMouseDown={(e) => {
          // 단추를 눌러도 고른 글과 커서가 그대로 있게 한다
          if (e.target instanceof HTMLButtonElement) e.preventDefault();
        }}
      >
        {COLORS.map((color) => (
          <button
            key={color}
            type="button"
            title={`글자색 ${color}`}
            className={styles.swatch}
            style={{ backgroundColor: color }}
            onClick={() => apply("foreColor", color)}
          />
        ))}
        <input
          type="color"
          title="글자색 직접 지정"
          onChange={(e) => apply("foreColor", e.target.value)}
        />
        <button type="button" title="굵게 (Ctrl+B)" onClick={() => apply("bold")}>
          B
        </button>
        <button type="button" title="링크 (빈 값이면 해제)" onClick={link}>
          🔗
        </button>
        <button
          type="button"
          title="서식 지우기 (색·굵게 해제)"
          onClick={() => apply("removeFormat")}
        >
          ⌫
        </button>
      </div>
      <div
        ref={content}
        role="textbox"
        aria-multiline
        aria-label="메모 내용"
        contentEditable={ready}
        spellCheck={false}
        className={styles.content}
        onBlur={() => void save()}
        onPaste={(e) => {
          // 다른 페이지의 서식이 섞이지 않게 글자만 붙인다
          e.preventDefault();
          document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
        }}
      />
    </div>
  );
}
