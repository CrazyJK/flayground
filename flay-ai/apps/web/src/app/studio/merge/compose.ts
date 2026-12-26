// 사진 합성의 기하 계산과 캔버스 합성 — React 상태를 쓰지 않는 함수와 그 상수·타입

const MAX_SIDE = 2048; // 화면에서 그려 보내는 사진의 긴 변 상한(픽셀)

// 상자 표시 색 — 모델에 그려 보내는 표시와 화면 표시를 같은 색으로 맞추려고 토큰 색 대신 쓴다
export const MARK_COLOR = "#ff0000";

// 지운 자리를 칠하는 색 — 화면의 칠과 모델에 보내는 그림을 같게 하려고 토큰 색 대신 쓴다(지시문의 "blank white")
export const ERASED_COLOR = "#ffffff";

// 경계 사각형(대상 사진의 오려 낸 범위 · 배경 사진의 쓸 범위)의 네 변 가운데의 네모 손잡이 — 끌면 그 변을 옮긴다
export const EDGES = [
  {
    side: "top",
    at: "left-1/2 top-0 -translate-x-1/2 -translate-y-1/2",
    cursor: "cursor-ns-resize",
  },
  {
    side: "bottom",
    at: "left-1/2 bottom-0 -translate-x-1/2 translate-y-1/2",
    cursor: "cursor-ns-resize",
  },
  {
    side: "left",
    at: "left-0 top-1/2 -translate-x-1/2 -translate-y-1/2",
    cursor: "cursor-ew-resize",
  },
  {
    side: "right",
    at: "right-0 top-1/2 translate-x-1/2 -translate-y-1/2",
    cursor: "cursor-ew-resize",
  },
] as const;
const BOUND_MIN = 0.02; // 경계 사각형의 가로·세로는 이보다(사진 대비 비율) 작아지지 않는다

/** 사진 위의 사각형 — 모두 그 사진 크기 대비 0~1 비율 */
export type Rect = { left: number; top: number; width: number; height: number };
export const WHOLE_PHOTO: Rect = { left: 0, top: 0, width: 1, height: 1 }; // 사진 전체

/**
 * 오려 낸 대상 — image 는 투명 PNG data URL, width·height 는 그 픽셀 크기, box 는 그 그림이 대상 사진에서
 * 차지하는 사각형(사진 대비 비율)
 */
export type Cut = { image: string; width: number; height: number; box: Rect };

/** 경계 사각형의 변 */
export type Side = (typeof EDGES)[number]["side"];

/** 배경 사진을 지운 칠 하나 — r 은 반지름(배경 가로 대비 비율), pts 는 지나간 점(배경 대비 비율) */
export type Erased = { r: number; pts: [number, number][] };

/**
 * 값을 0~1 로 자른다.
 * @param v 값
 * @returns 0~1 의 값
 */
export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * 값을 구간 안으로 자른다.
 * @param v 값
 * @param lo 구간의 아래 끝
 * @param hi 구간의 위 끝
 * @returns lo~hi 의 값
 */
export const clampTo = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * 경계 사각형의 한 변을 포인터 자리로 옮긴다 — 맞은편 변과 BOUND_MIN 은 떨어지게 한다.
 * @param b 지금 사각형(사진 대비 비율)
 * @param side 옮길 변
 * @param x 포인터의 가로 비율
 * @param y 포인터의 세로 비율
 * @param pad 사진 밖으로 나갈 수 있는 거리(사진 대비 비율) — 0 이면 사진 안에서만
 * @param snap 사진 가장자리에서 이 거리 안이면 가장자리에 붙인다 — 0 이면 붙이지 않는다
 * @returns 옮긴 사각형
 */
export function moveSide(
  b: Rect,
  side: Side,
  x: number,
  y: number,
  pad: number,
  snap: number
): Rect {
  const at = (v: number) => {
    const c = clampTo(v, -pad, 1 + pad);
    return Math.abs(c) < snap ? 0 : Math.abs(c - 1) < snap ? 1 : c;
  };
  const [right, bottom] = [b.left + b.width, b.top + b.height];
  if (side === "left") {
    const left = Math.min(at(x), right - BOUND_MIN);
    return { ...b, left, width: right - left };
  }
  if (side === "top") {
    const top = Math.min(at(y), bottom - BOUND_MIN);
    return { ...b, top, height: bottom - top };
  }
  if (side === "right") return { ...b, width: Math.max(at(x) - b.left, BOUND_MIN) };
  return { ...b, height: Math.max(at(y) - b.top, BOUND_MIN) };
}

/**
 * 사각형이 사진 전체와 같은지 본다(변을 끌어 계산한 값의 오차는 넘긴다).
 * @param r 사각형(사진 대비 비율)
 * @returns 사진 전체면 true
 */
export const isWhole = (r: Rect) =>
  [r.left, r.top, r.width - 1, r.height - 1].every((v) => Math.abs(v) < 1e-6);

// 오려 붙인 그림의 가장 작은 크기(배경 높이 대비 높이) — 멀리 있는 작은 대상도 넣을 수 있게 2%
export const SIZE_MIN = 0.02;

/**
 * 오려 붙인 그림의 크기(배경 높이 대비 높이)를 크기 슬라이더와 같은 범위로 자른다.
 * @param v 크기
 * @returns SIZE_MIN~1 의 크기
 */
export const clampSize = (v: number) => Math.min(1, Math.max(SIZE_MIN, v));

/**
 * 확대한 배경을 옮긴 거리를 사진이 보이는 칸을 벗어나지 않는 범위로 맞춘다.
 * @param v 옮긴 거리(칸 크기 대비 비율)
 * @param z 배율
 * @returns 1 - z ~ 0 으로 자른 값
 */
export const clampPan = (v: number, z: number) => Math.min(0, Math.max(1 - z, v));

/**
 * 포인터 위치를 이벤트를 건 요소(그림과 크기가 같은 래퍼) 대비 0~1 비율로 바꾼다.
 * @param e 마우스·포인터 이벤트
 * @returns [가로 비율, 세로 비율]
 */
export function ratioOf(e: React.MouseEvent<HTMLElement>): [number, number] {
  const r = e.currentTarget.getBoundingClientRect();
  return [clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height)];
}

/**
 * 사진 대비 비율로 적은 벡터를 사진 위에서 시계 방향으로 돌린다 — 사진의 가로·세로 길이가 달라 가로를
 * 세로 단위로 환산해 돌린 뒤 되돌린다.
 * @param dx 가로 성분(사진 가로 대비 비율)
 * @param dy 세로 성분(사진 세로 대비 비율)
 * @param deg 돌릴 각도(도, 시계 방향이 +)
 * @param aspect 사진의 가로 ÷ 세로
 * @returns 돌린 벡터 [가로, 세로]
 */
export function turn(dx: number, dy: number, deg: number, aspect: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  const px = dx * aspect;
  return [(px * Math.cos(a) - dy * Math.sin(a)) / aspect, px * Math.sin(a) + dy * Math.cos(a)];
}

/**
 * 고정점과 포인터를 대각선의 두 끝으로 하는 기운 상자를 만든다.
 * @param ax 고정점의 가로 비율
 * @param ay 고정점의 세로 비율
 * @param x 포인터의 가로 비율
 * @param y 포인터의 세로 비율
 * @param deg 상자의 기울기(도)
 * @param aspect 사진의 가로 ÷ 세로
 * @returns 기울이기 전의 상자(한가운데를 축으로 deg 만큼 기울여 보인다)
 */
export function spanRect(
  ax: number,
  ay: number,
  x: number,
  y: number,
  deg: number,
  aspect: number
): Rect {
  // 대각선을 상자 자신의 방향으로 돌려 보면 가로·세로 길이가 나온다
  const [w, h] = turn(x - ax, y - ay, -deg, aspect).map(Math.abs);
  return { left: (ax + x) / 2 - w / 2, top: (ay + y) / 2 - h / 2, width: w, height: h };
}

/**
 * 상자의 모서리 손잡이를 눌렀으면 맞은편 모서리가 보이는 자리를 돌려준다 — 그 자리를 고정점으로 삼아 끌면
 * 상자의 크기가 바뀐다.
 * @param e 사진 래퍼의 포인터 이벤트
 * @param box 지금 상자
 * @param deg 상자의 기울기(도)
 * @param aspect 사진의 가로 ÷ 세로
 * @returns 맞은편 모서리 [가로 비율, 세로 비율]. 손잡이를 누른 것이 아니면 null
 */
export function oppositeCorner(
  e: React.PointerEvent<HTMLElement>,
  box: Rect | null,
  deg: number,
  aspect: number
): [number, number] | null {
  const corner = (e.target as HTMLElement).dataset.corner;
  if (!corner || !box) return null;
  const [dx, dy] = turn(
    ((corner[1] === "l" ? 1 : -1) * box.width) / 2,
    ((corner[0] === "t" ? 1 : -1) * box.height) / 2,
    deg,
    aspect
  );
  return [box.left + box.width / 2 + dx, box.top + box.height / 2 + dy];
}

/**
 * 중심에서 포인터로 가는 방향이 위쪽에서 시계 방향으로 몇 도인지 잰다 — 위쪽 손잡이를 끌어 기울일 때 쓴다.
 * @param cx 중심의 가로 비율
 * @param cy 중심의 세로 비율
 * @param x 포인터의 가로 비율
 * @param y 포인터의 세로 비율
 * @param aspect 사진의 가로 ÷ 세로
 * @returns 각도(도, 정수) — 바로 선 자리 가까이(±3°)는 0
 */
export function angleTo(cx: number, cy: number, x: number, y: number, aspect: number): number {
  const deg = (Math.atan2((x - cx) * aspect, cy - y) * 180) / Math.PI;
  return Math.abs(deg) < 3 ? 0 : Math.round(deg);
}

/**
 * 그림을 읽어 그릴 수 있는 상태로 만든다.
 * @param src 그림 URL
 * @returns 읽은 그림
 */
export async function loadImage(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

/**
 * 받은 그림 파일을 data URL 로 바꾼다 — 서버가 오려 낸 그림을 주는 모양과 같아 따로 놓아 줄 것이 없다.
 * @param file 그림 파일
 * @returns data URL
 */
export function toDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * canvas 에 그린 것을 PNG 로 만든다.
 * @param canvas 그린 canvas
 * @returns 만든 PNG
 */
function toPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("PNG 를 만들지 못했습니다"))),
      "image/png"
    )
  );
}

/**
 * 사진에서 상자 안만 잘라 PNG 로 만든다.
 * @param url 사진 URL
 * @param w 사진의 원래 가로(픽셀)
 * @param h 사진의 원래 세로(픽셀)
 * @param box 남길 상자(사진 대비 비율) — null 이면 사진 전체
 * @param flip 좌우를 뒤집을지
 * @param tilt 상자의 기울기(도) — 그 각도로 잘라 바로 세운다
 * @returns 만든 PNG
 */
export async function cropImage(
  url: string,
  w: number,
  h: number,
  box: Rect | null,
  flip: boolean,
  tilt: number
): Promise<Blob> {
  const rect = box ?? { left: 0, top: 0, width: 1, height: 1 };
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(rect.width * w));
  canvas.height = Math.max(1, Math.round(rect.height * h));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 를 쓸 수 없습니다");
  // 상자의 한가운데를 그림 한가운데에 두고, 상자가 기운 만큼 거꾸로 돌려 바로 세운 뒤 그린다
  ctx.translate(canvas.width / 2, canvas.height / 2);
  if (flip) ctx.scale(-1, 1);
  ctx.rotate((-tilt * Math.PI) / 180);
  ctx.drawImage(
    await loadImage(url),
    -(rect.left + rect.width / 2) * w,
    -(rect.top + rect.height / 2) * h,
    w,
    h
  );
  return toPng(canvas);
}

/**
 * 대상 사진 위의 사각형 안을 잘라 붙일 그림을 만든다 — 그림이 덮지 않은 곳은 투명하게 남는다.
 * @param src 그릴 그림 URL — 대상 사진이나 오려 낸 대상 전체(투명 PNG)
 * @param at 그 그림이 대상 사진에서 차지하는 사각형(사진 대비 비율) — 대상 사진이면 WHOLE_PHOTO
 * @param w 대상 사진의 가로(픽셀)
 * @param h 대상 사진의 세로(픽셀)
 * @param rect 잘라 남길 사각형(사진 대비 비율)
 * @returns 붙일 그림(PNG data URL)과 그 픽셀 크기, 자리(rect)
 */
export async function cropCut(
  src: string,
  at: Rect,
  w: number,
  h: number,
  rect: Rect
): Promise<Cut> {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(rect.width * w));
  canvas.height = Math.max(1, Math.round(rect.height * h));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 를 쓸 수 없습니다");
  // 사진 좌표에서 사각형의 왼쪽 위를 원점으로 옮겨 그린다
  ctx.translate(-Math.round(rect.left * w), -Math.round(rect.top * h));
  ctx.drawImage(await loadImage(src), at.left * w, at.top * h, at.width * w, at.height * h);
  return {
    image: canvas.toDataURL("image/png"),
    width: canvas.width,
    height: canvas.height,
    box: rect,
  };
}

/**
 * 배경 사진에서 지운 자리를 흰색으로 칠하고, 그 위에 상자 테두리나 오려 낸 그림을 그려 PNG 로 만든다. 경계가
 * 있으면 그 안만 남기고, 경계가 사진 밖으로 나간 자리는 흰색으로 둔다. 긴 변은 MAX_SIDE 로 줄인다.
 * @param bgUrl 배경 사진 URL
 * @param bgW 배경의 원래 가로(픽셀)
 * @param bgH 배경의 원래 세로(픽셀)
 * @param mark 그릴 것 — box + tilt(빨간 테두리 상자와 그 기울기) 또는 image + rect + flip + tilt + blur + fade(오려 낸
 *   그림과 그 자리, 좌우를 뒤집을지, 시계 방향으로 기울일 각도, 흐리게 할 정도, 아래쪽 끝을 서서히 지우는 길이 — 뒤의
 *   둘은 그림 높이 대비 비율). 그릴 것이 없으면 null
 * @param erased 배경에서 지운 칠들
 * @param frame 남길 경계(배경 대비 비율, 사진 밖으로 나가도 된다) — null 이면 사진 전체
 * @returns 만든 PNG
 */
export async function composeImage(
  bgUrl: string,
  bgW: number,
  bgH: number,
  mark:
    | { box: Rect; tilt: number }
    | { image: string; rect: Rect; flip: boolean; tilt: number; blur: number; fade: number }
    | null,
  erased: Erased[],
  frame: Rect | null
): Promise<Blob> {
  const rect = frame ?? WHOLE_PHOTO;
  const scale = Math.min(1, MAX_SIDE / Math.max(rect.width * bgW, rect.height * bgH));
  // 배경 사진을 그리는 크기 — 아래의 자리 계산은 모두 이 크기의 사진 좌표로 한다
  const [w, h] = [Math.round(bgW * scale), Math.round(bgH * scale)];
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(rect.width * w));
  canvas.height = Math.max(1, Math.round(rect.height * h));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 를 쓸 수 없습니다");
  // 사진 밖으로 나간 자리는 지운 자리와 같은 색으로 두고, 경계의 왼쪽 위를 원점으로 옮겨 그린다
  ctx.fillStyle = ERASED_COLOR;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(-Math.round(rect.left * w), -Math.round(rect.top * h));
  ctx.drawImage(await loadImage(bgUrl), 0, 0, w, h);
  // 지운 자리 — 화면의 칠과 같게 끝이 둥근 선과 첫 점의 원(점 하나짜리 칠)으로 칠한다
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = ERASED_COLOR;
  ctx.lineCap = ctx.lineJoin = "round";
  for (const stroke of erased) {
    ctx.lineWidth = 2 * stroke.r * w;
    ctx.beginPath();
    ctx.arc(stroke.pts[0][0] * w, stroke.pts[0][1] * h, stroke.r * w, 0, 2 * Math.PI);
    ctx.fill();
    ctx.beginPath();
    for (const [x, y] of stroke.pts) ctx.lineTo(x * w, y * h);
    ctx.stroke();
  }
  ctx.restore();
  if (!mark) return toPng(canvas);
  if ("box" in mark) {
    const b = mark.box;
    ctx.strokeStyle = MARK_COLOR;
    ctx.lineWidth = Math.max(4, Math.max(canvas.width, canvas.height) * 0.006);
    ctx.translate((b.left + b.width / 2) * w, (b.top + b.height / 2) * h);
    ctx.rotate((mark.tilt * Math.PI) / 180);
    ctx.strokeRect((-b.width * w) / 2, (-b.height * h) / 2, b.width * w, b.height * h);
  } else {
    const r = mark.rect;
    const img = await loadImage(mark.image);
    const [rw, rh] = [r.width * w, r.height * h];
    // 그림 자리의 한가운데를 축으로 기울이고(뒤집은 뒤에 기울인 모습 — 화면의 겹친 그림과 같다) 그린다
    ctx.translate((r.left + r.width / 2) * w, (r.top + r.height / 2) * h);
    ctx.rotate((mark.tilt * Math.PI) / 180);
    if (mark.flip) ctx.scale(-1, 1);
    if (mark.blur) ctx.filter = `blur(${mark.blur * rh}px)`;
    let piece: CanvasImageSource = img;
    if (mark.fade) {
      // 아래쪽 끝을 서서히 투명하게 — 같은 크기로 따로 그린 뒤 아래로 갈수록 사라지는 그라디언트만큼만 남긴다
      const part = document.createElement("canvas");
      part.width = Math.max(1, Math.round(rw));
      part.height = Math.max(1, Math.round(rh));
      const pc = part.getContext("2d");
      if (!pc) throw new Error("canvas 를 쓸 수 없습니다");
      pc.drawImage(img, 0, 0, part.width, part.height);
      const gone = pc.createLinearGradient(0, part.height * (1 - mark.fade), 0, part.height);
      gone.addColorStop(0, "#000");
      gone.addColorStop(1, "transparent");
      pc.globalCompositeOperation = "destination-in";
      pc.fillStyle = gone;
      pc.fillRect(0, 0, part.width, part.height);
      piece = part;
    }
    ctx.drawImage(piece, -rw / 2, -rh / 2, rw, rh);
  }
  return toPng(canvas);
}
