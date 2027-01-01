"use client";

import { useEffect, useRef, useState } from "react";
import { API_BASE } from "../../../_components/api";
import AppHeader from "../../../_components/AppHeader";
import { DropOverlay, useImageDropPaste } from "../../../_components/useImageDropPaste";

// 경계 여유 슬라이더 범위(칸) — 음수는 깎기, 양수는 넓히기. 한 칸 = 뽑은 대상 크기의 0.5%
// (대상 크기 = 고른 영역 넓이의 제곱근). 대상이 크든 작든 같은 칸이면 같은 두께로 보인다.
const MARGIN_MIN = -10;
const MARGIN_MAX = 30;
const MARGIN_STEP_PCT = 0.5;
const MARGIN_STORAGE_KEY = "flayai-photo-margin"; // 경계 여유(칸)를 브라우저에 기억하는 키
// 개선한 결과를 화면에 보관하는 한도 — 결과 그림(data URL) 글자 수의 합. 넘으면 오래된 것부터 버린다
const KEPT_LIMIT = 256 * 1024 * 1024;

// 브러시 크기 = 붓의 반지름, 사진 긴 변 대비 %. 사진 기준이라 확대하면 화면에서는 붓이 커진다
// (세밀한 곳은 확대해서 칠한다).
const BRUSH_MIN = 0.5;
const BRUSH_MAX = 10;
const BRUSH_STEP = 0.5;
const BRUSH_STORAGE_KEY = "flayai-photo-brush";
const STROKE_MAX_POINTS = 5000; // 칠 하나의 점 개수 상한(서버와 같은 값)

/**
 * POST /api/photo/cutout 응답 — image 는 대상 경계로 잘린 투명 PNG(data URL), box 는 원본 픽셀 위치,
 * size 는 대상 크기(픽셀, 경계 여유의 기준), scale 은 image 의 배율(image 의
 * 실제 크기는 box 의 w·h 에 이 값을 곱한 것), faces 는 복원한 얼굴 수(얼굴 복원을 요청하지 않았으면
 * null), corners 는 채운 흰 모서리 수(채우기를 요청하지 않았으면 null).
 * area 는 화면이 덧붙인다 — 개선을 요청한 범위(자르기 테두리 안쪽).
 */
type Cutout = {
  image: string;
  box: [number, number, number, number];
  width: number;
  height: number;
  size: number;
  scale: number;
  faces: number | null;
  corners: number | null;
  elapsed_ms: number;
  area?: Rect;
};

/**
 * 화질 개선 — 0 은 끔, 1·2·4 는 개선한 결과의 배율. "빠르게" 방식은 늘 4배로 키워 개선한 뒤 이 배율로 줄이므로
 * 1배는 크기는 그대로 두고 또렷하게만 한다.
 */
type Enhance = 0 | 1 | 2 | 4;

const ENHANCES: { value: Enhance; label: string }[] = [
  { value: 0, label: "끔" },
  { value: 1, label: "크기 그대로" },
  { value: 2, label: "2배" },
  { value: 4, label: "4배" },
];

/**
 * 선명하게 하는 방식 — esrgan 은 윤곽을 또렷하게 하고, redraw 는 복원 모델이 없어진 세부까지 추정해 다시 그린다.
 */
type Sharpen = "esrgan" | "redraw";

const SHARPENS: { value: Sharpen; label: string }[] = [
  { value: "esrgan", label: "빠르게" },
  { value: "redraw", label: "다시 그리기" },
];

/** 밝게 — 어두운 곳을 끌어올리는 단계. 0 이면 끔. */
type Bright = 0 | 1 | 2;

const BRIGHTS: { value: Bright; label: string }[] = [
  { value: 0, label: "끔" },
  { value: 1, label: "조금" },
  { value: 2, label: "많이" },
];

/**
 * 얼굴 복원 — 빈 문자열이면 끔, 아니면 쓸 모델의 이름(서버 설정 `photo.face_restore_models` 의 키).
 * gfpgan 은 피부를 매끈하게 다듬고, gpen 은 피부결과 원래 인상을 더 살린다.
 */
type Face = "" | "gfpgan" | "gpen";

const FACES: { value: Face; label: string }[] = [
  { value: "", label: "끔" },
  { value: "gfpgan", label: "매끈하게" },
  { value: "gpen", label: "또렷하게" },
];

/** 저장 창을 직접 띄우는 브라우저 기능 — Chrome·Edge 에만 있어 표준 타입에 없다. */
type SavePickerWindow = {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
};

/** 사진 위에서 누른 위치(0~1 정규화). */
type Point = { x: number; y: number };

/** 서버에 맡긴 일 — 뽑아내는 중(cut)인지, 뽑은 것의 화질을 개선하는 중(enhance)인지. */
type Busy = "cut" | "enhance";

/** 원본 위에서 쓰는 도구 — 눌러서 고르기, 칠해서 더하기, 칠해서 빼기. */
type Tool = "click" | "add" | "remove";

/**
 * 브러시 칠 하나(서버 요청 형식 그대로) — add 는 더하기 여부, r 은 붓 반지름(사진 긴 변 대비 비율),
 * pts 는 붓이 지나간 위치 [x, y] 목록(0~1 정규화).
 */
type Stroke = { add: boolean; r: number; pts: [number, number][] };

/** 뽑아내기 요청 한 건의 내용 — step 은 경계 여유(칸), corners·bright·enhance·sharpen·face 는 흰 모서리 채우기·밝게·화질 개선과 그 방식·얼굴 복원. */
type Job = {
  points: Point[];
  step: number;
  strokes: Stroke[];
  corners: boolean;
  bright: Bright;
  enhance: Enhance;
  sharpen: Sharpen;
  face: Face;
};

const TOOLS: { value: Tool; label: string }[] = [
  { value: "click", label: "누르기" },
  { value: "add", label: "포함 브러시" },
  { value: "remove", label: "제외 브러시" },
];

/** 고르는 버튼(도구·화질 개선)의 클래스 — on 은 지금 고른 것인지. */
const choiceClass = (on: boolean) =>
  `rounded-lg border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform ${
    on ? "border-primary bg-primary text-primary-foreground" : "border-border"
  }`;

/**
 * 아무것도 고르지 않았을 때의 결과 — 사진 전체. 서버에 묻지 않고 올린 사진을 그대로 쓴다.
 * @param url 올린 사진의 주소
 * @param size 사진 크기 [w, h]
 */
function wholeCutout(url: string, [w, h]: [number, number]): Cutout {
  return {
    image: url,
    box: [0, 0, w, h],
    width: w,
    height: h,
    size: 0,
    scale: 1,
    faces: null,
    corners: null,
    elapsed_ms: 0,
  };
}

/** 확대 영역의 보기 상태 — s 는 배율, x·y 는 내용이 옮겨진 거리(px). */
type View = { s: number; x: number; y: number };
const NO_VIEW: View = { s: 1, x: 0, y: 0 };

const ZOOM_MAX = 8;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

/**
 * 결과를 자르는 테두리 — 원본 사진 픽셀 좌표의 네 변. null 인 변은 결과의 가장자리를 따라간다
 * (선택이나 경계 여유가 바뀌어 결과 범위가 달라져도, 손대지 않은 변은 끝에 붙어 있다).
 */
type Crop = { l: number | null; t: number | null; r: number | null; b: number | null };
const NO_CROP: Crop = { l: null, t: null, r: null, b: null };

/** 원본 픽셀 좌표의 네 변 — r·b 는 마지막 픽셀의 다음 위치. */
type Rect = { l: number; t: number; r: number; b: number };

/** 사각형 outer 가 inner 를 모두 덮는지. */
const covers = (outer: Rect, inner: Rect) =>
  outer.l <= inner.l && outer.t <= inner.t && outer.r >= inner.r && outer.b >= inner.b;

// 자르기 손잡이 8개 — [가로, 세로] 각각 -1(왼쪽·위 변), 0(그 축은 그대로), 1(오른쪽·아래 변)
const CROP_HANDLES: [number, number][] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

/**
 * 자르기 테두리를 결과 범위 안의 실제 사각형으로 바꾼다(최소 1px).
 * @param box 결과의 원본 내 위치 [x, y, w, h]
 * @param crop 자르기 테두리
 * @returns 원본 픽셀 좌표의 네 변 — r·b 는 마지막 픽셀의 다음 위치
 */
function cropRect([x, y, w, h]: Cutout["box"], crop: Crop): Rect {
  const l = clamp(crop.l ?? x, x, x + w - 1);
  const t = clamp(crop.t ?? y, y, y + h - 1);
  return { l, t, r: clamp(crop.r ?? x + w, l + 1, x + w), b: clamp(crop.b ?? y + h, t + 1, y + h) };
}

/**
 * 마우스 휠로 확대·축소하고, 확대한 상태에서 끌어 옮기는 영역.
 * 휠은 커서가 가리키는 곳을 중심으로 확대한다. 끌지 않고 누른 클릭은 그대로 안쪽 요소에 전달되므로
 * 확대한 채로도 안의 사진을 누를 수 있다(끌고 난 뒤의 클릭은 막는다).
 * 오른쪽 버튼으로 끌어도 옮겨진다 — 왼쪽 끌기를 안쪽 요소가 쓰는 동안(leftPan=false)의 이동 수단.
 * 안쪽 요소는 CSS 변수 `--zoom`(현재 배율)으로 자기 크기를 배율과 무관하게 유지할 수 있다.
 * 배율과 위치는 화면이 들고 있어, 같은 값을 받는 영역끼리(원본·결과) 함께 확대되고 함께 옮겨진다.
 * @param className 바깥 틀(넘치는 부분을 가리는 쪽)의 클래스
 * @param innerClassName 확대되는 안쪽 틀의 클래스
 * @param view 지금의 배율과 위치
 * @param setView 배율과 위치를 바꾸는 함수
 * @param leftPan 왼쪽 버튼 끌기로 옮길지(기본 true)
 */
function ZoomPane({
  className,
  innerClassName,
  view,
  setView,
  leftPan = true,
  children,
}: {
  className: string;
  innerClassName: string;
  view: View;
  setView: React.Dispatch<React.SetStateAction<View>>;
  leftPan?: boolean;
  children: React.ReactNode;
}) {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ px: number; py: number } | null>(null);
  const movedRef = useRef(false); // 이번 누름이 끌기였는지 — 끌기 뒤의 클릭을 막는 데 쓴다

  // 휠 확대 — 페이지 스크롤을 막아야 하므로 passive 가 아닌 네이티브 리스너로 건다
  useEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY > 0 && view.s === 1) return; // 더 줄일 수 없으면 페이지 스크롤에 맡긴다
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const cx = e.clientX - r.left;
      const cy = e.clientY - r.top;
      const s = clamp(view.s * (e.deltaY < 0 ? 1.25 : 0.8), 1, ZOOM_MAX);
      setView(
        s === 1
          ? NO_VIEW
          : {
              s,
              // 커서 아래의 내용이 제자리에 있도록 옮기되, 틀 밖으로 빈 곳이 드러나지 않게 한다
              x: clamp(cx - ((cx - view.x) * s) / view.s, r.width * (1 - s), 0),
              y: clamp(cy - ((cy - view.y) * s) / view.s, r.height * (1 - s), 0),
            }
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [view, setView]);

  return (
    <div
      ref={outerRef}
      className={`overflow-hidden ${className}`}
      onPointerDown={(e) => {
        movedRef.current = false;
        if (view.s > 1 && ((e.button === 0 && leftPan) || e.button === 2))
          dragRef.current = { px: e.clientX, py: e.clientY };
      }}
      onPointerMove={(e) => {
        const d = dragRef.current;
        if (!d) return;
        const dx = e.clientX - d.px;
        const dy = e.clientY - d.py;
        if (!movedRef.current) {
          if (Math.hypot(dx, dy) < 4) return; // 손떨림은 클릭으로 본다
          movedRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        const r = e.currentTarget.getBoundingClientRect();
        dragRef.current = { px: e.clientX, py: e.clientY };
        setView((v) => ({
          s: v.s,
          x: clamp(v.x + dx, r.width * (1 - v.s), 0),
          y: clamp(v.y + dy, r.height * (1 - v.s), 0),
        }));
      }}
      onPointerUp={() => (dragRef.current = null)}
      onPointerCancel={() => (dragRef.current = null)}
      onClickCapture={(e) => {
        if (movedRef.current) e.stopPropagation();
      }}
      onContextMenu={(e) => {
        if (movedRef.current) e.preventDefault(); // 오른쪽 버튼으로 끈 뒤에는 메뉴를 띄우지 않는다
      }}
    >
      <div
        className={innerClassName}
        style={
          {
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`,
            transformOrigin: "0 0",
            "--zoom": view.s,
          } as React.CSSProperties
        }
      >
        {children}
      </div>
    </div>
  );
}

/**
 * 작업 중 표시 — 돌아가는 고리와 지금 하는 일, 시작한 뒤 지난 시간.
 * @param busy 하는 일
 * @param seconds 지난 시간(초)
 */
function BusyBadge({ busy, seconds }: { busy: Busy; seconds: number }) {
  return (
    <div
      role="status"
      className="pointer-events-none absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border border-border bg-background/90 px-3.5 py-1.5 text-xs text-foreground tabular-nums"
    >
      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
      {busy === "enhance" ? "화질 개선 중" : "뽑아내는 중"} · {seconds}초
    </div>
  );
}

/**
 * 사진 편집 — 사진에서 누른 대상만 뽑아내기, 화질 개선.
 * 사진을 올리면 결과에 사진 전체가 나온다 — 아무것도 누르지 않고 화질 개선·자르기만 해서 저장할 수 있다.
 * 왼쪽 사진을 누르면 그 위치의 사람(없으면 물체)을 서버가 뽑아 오른쪽에 투명 PNG 로 보여 준다.
 * 누를 때마다 선택이 쌓이고(사람 + 가방), 사진 위의 점을 누르면 그 선택만 뺀다.
 * 경계 여유 슬라이더로 잘라내는 경계를 바깥으로 넓히거나 안쪽으로 깎는다.
 * 원본과 결과는 휠로 확대·축소하며, 확대한 원본에서도 그대로 누를 수 있다.
 * 모델이 놓치거나 잘못 넣은 자리는 포함·제외 브러시로 원본 위에 칠해 손본다(칠은 누른 선택 위에
 * 순서대로 덧입힌다).
 * 배치: 기본은 가운데 900px 폭에 조작부가 사진 위아래로 놓인다. 넓은 가로 화면(`landscape:xl:` —
 * 가로 방향이면서 폭 1280px 이상)에서는 화면 폭을 다 쓰고 조작부를 사진 양옆으로 옮겨
 * (조작부 | 원본 | 결과 | 조작부), 사진이 화면 높이를 거의 다 쓴다.
 * 원본과 결과는 자리의 폭과 높이 한도(`--photo-h`) 안에서 비율을 지키며 가장 크게 보인다 —
 * 작은 사진도 키워서 보여 준다.
 * 결과에는 자르기 테두리가 있다(마우스가 결과 위에 있을 때만 보인다) — 손잡이를 끌어 변을 옮기면 저장할 때 그 범위만 남긴다
 * (자르기는 화면에서 하고 서버에는 보내지 않는다).
 * 화질 개선은 따로 켜고 끄는 세 가지다 — 밝게(어두운 곳 끌어올리기, 조금·많이), 선명하게(크기 그대로·2배·4배,
 * 방식은 빠르게 = Real-ESRGAN, 다시 그리기 = SeedVR2), 얼굴 복원(매끈하게 = GFPGAN, 또렷하게 = GPEN 중 하나). 어느 하나라도 켜면 서버가 개선한 결과를 따로 만들어 주고(고칠 때마다 수 초 더 걸린다), 결과에는 그쪽을 보여 주고 저장한다.
 * 흰 모서리 채우기를 켜면 사진 네 모서리의 흰 부분을 맞닿은 사진을 이어 그려 채운다(화질 개선과 같은 방식으로 서버가 만들고,
 * 화질 개선보다 먼저 한다).
 * 원본 위에 겹쳐 보이는 것은 늘 원래 화질로 뽑은 것이라, 왼쪽 원본과 견주어 볼 수 있다.
 * 서버가 일하는 동안에는 결과 위에 작업 중 표시가 뜬다.
 */
export default function PhotoPage() {
  const [file, setFile] = useState<File | null>(null);
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [points, setPoints] = useState<Point[]>([]);
  const [cut, setCut] = useState<Cutout | null>(null); // 원래 화질로 뽑은 결과(원본 위에 겹쳐 보인다)
  const [enh, setEnh] = useState<Cutout | null>(null); // 화질 개선·얼굴 복원을 거친 결과(개선 후)
  const [margin, setMargin] = useState(0); // 경계 여유(칸)
  const [dim, setDim] = useState(true); // 원본에서 선택 밖을 붉게 덮어 보일지
  const [busy, setBusy] = useState<Busy | null>(null);
  const [elapsed, setElapsed] = useState(0); // 작업 중 표시의 지난 시간(초)
  const [err, setErr] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("click");
  const [brush, setBrush] = useState(2); // 브러시 크기(붓 반지름, 사진 긴 변 대비 %)
  const [strokes, setStrokes] = useState<Stroke[]>([]); // 서버에 반영한 브러시 칠
  const [live, setLive] = useState<Stroke | null>(null); // 칠하는 중이거나 반영을 기다리는 칠
  const [hover, setHover] = useState<[number, number] | null>(null); // 붓 위치(0~1 정규화)
  const [natural, setNatural] = useState<[number, number] | null>(null); // 사진 크기 [w, h]
  const [crop, setCrop] = useState<Crop>(NO_CROP); // 결과 자르기 테두리
  const [view, setView] = useState<View>(NO_VIEW); // 원본·결과가 함께 쓰는 확대 배율과 위치
  const [corners, setCorners] = useState(false); // 흰 모서리 채우기
  const [bright, setBright] = useState<Bright>(0); // 밝게
  const [enhance, setEnhance] = useState<Enhance>(0); // 화질 개선
  const [sharpen, setSharpen] = useState<Sharpen>("esrgan"); // 화질 개선 방식
  const [face, setFace] = useState<Face>(""); // 얼굴 복원

  // 경계 여유·브러시 크기를 localStorage 에서 복원 (마운트 후 — SSR 하이드레이션 불일치 방지)
  useEffect(() => {
    const m = Number(window.localStorage.getItem(MARGIN_STORAGE_KEY) ?? NaN);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (Number.isInteger(m) && m >= MARGIN_MIN && m <= MARGIN_MAX) setMargin(m);
    const b = Number(window.localStorage.getItem(BRUSH_STORAGE_KEY) ?? NaN);
    if (b >= BRUSH_MIN && b <= BRUSH_MAX) setBrush(b);
  }, []);

  // 작업 중 표시의 지난 시간 — 하는 일이 바뀔 때마다 다시 센다
  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(id);
  }, [busy]);

  const aspect = natural ? natural[0] / natural[1] : 1; // 사진 가로/세로 — 칠을 그리는 SVG 좌표계
  const fileRef = useRef<HTMLInputElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const liveRef = useRef<Stroke | null>(null); // 칠하는 중인 칠(이벤트 사이에 최신 값 유지)
  const cropRef = useRef<HTMLDivElement | null>(null); // 화면상의 결과 사진 영역
  const cropNow = useRef<Crop>(NO_CROP); // crop 과 같은 값 — 끌기를 놓은 순간의 값을 바로 읽는다
  const areaRef = useRef<Rect | null>(null); // 마지막으로 개선을 요청한 범위
  const reqRef = useRef(0); // 최신 요청 번호 — 늦게 도착한 이전 응답을 버린다
  const sentMarginRef = useRef(0); // 마지막으로 서버에 보낸 경계 여유(칸)
  // 지금 선택에서 이미 받은 개선 결과 — "흰 모서리/밝게/선명하게/방식/얼굴 복원" 조합별. 선택이 바뀌면 비운다
  const keptRef = useRef(new Map<string, Cutout>());
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function onPick(f: File | null) {
    reqRef.current++;
    keptRef.current.clear();
    setErr(null);
    setCut(null);
    setEnh(null);
    setNatural(null);
    setPoints([]);
    setStrokes([]);
    setLive(null);
    changeCrop(NO_CROP);
    setView(NO_VIEW);
    setCorners(false);
    // 화질 개선 설정(밝게·선명하게와 그 방식·얼굴 복원)은 그대로 둔다 — 새 사진이 뜨면 그 설정으로 바로 개선한다
    setTool("click");
    setBusy(null);
    setFile(f);
    setImgUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return f ? URL.createObjectURL(f) : null;
    });
  }

  // 드래그&드롭 / 붙여넣기 업로드
  const { dragOver, dragReject, dropProps } = useImageDropPaste((f) => {
    if (fileRef.current) fileRef.current.value = "";
    onPick(f);
  });

  /** 자르기 테두리를 바꾼다. */
  function changeCrop(next: Crop) {
    cropNow.current = next;
    setCrop(next);
  }

  /** 자르기를 마쳤을 때 — 개선해 둔 범위보다 넓어졌으면 넓힌 범위로 다시 개선한다. */
  function commitCrop() {
    if (!cut || !areaRef.current) return;
    const improving = corners || bright > 0 || enhance > 0 || face !== "";
    if (improving && !covers(areaRef.current, cropRect(cut.box, cropNow.current))) select();
  }

  /**
   * 선택이나 화질 개선 설정을 바꾸고 서버에 다시 요청한다.
   * 먼저 원래 화질로 뽑아 바로 보여 주고(원본 위에는 계속 이쪽을 겹친다), 흰 모서리 채우기·밝게·선명하게·얼굴
   * 복원 가운데 켜진 것이 있으면 이어서 개선한 결과를 따로 받는다. 설정만 바꿨으면 뽑아 둔 것은 그대로 쓰고,
   * 개선은 자르기 테두리 안쪽만 한다. 같은 선택에서 이미 받아 본 조합이면 서버에 묻지 않고 보관해 둔 결과를 바로 보여 준다.
   * 누른 곳도 더하는 칠도 없으면 사진 전체가 결과다(서버에 뽑아 달라고 하지 않는다).
   * 뽑기에 실패하면 이전 선택으로, 개선에 실패하면 이전 설정으로 되돌린다.
   * @param change 바꿀 값 — 생략한 것은 현재 값 그대로
   * @param size 사진 크기 — 사진이 막 떠서 natural 이 아직 반영되기 전에 부를 때만 넘긴다
   */
  async function select(change: Partial<Job> = {}, size = natural) {
    if (!file || !imgUrl || !size) return;
    const prev = { points, strokes, corners, bright, enhance, sharpen, face };
    const next: Job = { ...prev, step: margin, ...change };
    // 누른 곳도 더하는 칠도 없으면 사진 전체 — 남은 빼는 칠은 함께 비운다
    const whole = next.points.length === 0 && !next.strokes.some((s) => s.add);
    if (whole) next.strokes = [];
    // 선택과 경계가 그대로면(화질 개선 설정만 바뀌었으면) 뽑아 둔 결과를 다시 쓴다
    const reuse =
      !!cut &&
      busy !== "cut" &&
      change.points === undefined &&
      change.strokes === undefined &&
      change.step === undefined;
    sentMarginRef.current = next.step;
    const req = ++reqRef.current;
    setPoints(next.points);
    setStrokes(next.strokes);
    setCorners(next.corners);
    setBright(next.bright);
    setEnhance(next.enhance);
    setSharpen(next.sharpen);
    setFace(next.face);
    setErr(null);
    // 방식은 선명하게를 켰을 때만 뜻이 있다
    const how = next.enhance > 0 ? next.sharpen : "esrgan";
    /** 서버에 한 번 요청한다 — fill 은 흰 모서리 채우기, light 는 밝게, level 은 화질 개선, restore 는 얼굴 복원 모델(빈 값이면 끔), area 는 자를 범위. */
    const request = async (
      fill: boolean,
      light: Bright,
      level: Enhance,
      restore: Face,
      area?: Rect
    ) => {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("points", JSON.stringify(next.points.map((p) => [p.x, p.y])));
      fd.append("margin", String(next.step * MARGIN_STEP_PCT));
      fd.append("strokes", JSON.stringify(next.strokes));
      fd.append("corners", String(fill));
      fd.append("bright", String(light));
      fd.append("enhance", String(level));
      // 뽑기만 하는 요청(level 0)에도 보낸다 — 다시 그리기면 서버가 이어서 쓸 편집 엔진을 켜 둔다
      fd.append("sharpen", how);
      fd.append("face", restore);
      if (area) fd.append("crop", JSON.stringify([area.l, area.t, area.r, area.b]));
      const res = await fetch(`${API_BASE}/api/photo/cutout`, { method: "POST", body: fd });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.detail ?? `요청 실패 (${res.status})`);
      return body as Cutout;
    };
    let cutReady = reuse;
    setElapsed(0);
    try {
      let base = reuse ? cut : wholeCutout(imgUrl, size);
      if (!reuse) {
        keptRef.current.clear();
        if (!whole) {
          setBusy("cut");
          base = await request(false, 0, 0, "");
          if (req !== reqRef.current) return;
        }
        setCut(base);
        setEnh(null);
        setLive(null);
        cutReady = true;
      }
      const kept = keptRef.current;
      const key = `${next.corners}/${next.bright}/${next.enhance}/${how}/${next.face}`;
      const area = cropRect(base.box, cropNow.current);
      const had = kept.get(key);
      if (had?.area && covers(had.area, area)) {
        areaRef.current = had.area;
        setEnh(had);
      } else if (next.corners || next.bright > 0 || next.enhance > 0 || next.face) {
        setElapsed(0);
        setBusy("enhance");
        areaRef.current = area;
        const full = covers(area, cropRect(base.box, NO_CROP));
        const better: Cutout = {
          ...(await request(
            next.corners,
            next.bright,
            next.enhance,
            next.face,
            full ? undefined : area
          )),
          area,
        };
        if (req !== reqRef.current) return;
        setEnh(better);
        // 보관 — 한도를 넘으면 오래된 것부터 버린다(방금 받은 것 하나는 남긴다)
        kept.delete(key); // 다시 넣어 가장 새것이 되게 한다
        kept.set(key, better);
        let total = 0;
        for (const c of kept.values()) total += c.image.length;
        for (const [k, c] of kept) {
          if (total <= KEPT_LIMIT || k === key) break;
          kept.delete(k);
          total -= c.image.length;
        }
      } else {
        setEnh(null);
      }
    } catch (e) {
      if (req !== reqRef.current) return;
      if (!cutReady) {
        setPoints(prev.points);
        setStrokes(prev.strokes);
      } else {
        // 개선만 실패 — 설정만 바꾼 것이면 이전 설정(과 그 결과)으로, 새로 뽑은 것이면 끈다
        setCorners(reuse && prev.corners);
        setBright(reuse ? prev.bright : 0);
        setEnhance(reuse ? prev.enhance : 0);
        if (reuse) setSharpen(prev.sharpen);
        setFace(reuse ? prev.face : "");
        // 이전 결과로 돌아가므로, 테두리를 그 결과보다 넓혀 두었으면 그 범위로 되돌린다
        areaRef.current = (reuse && enh?.area) || null;
        if (cut && areaRef.current && !covers(areaRef.current, cropRect(cut.box, cropNow.current))) {
          const { l, t, r, b } = areaRef.current;
          const [x, y, w, h] = cut.box;
          changeCrop({
            l: l > x ? l : null,
            t: t > y ? t : null,
            r: r < x + w ? r : null,
            b: b < y + h ? b : null,
          });
        }
      }
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      if (req === reqRef.current) {
        setBusy(null);
        setLive(null);
      }
    }
  }

  /**
   * 포인터 위치를 사진 기준 0~1 좌표로 바꾼다 — 확대·이동이 반영된 화면상의 사진 영역이 기준이다.
   * 요청 크기를 줄이려고 소수 넷째 자리까지만 남긴다(4K 사진에서 0.4px).
   */
  function toPhoto(e: { clientX: number; clientY: number }): [number, number] {
    const r = imgRef.current!.getBoundingClientRect();
    const round = (v: number) => Math.round(v * 1e4) / 1e4;
    return [round((e.clientX - r.left) / r.width), round((e.clientY - r.top) / r.height)];
  }

  /** 사진 위 클릭 → 그 위치의 대상을 선택에 더한다(누르기 도구일 때만). */
  function onPhotoClick(e: React.MouseEvent<HTMLImageElement>) {
    if (tool !== "click") return;
    const [x, y] = toPhoto(e);
    select({ points: [...points, { x, y }] });
  }

  /** 브러시 도구로 누름 → 칠 시작. */
  function onBrushDown(e: React.PointerEvent<HTMLDivElement>) {
    if (tool === "click" || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    liveRef.current = { add: tool === "add", r: brush / 100, pts: [toPhoto(e)] };
    setLive(liveRef.current);
  }

  /** 브러시 도구로 움직임 → 붓 위치 표시, 칠하는 중이면 지나간 자리를 잇는다. */
  function onBrushMove(e: React.PointerEvent<HTMLDivElement>) {
    if (tool === "click") return;
    const p = toPhoto(e);
    setHover(p);
    const s = liveRef.current;
    if (!s || s.pts.length >= STROKE_MAX_POINTS) return;
    // 붓 반지름의 1/4 보다 덜 움직였으면 점을 더하지 않는다 — 거리는 긴 변 기준으로 잰다
    const last = s.pts[s.pts.length - 1];
    const dx = (p[0] - last[0]) * Math.min(aspect, 1);
    const dy = (p[1] - last[1]) * Math.min(1 / aspect, 1);
    if (Math.hypot(dx, dy) < s.r / 4) return;
    liveRef.current = { ...s, pts: [...s.pts, p] };
    setLive(liveRef.current);
  }

  /** 브러시를 뗌 → 칠을 목록에 더해 다시 뽑는다. */
  function onBrushUp() {
    const s = liveRef.current;
    if (!s) return;
    liveRef.current = null;
    select({ strokes: [...strokes, s] });
  }

  /**
   * 슬라이더를 놓았을 때 — 값이 바뀌었으면 같은 선택을 새 경계 여유로 다시 뽑는다.
   * 방향키를 연달아 누르면 칸마다 요청이 쌓이므로, 마지막 조작 뒤 잠깐 기다렸다가 한 번만 보낸다.
   */
  function commitMargin(step: number) {
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(() => {
      if (step !== sentMarginRef.current && (points.length > 0 || strokes.length > 0))
        select({ step });
    }, 250);
  }

  // 서버와 같은 식 — 지금 슬라이더 값이 원본에서 몇 픽셀인지
  const marginPx = cut ? Math.floor(((margin * MARGIN_STEP_PCT) / 100) * cut.size + 0.5) : 0;
  const saveName = (file?.name.replace(/\.[^.]+$/, "") ?? "photo") + "_cutout.png";
  // 자르기 테두리의 실제 사각형과, 결과에서 차지하는 비율(화면 표시용)
  // 결과에 보이는 것 — 개선한 것이 있으면 그쪽, 아직 없으면 원래 화질
  const shown = enh ?? cut;
  // 자른 범위만 개선한 결과는 원래 화질 위에 그 자리에 얹어 보여 준다
  const partial = !!cut && !!enh && enh.box.some((v, i) => v !== cut.box[i]);
  // 원본에서 선택 밖을 붉게 덮을지 — 사진 전체가 결과일 때는 덮을 것이 없다
  const dimmed = dim && !!cut && cut.image !== imgUrl;
  const whole = points.length === 0 && !strokes.some((s) => s.add);
  const cr = cut ? cropRect(cut.box, crop) : null;
  const cropped = !!cut && !!cr && (cr.r - cr.l < cut.box[2] || cr.b - cr.t < cut.box[3]);
  const cf =
    cut && cr
      ? {
          l: (cr.l - cut.box[0]) / cut.box[2],
          t: (cr.t - cut.box[1]) / cut.box[3],
          r: (cr.r - cut.box[0]) / cut.box[2],
          b: (cr.b - cut.box[1]) / cut.box[3],
        }
      : null;
  const pct = (v: number) => `${v * 100}%`;

  /**
   * 자르기 손잡이를 끄는 중 — 손잡이가 맡은 변을 포인터 위치로 옮긴다.
   * 결과의 끝까지 가져가면 그 변은 다시 끝을 따라간다.
   * @param hx 가로로 맡은 변(-1 왼쪽, 0 없음, 1 오른쪽)
   * @param hy 세로로 맡은 변(-1 위, 0 없음, 1 아래)
   */
  function onCropDrag(e: React.PointerEvent<HTMLButtonElement>, hx: number, hy: number) {
    if (!cut || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const [x, y, w, h] = cut.box;
    const r = cropRef.current!.getBoundingClientRect();
    const px = Math.round(x + clamp((e.clientX - r.left) / r.width, 0, 1) * w);
    const py = Math.round(y + clamp((e.clientY - r.top) / r.height, 0, 1) * h);
    const c = cropNow.current;
    const cur = cropRect(cut.box, c);
    changeCrop({
      l: hx < 0 ? (px <= x ? null : Math.min(px, cur.r - 1)) : c.l,
      r: hx > 0 ? (px >= x + w ? null : Math.max(px, cur.l + 1)) : c.r,
      t: hy < 0 ? (py <= y ? null : Math.min(py, cur.b - 1)) : c.t,
      b: hy > 0 ? (py >= y + h ? null : Math.max(py, cur.t + 1)) : c.b,
    });
  }

  /**
   * 보이는 결과를 PNG 로 저장한다 — 자르기 테두리를 옮겼으면 그 범위만 잘라서 저장한다.
   * 저장 창은 직접 띄운다. 파일 형식을 정해 주지 않아 "모든 파일"로 열리므로 폴더의 다른 파일도 함께
   * 보인다(브라우저의 내려받기 창은 PNG 만 보여 준다). 이 기능이 없는 브라우저에서는 내려받는다.
   */
  async function savePng() {
    if (!shown || !cr) return;
    // 창은 누른 직후에 띄운다 — 그림을 만드느라 시간이 지나면 브라우저가 창을 막는다
    let handle: FileSystemFileHandle | null = null;
    const picker = window as unknown as SavePickerWindow;
    if (picker.showSaveFilePicker) {
      try {
        handle = await picker.showSaveFilePicker({ suggestedName: saveName });
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return; // 창에서 취소
        // 그 밖의 실패는 아래에서 내려받기로 대신한다
      }
    }
    let url = shown.image;
    // 자른 범위만 남길 때와, 올린 사진 그대로라 PNG 가 아닐 수 있을 때는 캔버스로 PNG 를 만든다
    if (cropped || !url.startsWith("data:image/png")) {
      const img = new Image();
      img.src = shown.image;
      await img.decode();
      const canvas = document.createElement("canvas");
      // 자르기 좌표는 원본 픽셀 — 화질 개선으로 키운 결과에는 배율을 곱해 옮긴다
      canvas.width = (cr.r - cr.l) * shown.scale;
      canvas.height = (cr.b - cr.t) * shown.scale;
      canvas
        .getContext("2d")!
        .drawImage(img, (shown.box[0] - cr.l) * shown.scale, (shown.box[1] - cr.t) * shown.scale);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
      if (!blob) return;
      url = URL.createObjectURL(blob);
    }
    if (handle) {
      const out = await handle.createWritable();
      await out.write(await (await fetch(url)).blob());
      await out.close();
    } else {
      const a = document.createElement("a");
      a.href = url;
      a.download = saveName;
      a.click();
    }
    if (url !== shown.image) setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  // 칠을 그리는 SVG 는 사진 높이를 1 로 둔다 — 긴 변의 길이와 좌표 변환
  const long = Math.max(aspect, 1);
  const livePath = live
    ? `M${live.pts[0][0] * aspect} ${live.pts[0][1]}` +
      live.pts.map(([x, y]) => `L${x * aspect} ${y}`).join("")
    : "";

  return (
    <div className="relative flex-1 flex flex-col" {...dropProps}>
      {dragOver && <DropOverlay reject={dragReject} />}
      <AppHeader active="photo" />

      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[900px] landscape:xl:max-w-none px-4 py-6 space-y-6">
          <div className="space-y-2 landscape:xl:flex landscape:xl:items-baseline landscape:xl:gap-4 landscape:xl:space-y-0">
            <h2 className="shrink-0 text-sm font-semibold tracking-tight">사진</h2>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              onChange={(e) => onPick(e.target.files?.[0] ?? null)}
              className="text-sm w-full landscape:xl:w-auto landscape:xl:shrink-0"
            />
          </div>

          {imgUrl && (
            <div className="grid gap-8 md:grid-cols-2 items-start">
              {/* 좌: 원본 — 누른 대상만 그대로, 나머지는 붉게 덮는다(사진에 드문 색이라 경계가 잘 보인다) */}
              <section className="flex flex-col gap-2 landscape:xl:grid landscape:xl:grid-cols-[18rem_minmax(0,1fr)] landscape:xl:grid-rows-[auto_1fr] landscape:xl:gap-x-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold tracking-tight">원본</h2>
                    <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={dim}
                        onChange={(e) => setDim(e.target.checked)}
                        className="accent-primary"
                      />
                      선택 밖 붉게
                    </label>
                  </div>
                  {natural && file && (
                    <p className="break-all text-xs text-muted-foreground tabular-nums">
                      {file.name} · {natural[0]}×{natural[1]}px ·{" "}
                      {file.size >= 1048576
                        ? `${(file.size / 1048576).toFixed(1)}MB`
                        : `${Math.max(1, Math.round(file.size / 1024))}KB`}
                    </p>
                  )}
                  {/* 도구: 눌러서 고르기 / 칠해서 더하기 / 칠해서 빼기 */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {TOOLS.map((t) => (
                      <button
                        key={t.value}
                        onClick={() => {
                          setTool(t.value);
                          setHover(null);
                        }}
                        aria-pressed={tool === t.value}
                        className={choiceClass(tool === t.value)}
                      >
                        {t.label}
                      </button>
                    ))}
                    {strokes.length > 0 && (
                      <button
                        onClick={() => select({ strokes: strokes.slice(0, -1) })}
                        className="ml-auto rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform"
                      >
                        칠 되돌리기
                      </button>
                    )}
                  </div>
                  {tool !== "click" && (
                    <label className="flex items-center gap-3 text-xs text-muted-foreground">
                      <span className="shrink-0">브러시 크기</span>
                      <input
                        type="range"
                        min={BRUSH_MIN}
                        max={BRUSH_MAX}
                        step={BRUSH_STEP}
                        value={brush}
                        onChange={(e) => {
                          setBrush(Number(e.target.value));
                          window.localStorage.setItem(BRUSH_STORAGE_KEY, e.target.value);
                        }}
                        className="w-full accent-primary"
                      />
                    </label>
                  )}
                </div>
                <ZoomPane
                  key={imgUrl}
                  className="rounded-[18px] bg-muted landscape:xl:col-start-2 landscape:xl:row-start-1 landscape:xl:row-span-2"
                  innerClassName="flex justify-center p-4"
                  view={view}
                  setView={setView}
                  leftPan={tool === "click"}
                >
                  {/* 결과와 같은 여백·높이 한도 — 사진 전체일 때 두 사진이 같은 크기로 보인다.
                      자리의 폭과 높이 한도 안에서 가장 크게: 폭 = min(자리 폭, 높이 한도 × 가로세로 비) */}
                  <div
                    className={`relative [--photo-h:60vh] landscape:xl:[--photo-h:calc(100vh-202px)] ${
                      dimmed ? "bg-destructive" : ""
                    }`}
                    style={{ width: `min(100%, calc(var(--photo-h) * ${aspect}))` }}
                    onPointerDown={onBrushDown}
                    onPointerMove={onBrushMove}
                    onPointerUp={onBrushUp}
                    onPointerCancel={onBrushUp}
                    onPointerLeave={() => setHover(null)}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      ref={imgRef}
                      src={imgUrl}
                      alt="원본 사진"
                      onClick={onPhotoClick}
                      onLoad={(e) => {
                        // 사진이 뜨면 결과는 사진 전체에서 시작한다
                        const size: [number, number] = [
                          e.currentTarget.naturalWidth,
                          e.currentTarget.naturalHeight,
                        ];
                        setNatural(size);
                        setCut(wholeCutout(imgUrl, size));
                        // 켜 둔 화질 개선이 있으면 새 사진에도 바로 돌린다
                        if (bright > 0 || enhance > 0 || face) select({}, size);
                      }}
                      draggable={false}
                      className={`block w-full h-auto cursor-crosshair transition-opacity ${
                        dimmed ? "opacity-50" : ""
                      }`}
                    />
                    {cut && dimmed && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={cut.image}
                        alt=""
                        className="absolute pointer-events-none"
                        style={{
                          left: `${(cut.box[0] / cut.width) * 100}%`,
                          top: `${(cut.box[1] / cut.height) * 100}%`,
                          width: `${(cut.box[2] / cut.width) * 100}%`,
                          height: `${(cut.box[3] / cut.height) * 100}%`,
                        }}
                      />
                    )}
                    {points.map((p, i) => (
                      <button
                        key={`${p.x},${p.y}`}
                        onClick={() => select({ points: points.filter((_, j) => j !== i) })}
                        title="이 선택 빼기"
                        aria-label="이 선택 빼기"
                        className={`absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary ring-2 ring-primary-foreground cursor-pointer ${
                          busy ? "animate-pulse" : ""
                        } ${tool === "click" ? "" : "pointer-events-none"}`}
                        style={{
                          left: `${p.x * 100}%`,
                          top: `${p.y * 100}%`,
                          scale: "calc(1 / var(--zoom))", // 확대해도 점 크기는 그대로
                        }}
                      />
                    ))}
                    {/* 칠하는 중인 자국과 붓 테두리 — 사진 높이를 1 로 둔 좌표계 */}
                    <svg
                      viewBox={`0 0 ${aspect} 1`}
                      className="absolute inset-0 h-full w-full pointer-events-none"
                    >
                      {live && (
                        <path
                          d={livePath}
                          fill="none"
                          strokeWidth={live.r * long * 2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          opacity={0.5}
                          className={live.add ? "stroke-primary" : "stroke-destructive"}
                        />
                      )}
                      {hover && (
                        // 밝은 사진·어두운 사진 어디서나 보이도록 두 색을 겹친다
                        <>
                          <circle
                            cx={hover[0] * aspect}
                            cy={hover[1]}
                            r={(brush / 100) * long}
                            fill="none"
                            strokeWidth={3}
                            vectorEffect="non-scaling-stroke"
                            className="stroke-foreground"
                          />
                          <circle
                            cx={hover[0] * aspect}
                            cy={hover[1]}
                            r={(brush / 100) * long}
                            fill="none"
                            strokeWidth={1}
                            vectorEffect="non-scaling-stroke"
                            className="stroke-background"
                          />
                        </>
                      )}
                    </svg>
                  </div>
                </ZoomPane>
                <p className="text-xs text-muted-foreground landscape:xl:col-start-1 landscape:xl:row-start-2">
                  {busy
                    ? busy === "enhance"
                      ? "화질을 개선하는 중…"
                      : "뽑아내는 중…"
                    : tool !== "click"
                      ? `칠한 자리를 선택${tool === "add" ? "에 더합니다" : "에서 뺍니다"}. 확대한 상태에서는 오른쪽 버튼으로 끌어서 옮깁니다.`
                      : points.length > 0
                        ? "더 누르면 함께 뽑습니다. 점을 누르면 그 선택만 뺍니다."
                        : "뽑아낼 사람이나 물건을 누르세요(처음 한 번은 모델을 올리느라 20초쯤 걸립니다). 누르지 않으면 사진 전체가 결과입니다."}
                </p>
              </section>

              {/* 우: 결과 — 누른 대상의 투명 PNG, 누르지 않았으면 사진 전체 */}
              <section className="flex flex-col gap-2 landscape:xl:grid landscape:xl:grid-cols-[minmax(0,1fr)_18rem] landscape:xl:grid-rows-[auto_auto_1fr] landscape:xl:gap-x-4">
                <h2 className="text-sm font-semibold tracking-tight landscape:xl:col-start-2 landscape:xl:row-start-1">
                  결과
                </h2>
                {cut && shown && (
                  <>
                    <div className="group relative landscape:xl:col-start-1 landscape:xl:row-start-1 landscape:xl:row-span-3">
                      <ZoomPane
                        key={imgUrl}
                        className="h-full rounded-[18px] bg-muted"
                        innerClassName="flex justify-center p-4"
                        view={view}
                        setView={setView}
                      >
                        <div
                          ref={cropRef}
                          className="relative [--photo-h:60vh] landscape:xl:[--photo-h:calc(100vh-202px)]"
                          style={{
                            width: `min(100%, calc(var(--photo-h) * ${cut.box[2] / cut.box[3]}))`,
                          }}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={partial ? cut.image : shown.image}
                            alt="뽑아낸 결과"
                            draggable={false}
                            className="block w-full h-auto"
                          />
                          {partial && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={shown.image}
                              alt=""
                              draggable={false}
                              className="absolute max-w-none pointer-events-none"
                              style={{
                                left: pct((shown.box[0] - cut.box[0]) / cut.box[2]),
                                top: pct((shown.box[1] - cut.box[1]) / cut.box[3]),
                                width: pct(shown.box[2] / cut.box[2]),
                                height: pct(shown.box[3] / cut.box[3]),
                              }}
                            />
                          )}
                          {/* 자르기 테두리 — 잘려 나갈 바깥은 어둡게 덮고, 손잡이를 끌어 변을 옮긴다.
                              테두리 선과 손잡이는 마우스가 결과 위에 있을 때만 보인다 */}
                          {cf && (
                            <>
                              <div
                                className="absolute inset-x-0 top-0 bg-background/70 pointer-events-none"
                                style={{ height: pct(cf.t) }}
                              />
                              <div
                                className="absolute inset-x-0 bottom-0 bg-background/70 pointer-events-none"
                                style={{ top: pct(cf.b) }}
                              />
                              <div
                                className="absolute left-0 bg-background/70 pointer-events-none"
                                style={{
                                  top: pct(cf.t),
                                  height: pct(cf.b - cf.t),
                                  width: pct(cf.l),
                                }}
                              />
                              <div
                                className="absolute right-0 bg-background/70 pointer-events-none"
                                style={{
                                  top: pct(cf.t),
                                  height: pct(cf.b - cf.t),
                                  left: pct(cf.r),
                                }}
                              />
                              <div
                                className="absolute border border-primary pointer-events-none opacity-0 transition-opacity group-hover:opacity-100"
                                style={{
                                  left: pct(cf.l),
                                  top: pct(cf.t),
                                  width: pct(cf.r - cf.l),
                                  height: pct(cf.b - cf.t),
                                }}
                              />
                              {CROP_HANDLES.map(([hx, hy]) => (
                                <button
                                  key={`${hx},${hy}`}
                                  aria-label="자르기 테두리 옮기기"
                                  onPointerDown={(e) => {
                                    e.stopPropagation(); // 확대 영역의 끌어 옮기기와 겹치지 않게
                                    e.currentTarget.setPointerCapture(e.pointerId);
                                  }}
                                  onPointerMove={(e) => onCropDrag(e, hx, hy)}
                                  onPointerUp={commitCrop}
                                  className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-primary ring-2 ring-primary-foreground touch-none opacity-0 transition-opacity group-hover:opacity-100"
                                  style={{
                                    left: pct(hx < 0 ? cf.l : hx > 0 ? cf.r : (cf.l + cf.r) / 2),
                                    top: pct(hy < 0 ? cf.t : hy > 0 ? cf.b : (cf.t + cf.b) / 2),
                                    scale: "calc(1 / var(--zoom))", // 확대해도 손잡이 크기는 그대로
                                    cursor:
                                      hx === 0
                                        ? "ns-resize"
                                        : hy === 0
                                          ? "ew-resize"
                                          : hx === hy
                                            ? "nwse-resize"
                                            : "nesw-resize",
                                  }}
                                />
                              ))}
                            </>
                          )}
                        </div>
                      </ZoomPane>
                      {busy && <BusyBadge busy={busy} seconds={elapsed} />}
                    </div>
                    <div className="space-y-2 landscape:xl:col-start-2 landscape:xl:row-start-2">
                      <p className="text-xs text-muted-foreground tabular-nums">
                        {whole ? "사진 전체" : `${points.length}곳 선택`}
                        {strokes.length > 0 && ` · 브러시 ${strokes.length}번`} ·{" "}
                        {cr ? `${(cr.r - cr.l) * shown.scale}×${(cr.b - cr.t) * shown.scale}` : ""}
                        px
                        {cropped && "(자름)"}
                        {shown.elapsed_ms > 0 && ` · ${(shown.elapsed_ms / 1000).toFixed(1)}초`}
                        {shown.faces != null &&
                          (shown.faces > 0
                            ? ` · 얼굴 ${shown.faces}개 복원`
                            : " · 얼굴을 찾지 못함")}
                        {shown.corners != null &&
                          (shown.corners > 0
                            ? ` · 흰 모서리 ${shown.corners}곳 채움`
                            : " · 흰 모서리를 찾지 못함")}
                      </p>
                      {/* 경계 여유: 누른 선택이 있을 때만 — 놓을 때 한 번만 다시 뽑는다 */}
                      {points.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>경계 여유</span>
                            <span className="tabular-nums">
                              {margin === 0
                                ? "기본"
                                : `${margin > 0 ? "+" : "−"}${Math.abs(marginPx)}px`}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={MARGIN_MIN}
                            max={MARGIN_MAX}
                            step={1}
                            value={margin}
                            onChange={(e) => {
                              setMargin(Number(e.target.value));
                              window.localStorage.setItem(MARGIN_STORAGE_KEY, e.target.value);
                            }}
                            onPointerUp={(e) => commitMargin(Number(e.currentTarget.value))}
                            onKeyUp={(e) => commitMargin(Number(e.currentTarget.value))}
                            aria-label="경계 여유"
                            className="w-full accent-primary"
                          />
                          <p className="text-xs text-muted-foreground">
                            오른쪽으로 옮기면 경계를 넓혀 배경을 조금 남기고, 왼쪽으로 옮기면
                            테두리를 깎습니다.
                          </p>
                        </div>
                      )}
                      {/* 흰 모서리 채우기: 켜 두면 고칠 때마다 화질 개선과 함께 다시 만든다 */}
                      <div className="space-y-1.5 border-t border-border pt-3">
                        <h3 className="text-sm font-semibold tracking-tight">흰 모서리 채우기</h3>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {[false, true].map((on) => (
                            <button
                              key={String(on)}
                              onClick={() => select({ corners: on })}
                              aria-pressed={corners === on}
                              className={choiceClass(corners === on)}
                            >
                              {on ? "채우기" : "끔"}
                            </button>
                          ))}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          기울어진 사진이나 둥근 모서리에 남은 흰 부분을 맞닿은 사진을 경계에서 이어
                          그려 채웁니다. 경계 바로 안쪽에 있는 물건은 살짝 비쳐 보일 수 있습니다.
                        </p>
                      </div>
                      {/* 화질 개선: 따로 켜고 끄는 세 가지 — 켜 두면 고칠 때마다 다시 돌린다 */}
                      <div className="space-y-2.5 border-t border-border pt-3">
                        <h3 className="text-sm font-semibold tracking-tight">화질 개선</h3>
                        <p className="text-xs text-muted-foreground">
                          항상 원본에서 밝게 → 선명하게 → 얼굴 복원 순서로 다시 만듭니다.
                        </p>
                        <div className="space-y-1.5">
                          <p className="text-xs">밝게</p>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {BRIGHTS.map((o) => (
                              <button
                                key={o.value}
                                onClick={() => select({ bright: o.value })}
                                aria-pressed={bright === o.value}
                                className={choiceClass(bright === o.value)}
                              >
                                {o.label}
                              </button>
                            ))}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            어두운 곳을 끌어올리고 밝은 곳은 거의 그대로 둡니다. 숨어 있던 잡음이
                            함께 드러나니 선명하게를 같이 켜면 좋습니다. 그늘의 경계선은 없애지
                            못합니다.
                          </p>
                        </div>
                        <div className="space-y-1.5">
                          <p className="text-xs">선명하게</p>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {ENHANCES.map((o) => (
                              <button
                                key={o.value}
                                onClick={() => select({ enhance: o.value })}
                                aria-pressed={enhance === o.value}
                                className={choiceClass(enhance === o.value)}
                              >
                                {o.label}
                              </button>
                            ))}
                          </div>
                          {enhance > 0 && (
                            <>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {SHARPENS.map((o) => (
                                  <button
                                    key={o.value}
                                    onClick={() => select({ sharpen: o.value })}
                                    aria-pressed={sharpen === o.value}
                                    className={choiceClass(sharpen === o.value)}
                                  >
                                    {o.label}
                                  </button>
                                ))}
                              </div>
                              <p className="text-xs text-muted-foreground">
                                다시 그리기는 없어진 세부를 모델이 추정해 그립니다. 작거나 초점이
                                나간 사진에 좋지만, 실제와 다를 수 있고 얼굴 인상이 달라질 수
                                있습니다. 처음 한 번은 엔진을 켜느라 더 걸립니다.
                              </p>
                            </>
                          )}
                          <p className="text-xs text-muted-foreground">
                            윤곽을 또렷하게 하고 잡음을 줄입니다. 크기는 그대로 두거나 2배·4배로
                            키웁니다. 클수록 오래 걸립니다
                            {sharpen === "esrgan" && "(사람 한 명 7초쯤, 4K 사진 전체 30초쯤)"}. 한
                            번 하고 나면 {sharpen === "esrgan" && "배율이나 "}얼굴 복원만 바꿀 때는 곧
                            끝납니다(밝게를 바꾸면 다시 합니다). 한 번 만든 조합은 다시 고르면 바로
                            나옵니다.
                          </p>
                        </div>
                        <div className="space-y-1.5">
                          <p className="text-xs">얼굴 복원</p>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {FACES.map((o) => (
                              <button
                                key={o.value}
                                onClick={() => select({ face: o.value })}
                                aria-pressed={face === o.value}
                                className={choiceClass(face === o.value)}
                              >
                                {o.label}
                              </button>
                            ))}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            흐린 얼굴을 다시 그립니다. 매끈하게(GFPGAN)는 피부를 곱게 다듬고,
                            또렷하게(GPEN)는 피부결과 원래 인상을 더 살리지만 아주 흐린 얼굴은 눈을
                            진하게 그릴 수 있습니다. 선명하게와 따로 동작해서 이것만 켜도 됩니다(1초
                            안팎).
                          </p>
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        결과에 마우스를 올리면 나오는 테두리의 손잡이를 끌면 그 범위만 화질을
                        개선하고 저장합니다. 개선한 뒤에 범위를 넓히면 다시 개선합니다.
                      </p>
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          onClick={savePng}
                          // 넓힌 범위를 다시 개선하는 동안에는 결과가 테두리 안을 다 채우지 못한다
                          disabled={!!enh?.area && !!cr && !covers(enh.area, cr)}
                          className="rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] text-sm cursor-pointer disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground active:scale-95 transition-transform"
                        >
                          PNG 저장
                        </button>
                        {cropped && (
                          <button
                            onClick={() => {
                              changeCrop(NO_CROP);
                              commitCrop();
                            }}
                            className="rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform"
                          >
                            자르기 초기화
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                )}
                {err && (
                  <p className="text-sm text-destructive landscape:xl:col-start-2 landscape:xl:row-start-3">
                    {err}
                  </p>
                )}
              </section>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
