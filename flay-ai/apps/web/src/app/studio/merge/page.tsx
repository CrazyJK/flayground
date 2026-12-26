"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import AppHeader from "../../_components/AppHeader";
import {
  EDIT_REDO_KEY,
  GALLERY_CHANNEL,
  type GalleryMessage,
  MERGE_REDO_KEY,
  notifyGallery,
  openGallery,
  POPUP_BLOCKED,
  REDO_MESSAGE,
  REDO_REPLY,
  type RedoMessage,
  type RedoReply,
  runEdit,
} from "../edit/editApi";
import type { StoredResult } from "../edit/Gallery";
import { ExtraFields } from "../edit/PromptFields";
import type { Extra } from "../edit/promptForm";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";
const KEPT_RESULTS = 20; // 화면에 남겨 두는 결과 수 — 넘으면 오래된 것부터 버린다
const MAX_SIDE = 2048; // 화면에서 그려 보내는 사진의 긴 변 상한(픽셀)
// 상자 표시 색 — 모델에 그려 보내는 표시와 화면 표시를 같은 색으로 맞추려고 토큰 색 대신 쓴다
const MARK_COLOR = "#ff0000";
// 흐리게 슬라이더 한 칸이 흐리게 하는 정도(오려 붙인 그림 높이 대비 비율) — 100 칸이면 높이의 1%
const SOFT_UNIT = 0.0001;
// 배경에 겹쳐 보이는 오려 낸 그림이 처음에 비치는 정도(%) — 배경이 비쳐 어울림을 보기 쉽게 화면에서만 옅게
// 보인다(보내는 그림은 불투명 그대로)
const SEE_THROUGH = 20;
// "글자 제거" 를 켜면 지시문에 붙이는 문장
const REMOVE_TEXT =
  "Remove all text, captions, logos and watermarks from the image, and fill those areas naturally with the surrounding background.";
// 오려 붙이기 지시문에 늘 넣는 문장 — 대상의 끊긴 곳(잘린 머리카락·몸)을 장면에 이어 그리게 한다
const EXTEND_CUT =
  "Where the subject is cut off or fades out, extend the hair and body naturally so they continue and blend into the scene, leaving no straight cut edge.";
// "머리 모양 맞추기" 를 켜면 지시문에 넣는 문장 — 대상의 머리카락과 배경에 있던 머리카락이 만나는 곳을 한 머리로 잇게 한다
const MATCH_HAIR =
  "Where the subject's hair meets hair already in the scene, blend them into one natural hairstyle with matching color, length and flow, leaving no visible seam.";
// 어느 방식의 지시문에나 늘 넣는 문장 — 배경의 모자이크와 그 둘레는 다시 그리지 않고 그대로 두게 한다
const KEEP_MOSAIC =
  "Where the scene has mosaic (pixelated) areas, leave those areas and their immediate surroundings exactly as they are: do not redraw, sharpen, smooth or remove them.";
// 배경 사진을 지운 것이 있으면 지시문에 붙이는 문장
const FILL_ERASED = "Fill the blank white areas naturally so they match the surrounding scene.";
// 지운 자리를 칠하는 색 — 화면의 칠과 모델에 보내는 그림을 같게 하려고 토큰 색 대신 쓴다(지시문의 "blank white")
const ERASED_COLOR = "#ffffff";
// 배경의 경계를 사진 밖으로 늘린 것이 있으면 지시문에 붙이는 문장
const FILL_MARGIN =
  "Extend the scene naturally into the blank white margins around the photo so the whole image looks like one continuous photo.";
const PAD_MAX = 0.5; // 배경의 경계를 사진 밖으로 늘릴 수 있는 한도(사진 가로·세로 대비 비율)
const EDGE_SNAP = 0.015; // 배경의 경계 변이 사진 가장자리에서 이 안(사진 대비 비율)이면 가장자리에 붙인다
const ZOOM_MAX = 8; // 지우개를 켠 동안 배경을 확대하는 한도(배)
const ZOOM_STEP = 1.2; // 휠 한 칸의 확대 배율
const POINT_HIT = 12; // 대상 사진의 점에서 이 픽셀 안을 누르면 그 점을 누른 것으로 본다
// 직전 선택(방식·모델·입력 칸·직접 고친 지시문·LoRA) — 다음에 화면을 열 때 되살린다
const STORAGE_KEY = "flayai-merge-state";
// 상자와 오려 붙인 그림의 모서리 손잡이 — 끌면 크기를 바꾼다. corner 는 세로(t·b) + 가로(l·r),
// at 은 놓는 자리, diag 는 그 모서리에서 보일 대각선 커서(CURSORS 의 순번)
const HANDLES = [
  { corner: "tl", at: "left-0 top-0 -translate-x-1/2 -translate-y-1/2", diag: 0 },
  { corner: "tr", at: "right-0 top-0 translate-x-1/2 -translate-y-1/2", diag: 1 },
  { corner: "bl", at: "left-0 bottom-0 -translate-x-1/2 translate-y-1/2", diag: 1 },
  { corner: "br", at: "right-0 bottom-0 translate-x-1/2 translate-y-1/2", diag: 0 },
];
const CURSORS = ["cursor-nwse-resize", "cursor-nesw-resize"];
const HANDLE = "absolute h-3 w-3 rounded-full border border-background bg-primary";
// 경계 사각형(대상 사진의 오려 낸 범위 · 배경 사진의 쓸 범위)의 네 변 가운데의 네모 손잡이 — 끌면 그 변을 옮긴다
const EDGES = [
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
// 위쪽 가운데의 손잡이 — 끌면 기울인다
const TURN_HANDLE =
  "absolute -top-6 left-1/2 h-3 w-3 -translate-x-1/2 cursor-grab rounded-full border border-primary bg-background";

/** 위치를 정하는 방식 — 지시문(글로) · 상자(배경 위에 그린 상자) · 오려 붙이기(오려 낸 대상을 배경에 놓음) */
type Mode = "text" | "box" | "paste";

/** 사진 위의 사각형 — 모두 그 사진 크기 대비 0~1 비율 */
type Rect = { left: number; top: number; width: number; height: number };
const WHOLE_PHOTO: Rect = { left: 0, top: 0, width: 1, height: 1 }; // 사진 전체
// 배경의 경계를 고치는 동안 보이는 범위 — 사진 둘레에 늘릴 수 있는 한도만큼 빈 자리를 둔다
const FRAME_ROOM: Rect = {
  left: -PAD_MAX,
  top: -PAD_MAX,
  width: 1 + 2 * PAD_MAX,
  height: 1 + 2 * PAD_MAX,
};
/**
 * 고를 수 있는 편집 모델 — ready 는 서버에 파일이 모두 있는지, multi 는 사진을 두 장 받는지,
 * lora 는 설정에 고정된 LoRA 파일(없으면 빈 문자열)
 */
type Model = {
  name: string;
  label: string;
  note: string;
  ready: boolean;
  multi: boolean;
  lora: string;
};

/**
 * 서버 LoRA 폴더에 있는 파일 하나 — tag 는 기능을 한 단어로 적은 이름(없으면 빈 문자열), note 는 용도,
 * models 는 쓸 수 있는 모델 이름(null = 가리지 않음), strength 는 붙일 때의 세기,
 * prompt 는 이 LoRA 를 켜면 지시문 끝에 붙일 문장(없으면 빈 문자열)
 */
type LoraFile = {
  name: string;
  tag: string;
  note: string;
  models: string[] | null;
  strength: number;
  prompt: string;
};

/**
 * 오려 낸 대상 — image 는 투명 PNG data URL, width·height 는 그 픽셀 크기, box 는 그 그림이 대상 사진에서
 * 차지하는 사각형(사진 대비 비율)
 */
type Cut = { image: string; width: number; height: number; box: Rect };

/**
 * 지시문을 조립할 입력 칸의 값 — 비어 있어도 된다. extra 는 한 문장씩 적는 추가 지시 칸들(켠 것만 지시문에 들어가고,
 * 꺼도 적은 내용은 남는다)
 */
type Fields = { subject: string; where: string; pose: string; extra: Extra[] };

/**
 * 오려 붙이기에서 오려 낼 범위 — "" 는 누른 대상 전체, 상반신(upper)·얼굴(face)은 서버가 얼굴을 기준으로
 * 그 아래를 잘라 내고, 얼굴만(oval)은 눈·코·입 둘레만 남긴다
 */
type Part = "" | "upper" | "face" | "oval";

/** 브라우저에 기억해 두는 직전 선택 — loras 는 모델 이름별로 켠 LoRA 파일 이름 */
type Saved = {
  mode: Mode;
  model: string;
  fields: Fields;
  custom: Partial<Record<Mode, string>>;
  loras: Record<string, string[]>;
  part: Part;
  noText: boolean;
  hair: boolean;
};

/** 경계 사각형의 변 */
type Side = (typeof EDGES)[number]["side"];

/** 배경 사진을 지운 칠 하나 — r 은 반지름(배경 가로 대비 비율), pts 는 지나간 점(배경 대비 비율) */
type Erased = { r: number; pts: [number, number][] };

/** 배경을 확대해 보는 상태 — z 는 배율, x·y 는 옮긴 거리(보이는 칸의 가로·세로 대비 비율, 0 이하) */
type View = { z: number; x: number; y: number };
const NO_ZOOM: View = { z: 1, x: 0, y: 0 };

/**
 * 실행할 때 서버에 함께 보내 결과의 만든 정보(`merge`)로 남기는 화면 상태 — 갤러리에서 다시 만들 때 이 화면을 그대로
 * 되살리는 데 쓴다. custom 은 그 방식에서 직접 고친 지시문(없으면 null), wholeBox 는 오려 낸 대상 전체(`whole`)가
 * 대상 사진에서 차지하는 자리(없으면 null). 나머지는 같은 이름의 화면 상태 그대로다. 비침·지우개 켬·굵기·확대·진행
 * 상태처럼 화면에서만 쓰는 것과 만든 정보에 따로 남는 모델·LoRA 는 담지 않는다.
 */
type MergeState = {
  mode: Mode;
  fields: Fields;
  custom: string | null;
  noText: boolean;
  hair: boolean;
  flip: boolean;
  frame: Rect | null;
  box: Rect | null;
  boxTilt: number;
  tgBox: Rect | null;
  tgTilt: number;
  erased: Erased[];
  points: [number, number][];
  part: Part;
  bounds: Rect | null;
  clear: boolean;
  wholeBox: Rect | null;
  place: { x: number; y: number };
  size: number;
  tilt: number;
  soft: number;
  fade: number;
};

/**
 * 갤러리에서 넘겨받은 결과(`GET /api/photo/edit/results` 의 항목 중 여기서 쓰는 것). merge 는 보낸 화면 상태에 서버가
 * 보관한 원본의 이름(bg·target·cut)과 올린 파일 이름(bg_name·target_name)을 더한 것으로, 예전에 만든 결과에는 없고
 * 모델에 보낸 두 그림(source·source2)만 있다
 */
type Redo = {
  model?: string;
  change?: string;
  keep?: string;
  loras?: { name: string; strength: number }[];
  source?: string;
  source_name?: string;
  source2?: string;
  source2_name?: string;
  merge?: MergeState & {
    bg?: string;
    bg_name?: string;
    target?: string;
    target_name?: string;
    cut?: string;
  };
};

/** 이번에 만든 결과 하나 */
type Result = {
  id: number;
  image: string;
  file: string; // 서버가 저장 폴더에 쓴 파일 이름
  width: number;
  height: number;
  seconds: number;
  model: string; // 모델 label
};

const MODES: { key: Mode; label: string; hint: string }[] = [
  {
    key: "text",
    label: "지시문",
    hint: "두 사진을 보내고, 넣을 위치와 포즈를 글로 적습니다.",
  },
  {
    key: "box",
    label: "상자",
    hint: "배경 사진 위에서 끌어 상자를 그리면 그 안에 넣습니다(모서리 점을 끌면 크기가 바뀌고, 위쪽 점이나 기울기 슬라이더로 기울이며, 다른 곳에서 끌면 새로 그립니다). 상자는 빨간 테두리로 배경에 그려 보냅니다.",
  },
  {
    key: "paste",
    label: "오려 붙이기",
    hint: "대상 사진에서 넣을 부분을 눌러 오려 내고, 배경 위에서 끌어 옮기고 크기를 맞춥니다. 모델은 경계·조명·그림자만 자연스럽게 다듬습니다. 오려 낼 때 켜져 있던 편집 엔진이 꺼지므로 첫 실행은 더 오래 걸립니다.",
  },
];

const PARTS: { key: Part; label: string }[] = [
  { key: "", label: "인물 전체" },
  { key: "upper", label: "상반신" },
  { key: "face", label: "얼굴" },
  { key: "oval", label: "얼굴만" },
];

// 입력 칸 — modes 는 그 칸을 보이는 방식. 추가 지시 칸들은 어느 방식에서나 그 아래에 따로 나온다
const FIELD_ITEMS: {
  key: "subject" | "where" | "pose";
  label: string;
  placeholder: string;
  modes: Mode[];
}[] = [
  {
    key: "subject",
    label: "넣을 대상",
    placeholder: "비우면 the person — 예: the dog",
    modes: ["text", "box"],
  },
  {
    key: "where",
    label: "위치",
    placeholder: "예: sitting on the bench on the left",
    modes: ["text"],
  },
  { key: "pose", label: "포즈", placeholder: "예: waving at the camera", modes: ["text", "box"] },
];

const SMALL_BUTTON =
  "rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform disabled:cursor-not-allowed disabled:opacity-40";
const FIELD =
  "rounded-full border border-border bg-card text-sm outline-none focus:border-primary disabled:opacity-40";
const PHOTO = "block max-w-full max-h-[60vh] landscape:lg:max-h-[calc(100vh-15rem)]";
// 배경 칸에서 작은 사진을 칸에 맞게 키울 때 쓰는 최대 높이 — PHOTO 의 max-h 와 같은 값이다
const PHOTO_MAX = "[--photo-max:60vh] landscape:lg:[--photo-max:calc(100vh-15rem)]";
// 사진 그림과 크기가 같은 래퍼 — 포인터 위치를 그림 대비 비율로 바꾸는 기준
const PHOTO_BOX =
  "relative inline-block max-w-full overflow-hidden rounded-[18px] border border-border bg-muted";
const EMPTY_SLOT =
  "flex min-h-48 items-center justify-center rounded-[18px] border border-dashed border-border bg-muted p-4 text-center text-xs text-muted-foreground";

/**
 * 값을 0~1 로 자른다.
 * @param v 값
 * @returns 0~1 의 값
 */
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * 값을 구간 안으로 자른다.
 * @param v 값
 * @param lo 구간의 아래 끝
 * @param hi 구간의 위 끝
 * @returns lo~hi 의 값
 */
const clampTo = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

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
function moveSide(b: Rect, side: Side, x: number, y: number, pad: number, snap: number): Rect {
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
const isWhole = (r: Rect) =>
  [r.left, r.top, r.width - 1, r.height - 1].every((v) => Math.abs(v) < 1e-6);

// 오려 붙인 그림의 가장 작은 크기(배경 높이 대비 높이) — 멀리 있는 작은 대상도 넣을 수 있게 2%
const SIZE_MIN = 0.02;

/**
 * 오려 붙인 그림의 크기(배경 높이 대비 높이)를 크기 슬라이더와 같은 범위로 자른다.
 * @param v 크기
 * @returns SIZE_MIN~1 의 크기
 */
const clampSize = (v: number) => Math.min(1, Math.max(SIZE_MIN, v));

/**
 * 확대한 배경을 옮긴 거리를 사진이 보이는 칸을 벗어나지 않는 범위로 맞춘다.
 * @param v 옮긴 거리(칸 크기 대비 비율)
 * @param z 배율
 * @returns 1 - z ~ 0 으로 자른 값
 */
const clampPan = (v: number, z: number) => Math.min(0, Math.max(1 - z, v));

/**
 * 포인터 위치를 이벤트를 건 요소(그림과 크기가 같은 래퍼) 대비 0~1 비율로 바꾼다.
 * @param e 마우스·포인터 이벤트
 * @returns [가로 비율, 세로 비율]
 */
function ratioOf(e: React.MouseEvent<HTMLElement>): [number, number] {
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
function turn(dx: number, dy: number, deg: number, aspect: number): [number, number] {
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
function spanRect(ax: number, ay: number, x: number, y: number, deg: number, aspect: number): Rect {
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
function oppositeCorner(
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
function angleTo(cx: number, cy: number, x: number, y: number, aspect: number): number {
  const deg = (Math.atan2((x - cx) * aspect, cy - y) * 180) / Math.PI;
  return Math.abs(deg) < 3 ? 0 : Math.round(deg);
}

/**
 * 상자의 손잡이를 그린다 — 네 모서리(끌면 크기)와 위쪽 가운데(끌면 기울기).
 * @param mirrored 사진을 좌우로 뒤집어 보이는 중인지 — 대각선 커서를 맞바꾼다
 * @returns 손잡이들
 */
const boxHandles = (mirrored: boolean) => (
  <>
    {HANDLES.map((h) => (
      <span
        key={h.corner}
        data-corner={h.corner}
        className={`pointer-events-auto ${HANDLE} ${h.at} ${CURSORS[mirrored ? 1 - h.diag : h.diag]}`}
      />
    ))}
    <span data-rotate title="끌어서 기울입니다" className={`pointer-events-auto ${TURN_HANDLE}`} />
  </>
);

/**
 * 방식과 입력 칸으로 모델에 넘길 영어 지시문을 조립한다.
 * @param mode 위치를 정하는 방식
 * @param f 입력 칸의 값
 * @param tilted 상자 방식에서 배경의 상자를 기울였는지 — 기울였으면 그 각도에 맞추라고 덧붙인다
 * @param hair 대상과 배경의 머리 모양을 자연스럽게 잇게 할지 — 켜면 머리 모양을 그대로 두라는 말을 빼고
 *   `MATCH_HAIR` 를 넣는다
 * @returns 지시문
 */
function buildPrompt(mode: Mode, f: Fields, tilted: boolean, hair: boolean): string {
  const subject = f.subject.trim();
  const where = f.where.trim();
  const pose = f.pose.trim();
  // 켠 추가 지시만 한 문장씩 잇는다 — 문장 부호 없이 끝나면 마침표를 붙여 다음 문장과 붙지 않게 한다
  const extra = f.extra
    .map((x) => (x.on ? x.value.trim() : ""))
    .filter(Boolean)
    .map((text) => ` ${/[.!?]$/.test(text) ? text : `${text}.`}`)
    .join("");
  if (mode === "paste") {
    return (
      "The subject in this photo was pasted in from another photo. Blend it naturally into the scene: " +
      "match the lighting direction, color tone, sharpness and grain of the background and add realistic " +
      "contact shadows. " +
      // 붙인 얼굴·몸과 배경에 있던 사람의 피부색이 달라 이어 붙인 티가 나지 않게 — 붙인 쪽은 그대로 두고(변형을
      // 줄인다) 배경에 있던 피부를 붙인 쪽 색에 맞춘다
      "The pasted subject's skin is the skin tone reference: do not change its color. Recolor the skin " +
      "that was already in the scene and now belongs to the same person, such as the neck, body and " +
      "hands, to that reference tone so the skin looks continuous, like one person. " +
      // 끊긴 곳은 늘 이어 그리게 하므로 머리 모양·배경은 "그대로" 라고 못 박지 않는다
      `Keep the subject's position, size, pose, face and clothing the same. ${EXTEND_CUT}` +
      (hair ? ` ${MATCH_HAIR}` : "") +
      ` Keep the rest of the background unchanged. ${KEEP_MOSAIC}` +
      // 얼굴을 지키라는 말을 끝에 한 번 더 — 앞의 긴 문장만으로는 얼굴이 바뀌는 일이 있어 짧게 따로 적는다
      " Keep her face." +
      extra
    );
  }
  const who = subject || "the person";
  const posed = pose ? ` Pose: ${pose}.` : "";
  // 넣을 대상을 적지 않으면 인물로 보고 얼굴·옷을 지키게 한다
  const keep = subject
    ? " Keep its shape, colors and details the same as in image 2."
    : ` Keep the person's face, ${hair ? "" : "hairstyle, "}body shape and clothing the same as in image 2.`;
  const scene =
    ` Keep the scene of image 1 unchanged. ${KEEP_MOSAIC} Match the lighting, color tone and perspective` +
    " of the scene and add natural shadows so it looks photographed there." +
    (hair ? ` ${MATCH_HAIR}` : "");
  if (mode === "box")
    return (
      `Place ${who} from image 2 into image 1, inside the red rectangle, scaled to fit it${
        tilted ? " and tilted to the same angle as the rectangle" : ""
      }.` +
      posed +
      " Remove the red rectangle completely from the result." +
      keep +
      scene +
      extra
    );
  return (
    `Place ${who} from image 2 into the scene of image 1.` +
    (where ? ` Position: ${where}.` : "") +
    posed +
    keep +
    scene +
    extra
  );
}

/**
 * 브라우저에 기억해 둔 직전 선택을 읽는다 — 항목마다 모양이 맞는 것만 쓰고 나머지는 기본값으로 둔다.
 * @returns 되살릴 선택. 저장된 것이 없거나 JSON 이 깨졌으면 null
 */
/**
 * 저장돼 있던 추가 지시를 칸들로 읽는다 — 칸이 하나였을 때 저장한 문자열은 켠 칸 하나로, 읽을 것이 없으면 끈 빈 칸 하나로.
 * 칸에 붙인 이름(label)은 함께 되살린다.
 * @param value 저장된 값(브라우저가 기억한 선택이나 결과의 만든 정보에서 꺼낸 것)
 */
function toExtras(value: unknown): Extra[] {
  const cells = (Array.isArray(value) ? value : [{ on: true, value }])
    .filter((x) => typeof x?.value === "string" && x.value)
    .map((x) => ({
      on: x.on === true,
      value: x.value as string,
      ...(typeof x.label === "string" && x.label ? { label: x.label } : {}),
    }));
  return cells.length ? cells : [{ on: false, value: "" }];
}

function readSaved(): Saved | null {
  let s: Record<string, unknown>;
  try {
    s = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null");
  } catch {
    return null;
  }
  if (!s || typeof s !== "object") return null;
  // 문자열 값만 꺼낼 수 있는 객체로 본다 — 객체가 아니면 빈 객체
  const obj = (v: unknown) =>
    (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const fields = obj(s.fields);
  const custom = obj(s.custom);
  return {
    mode: MODES.find((x) => x.key === s.mode)?.key ?? "text",
    model: typeof s.model === "string" ? s.model : "",
    fields: {
      ...(Object.fromEntries(
        FIELD_ITEMS.map((it) => [it.key, typeof fields[it.key] === "string" ? fields[it.key] : ""])
      ) as Omit<Fields, "extra">),
      extra: toExtras(fields.extra),
    },
    custom: Object.fromEntries(
      MODES.filter((x) => typeof custom[x.key] === "string").map((x) => [x.key, custom[x.key]])
    ),
    loras: Object.fromEntries(
      Object.entries(obj(s.loras)).filter(
        ([, v]) => Array.isArray(v) && v.every((n) => typeof n === "string")
      )
    ) as Record<string, string[]>,
    part: PARTS.find((x) => x.key === s.part)?.key ?? "",
    noText: s.noText === true,
    hair: s.hair === true,
  };
}

/**
 * 그림을 읽어 그릴 수 있는 상태로 만든다.
 * @param src 그림 URL
 * @returns 읽은 그림
 */
async function loadImage(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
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
async function cropImage(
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
async function cropCut(src: string, at: Rect, w: number, h: number, rect: Rect): Promise<Cut> {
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
async function composeImage(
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

/**
 * 사진 합성 — 배경 사진(1번)과 대상 사진(2번, 보통 인물)을 올려 편집 모델이 한 장으로 새로 그린다.
 * 위치는 세 방식 중 하나로 정한다: 지시문(글로), 상자(배경 위에 그린 상자를 빨간 테두리로 그려 보냄),
 * 오려 붙이기(대상을 오려 배경 위에 놓은 한 장을 보내고 모델은 자연스럽게 다듬기만 함).
 * 지시문은 입력 칸으로 화면이 영어로 조립해 보낸다. 결과는 서버가 저장 폴더에 자동 저장한다.
 */
export default function PhotoMergePage() {
  const [models, setModels] = useState<Model[] | null>(null);
  const [loraFiles, setLoraFiles] = useState<LoraFile[]>([]); // 서버 LoRA 폴더에 있는 파일
  const [model, setModel] = useState(""); // 고른 모델 이름 — 지금 방식에서 못 쓰면 쓸 수 있는 첫 모델을 쓴다
  // 모델 이름별로 켠 LoRA 파일 이름 — 이 화면에서만 고르고 지시 편집에서 붙여 둔 LoRA 와는 따로다
  const [loraPicks, setLoraPicks] = useState<Record<string, string[]>>({});
  // 브라우저에 기억해 둔 선택을 되살렸는지 — 되살리기 전에는 기본값으로 저장소를 덮어쓰지 않는다
  const [restored, setRestored] = useState(false);
  const [mode, setMode] = useState<Mode>("text");
  const [bgFile, setBgFile] = useState<File | null>(null);
  const [bgUrl, setBgUrl] = useState("");
  const [bgSize, setBgSize] = useState<[number, number] | null>(null); // 배경의 원래 크기 [가로, 세로]
  const [tgFile, setTgFile] = useState<File | null>(null);
  const [tgUrl, setTgUrl] = useState("");
  const [tgSize, setTgSize] = useState<[number, number] | null>(null); // 대상의 원래 크기 [가로, 세로]
  const [box, setBox] = useState<Rect | null>(null); // 상자 방식에서 그린 상자
  const [boxTilt, setBoxTilt] = useState(0); // 그 상자의 기울기(도, 시계 방향이 +)
  // 대상 사진에서 쓸 부분으로 그린 상자(지시문·상자 방식) — 없으면 사진 전체를 보낸다
  const [tgBox, setTgBox] = useState<Rect | null>(null);
  const [tgTilt, setTgTilt] = useState(0); // 그 상자의 기울기(도) — 이 각도로 잘라 바로 세워 보낸다
  const [erasing, setErasing] = useState(false); // 지우개를 켰는지 — 켠 동안 배경 위의 끌기는 지우기다
  const [erased, setErased] = useState<Erased[]>([]); // 배경 사진에서 지운 칠들
  const [brush, setBrush] = useState(5); // 지우개 굵기 — 지름이 배경 가로의 몇 % 인지
  const [hover, setHover] = useState<[number, number] | null>(null); // 지우개 포인터의 자리(배경 대비 비율)
  const [view, setView] = useState<View>(NO_ZOOM); // 지우개를 켠 동안 배경을 확대해 보는 상태
  // 배경 사진에서 합성에 쓸 경계(배경 대비 비율, 사진 밖으로 나가도 된다) — 없으면 사진 전체
  const [frame, setFrame] = useState<Rect | null>(null);
  const [framing, setFraming] = useState(false); // 경계를 고치는 중인지 — 켠 동안 배경 위의 끌기는 경계의 변만 옮긴다
  const [flip, setFlip] = useState(false); // 대상을 좌우로 뒤집어 쓸지 — 대상 사진도 뒤집어 보인다
  const [tilt, setTilt] = useState(0); // 오려 붙인 그림의 기울기(도, 시계 방향이 +)
  const [soft, setSoft] = useState(0); // 오려 붙인 그림을 흐리게 하는 정도(0~100 칸)
  const [seeThrough, setSeeThrough] = useState(SEE_THROUGH); // 겹친 그림이 화면에서 비치는 정도(%)
  const [fade, setFade] = useState(0); // 오려 붙인 그림의 아래쪽 끝을 서서히 지우는 길이(그림 높이 대비 %)
  // 대상 사진 위에 보이는 경계 사각형(사진 대비 비율) — 오려 낸 그림의 자리(cut.box)에서 시작해, 변을 끄는
  // 동안에는 끄는 대로 바뀌고 놓으면 그 사각형으로 붙일 그림을 다시 자른다(`cropToBounds`)
  const [bounds, setBounds] = useState<Rect | null>(null);
  // 오려 낼 범위로 자르기 전의 대상 전체(투명 PNG 와 그 자리) — 경계를 바꿀 때 투명 배경을 유지한 채 여기서 자른다
  const [whole, setWhole] = useState<{ image: string; box: Rect } | null>(null);
  // 경계를 바꿀 때 배경을 투명하게 둘지 — 끄면 사각형 안의 사진을 배경까지 그대로 쓴다
  const [clear, setClear] = useState(true);
  const [points, setPoints] = useState<[number, number][]>([]); // 오려 붙이기에서 대상 사진에 누른 점
  const [cut, setCut] = useState<Cut | null>(null); // 오려 낸 대상
  const [cutting, setCutting] = useState(false); // 오려 내는 요청이 도는 중인지
  const [part, setPart] = useState<Part>(""); // 오려 낼 범위(인물 전체·상반신·얼굴)
  const [noText, setNoText] = useState(false); // 글자 제거 문장을 지시문에 붙일지
  const [hair, setHair] = useState(false); // 대상과 배경의 머리 모양을 자연스럽게 잇게 할지
  const [place, setPlace] = useState({ x: 0.5, y: 0.6 }); // 오려 낸 그림의 중심(배경 대비 비율)
  const [size, setSize] = useState(0.6); // 오려 낸 그림의 높이(배경 높이 대비)
  const [fields, setFields] = useState<Fields>({
    subject: "",
    where: "",
    pose: "",
    extra: toExtras(null),
  });
  // 직접 고친 지시문 — 방식마다 따로 두고, 있으면 입력 칸으로 조립한 문장 대신 보낸다
  const [custom, setCustom] = useState<Partial<Record<Mode, string>>>({});
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState("");
  const [elapsed, setElapsed] = useState(0); // 실행한 뒤 지난 시간(초)
  const [preview, setPreview] = useState(""); // 그리는 도중의 모습 — 도는 동안만 있다
  const [error, setError] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [shownId, setShownId] = useState<number | null>(null);
  const [zoom, setZoom] = useState(false); // 보이는 결과를 화면 가득 크게 보는 중인지
  const router = useRouter();
  const aborter = useRef<AbortController | null>(null);
  const nextId = useRef(1);
  const cutReq = useRef(0); // 마지막 오려 내기 요청 번호 — 늦게 온 옛 응답은 버린다
  const bgBox = useRef<HTMLDivElement | null>(null); // 배경 사진과 크기가 같은 칸 — 포인터 자리의 기준
  const bgStage = useRef<HTMLDivElement | null>(null); // 배경에서 지금 보이는 범위(seen)를 담는 칸
  const skipClick = useRef(false); // 경계 사각형의 변을 끈 뒤에 오는 클릭은 점 찍기로 치지 않는다
  // 배경이나 대상 위에서 끄는 중인 것 — 상자(시작점), 오려 낸 그림 옮기기(포인터와 중심의 차이),
  // 오려 낸 그림 크기 바꾸기, 오려 낸 그림 기울이기, 대상 위 경계 사각형의 한 변 옮기기, 배경 지우기,
  // 확대한 배경 옮기기(누른 자리의 화면 좌표와 그때 옮겨져 있던 거리), 배경 경계의 한 변 옮기기
  const drag = useRef<
    | { kind: "box"; x: number; y: number }
    | { kind: "move"; dx: number; dy: number }
    | { kind: "resize" }
    | { kind: "rotate" }
    | { kind: "bound"; side: Side }
    | { kind: "erase" }
    | { kind: "pan"; px: number; py: number; x: number; y: number }
    | { kind: "frame"; side: Side }
    | null
  >(null);

  // 지금 방식에서 쓸 수 있는 모델 — 한 장만 받는 모델은 오려 붙이기에서만
  const usable = (m: Model) => m.ready && (mode === "paste" || m.multi);
  const picked = models?.find((m) => m.name === model && usable(m)) ?? models?.find(usable) ?? null;
  // 고른 모델에 붙일 수 있는 LoRA 파일 — 설정에 고정된 것과 다른 모델용은 뺀다
  const choosable = picked
    ? loraFiles.filter((f) => f.name !== picked.lora && (f.models?.includes(picked.name) ?? true))
    : [];
  const chosen = picked ? (loraPicks[picked.name] ?? []) : []; // 고른 모델에서 켠 LoRA 파일 이름
  // 사진의 가로 ÷ 세로 — 기운 상자를 계산할 때 쓴다(사진을 읽기 전에는 1)
  const bgAspect = bgSize ? bgSize[0] / bgSize[1] : 1;
  const tgAspect = tgSize ? tgSize[0] / tgSize[1] : 1;
  // 배경 칸에 보이는 범위(배경 대비 비율) — 평소에는 보낼 그림과 같은 경계 안, 경계를 고치는 동안에는 사진과 그 둘레
  const seen = framing ? FRAME_ROOM : (frame ?? WHOLE_PHOTO);
  // 경계가 사진 밖으로 나갔는지 — 나간 자리는 흰색으로 보내고 지시문에 이어 그리라는 문장을 붙인다
  const padded =
    !!frame &&
    (frame.left < -1e-6 ||
      frame.top < -1e-6 ||
      frame.left + frame.width > 1 + 1e-6 ||
      frame.top + frame.height > 1 + 1e-6);
  const edited = custom[mode] !== undefined; // 이 방식의 지시문을 직접 고쳤는지
  // 켠 LoRA 가 설정에 적어 둔 문장 — 입력 칸으로 조립한 지시문 끝에 붙인다
  const loraPrompt = choosable
    .filter((f) => f.prompt && chosen.includes(f.name))
    .map((f) => ` ${f.prompt}`)
    .join("");
  const prompt =
    custom[mode] ??
    buildPrompt(mode, fields, boxTilt !== 0, hair) +
      (noText ? ` ${REMOVE_TEXT}` : "") +
      (erased.length > 0 ? ` ${FILL_ERASED}` : "") +
      (padded ? ` ${FILL_MARGIN}` : "") +
      loraPrompt;
  const shown = results.find((r) => r.id === shownId) ?? null;
  // 오려 낸 그림이 배경 위에서 차지하는 사각형(비율) — 높이가 size, 가로는 두 그림의 비율로 맞춘다
  const cutRect: Rect | null =
    cut && bgSize
      ? (() => {
          const width = size * (cut.width / cut.height) * (bgSize[1] / bgSize[0]);
          return { left: place.x - width / 2, top: place.y - size / 2, width, height: size };
        })()
      : null;
  // 실행에 빠진 것 — 없으면 빈 문자열
  const missing = !bgFile
    ? "배경 사진을 올려 주세요"
    : !bgSize
      ? "배경 사진을 읽는 중입니다"
      : !picked
        ? "이 방식에서 쓸 수 있는 모델이 없습니다"
        : mode !== "paste" && !tgFile
          ? "대상 사진을 올려 주세요"
          : mode === "box" && !box
            ? "배경 사진 위에서 끌어 상자를 그려 주세요"
            : mode === "paste" && cutting
              ? "오려 내는 중입니다"
              : mode === "paste" && !cut
                ? "대상 사진에서 넣을 부분을 눌러 오려 내 주세요"
                : !prompt.trim()
                  ? "지시문을 적어 주세요"
                  : "";

  // 직전 선택을 되살리고(마운트 후 — SSR 하이드레이션 불일치 방지) 모델 목록을 가져온다. 갤러리에서 넘겨받은 결과가
  // 있으면 모델 목록을 받은 뒤 그 결과를 되살린다(기억한 선택보다 우선) — 새로 고침 때 다시 되살아나지 않게 읽자마자 지운다
  useEffect(() => {
    const redoText = window.sessionStorage.getItem(MERGE_REDO_KEY);
    window.sessionStorage.removeItem(MERGE_REDO_KEY);
    const saved = readSaved();
    if (saved) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMode(saved.mode);
      setModel(saved.model);
      setFields(saved.fields);
      setCustom(saved.custom);
      setLoraPicks(saved.loras);
      setPart(saved.part);
      setNoText(saved.noText);
      setHair(saved.hair);
    }
    setRestored(true);
    fetch(`${API_BASE}/api/photo/edit/models`)
      .then((r) => r.json())
      .then((j: { models: Model[]; lora_files: LoraFile[] }) => {
        setModels(j.models);
        setLoraFiles(j.lora_files);
        if (redoText) redoOnOpen(JSON.parse(redoText) as Redo, j.models, j.lora_files);
      })
      .catch(() => setError("모델 목록을 가져오지 못했습니다(API 서버 확인)"));
  }, []);

  // 선택이 바뀔 때마다 기억해 둔다 — 되살리기 전(첫 렌더의 기본값)은 저장하지 않는다
  useEffect(() => {
    if (!restored) return;
    const saved: Saved = {
      mode,
      model,
      fields,
      custom,
      loras: loraPicks,
      part,
      noText,
      hair,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  }, [restored, mode, model, fields, custom, loraPicks, part, noText, hair]);

  // 도는 동안 지난 시간을 1초마다 센다
  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(id);
  }, [running]);

  // 배경 위의 휠 — 지우개를 켠 동안에는 포인터 자리를 기준으로 확대·축소하고, 아니면 오려 붙인 그림 위에서
  // 그 크기를 바꾼다. React 의 wheel 은 passive 라 화면 스크롤을 막지 못해 직접 건다. 배경을 나중에 올려
  // 래퍼가 새로 생길 때도 걸리게 bgUrl 을 함께 본다.
  useEffect(() => {
    const el = bgStage.current;
    const holder = el?.parentElement; // 확대해도 크기가 그대로인 바깥 칸
    if (!el || !holder || running || !(erasing || (mode === "paste" && cut))) return;
    const onWheel = (e: WheelEvent) => {
      if (erasing) {
        e.preventDefault();
        // 포인터 아래의 사진 자리가 확대한 뒤에도 포인터 아래에 오도록 옮긴 거리를 다시 잡는다
        const r = holder.getBoundingClientRect();
        const [u, v] = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
        setView((now) => {
          const z = Math.min(
            ZOOM_MAX,
            Math.max(1, now.z * (e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP))
          );
          const k = z / now.z;
          return { z, x: clampPan(u - (u - now.x) * k, z), y: clampPan(v - (v - now.y) * k, z) };
        });
        return;
      }
      if (!(e.target as HTMLElement).closest("[data-cut]")) return;
      e.preventDefault();
      setSize((v) => clampSize(v * (e.deltaY < 0 ? 1.05 : 1 / 1.05)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [mode, cut, bgUrl, running, erasing]);

  // 크게 보기는 Esc 로 닫는다
  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoom(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom]);

  /**
   * 배경 사진을 바꾼다 — 그려 둔 상자와 지운 칠, 경계는 비우고 확대도 푼다.
   * @param f 새 사진(없거나 그림이 아니면 그대로 둔다)
   */
  function pickBackground(f: File | null | undefined) {
    if (!f || !f.type.startsWith("image/")) return;
    if (bgUrl) URL.revokeObjectURL(bgUrl);
    setBgUrl(URL.createObjectURL(f));
    setBgFile(f);
    setBgSize(null);
    setBox(null);
    setErased([]);
    setFrame(null);
    setView(NO_ZOOM);
    setError("");
  }

  /**
   * 배경 위의 포인터 위치를 배경 사진 대비 비율로 바꾼다 — 보이는 범위(seen) 밖으로는 나가지 않는다.
   * @param e 배경 칸의 마우스·포인터 이벤트
   * @returns [가로 비율, 세로 비율] — 경계를 사진 밖으로 늘렸으면 0~1 을 벗어날 수 있다
   */
  function bgRatio(e: React.MouseEvent<HTMLElement>): [number, number] {
    const r = bgBox.current?.getBoundingClientRect();
    if (!r) return [0, 0];
    return [
      clampTo((e.clientX - r.left) / r.width, seen.left, seen.left + seen.width),
      clampTo((e.clientY - r.top) / r.height, seen.top, seen.top + seen.height),
    ];
  }

  /**
   * 대상 사진을 바꾼다 — 그려 둔 상자, 좌우 반전, 누른 점과 오려 낸 그림은 비운다.
   * @param f 새 사진(없거나 그림이 아니면 그대로 둔다)
   */
  function pickTarget(f: File | null | undefined) {
    if (!f || !f.type.startsWith("image/")) return;
    if (tgUrl) URL.revokeObjectURL(tgUrl);
    setTgUrl(URL.createObjectURL(f));
    setTgFile(f);
    setTgSize(null);
    setTgBox(null);
    setFlip(false);
    setTilt(0);
    setSoft(0);
    setFade(0);
    clearCut();
    setError("");
  }

  /**
   * 대상 사진 위의 포인터 위치를 원래 사진 대비 비율로 바꾼다 — 좌우를 뒤집어 보이는 중이면 되돌린다.
   * @param e 대상 사진 래퍼의 마우스·포인터 이벤트
   * @returns [가로 비율, 세로 비율]
   */
  function tgRatio(e: React.MouseEvent<HTMLElement>): [number, number] {
    const [x, y] = ratioOf(e);
    return [flip ? 1 - x : x, y];
  }

  /** 오려 붙이기의 점과 오려 낸 그림을 비운다 — 도는 오려 내기 요청의 응답은 버린다. */
  function clearCut() {
    cutReq.current++;
    setPoints([]);
    setCut(null);
    setBounds(null);
    setWhole(null);
    setCutting(false);
  }

  /**
   * 오려 붙이기에서 대상 사진을 누른 자리를 점으로 더하거나, 이미 있는 점을 눌렀으면 그 점을 빼고,
   * 남은 점으로 대상을 다시 오려 낸다(점이 남지 않으면 오려 낸 그림을 비운다).
   * @param e 대상 사진 래퍼의 클릭 이벤트
   */
  async function togglePoint(e: React.MouseEvent<HTMLDivElement>) {
    if (mode !== "paste" || !tgFile || running || skipClick.current) return;
    const [x, y] = tgRatio(e);
    const r = e.currentTarget.getBoundingClientRect();
    const hit = points.findIndex(
      ([px, py]) => Math.hypot((px - x) * r.width, (py - y) * r.height) <= POINT_HIT
    );
    const next: [number, number][] =
      hit < 0 ? [...points, [x, y]] : points.filter((_, i) => i !== hit);
    if (next.length === 0) {
      clearCut();
      return;
    }
    setPoints(next);
    await cutOut(tgFile, next, part);
  }

  /**
   * 대상 사진에서 누른 점들로 고른 대상을 오려 낸다 — 늦게 온 옛 응답은 버리고, 실패하면 오류 문구를 보인다.
   * @param file 대상 사진
   * @param pts 누른 점(사진 대비 비율) 목록 — 비어 있지 않다
   * @param range 오려 낼 범위("" 면 보내지 않아 누른 대상 전체)
   */
  async function cutOut(file: File, pts: [number, number][], range: Part) {
    const req = ++cutReq.current;
    setCutting(true);
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("points", JSON.stringify(pts));
      if (range) form.append("part", range);
      const res = await fetch(`${API_BASE}/api/photo/cutout`, { method: "POST", body: form });
      const body = (await res.json().catch(() => null)) as {
        image?: string;
        box?: [number, number, number, number];
        width?: number;
        height?: number;
        whole?: { image: string; box: [number, number, number, number] } | null;
        detail?: unknown;
      } | null;
      if (!res.ok || !body?.image || !body.box || !body.width || !body.height)
        throw new Error(typeof body?.detail === "string" ? body.detail : `HTTP ${res.status}`);
      // 겹쳐 그릴 비율을 맞추려고 오려 낸 PNG 의 픽셀 크기를 읽는다
      const img = new Image();
      img.src = body.image;
      await img.decode();
      if (req !== cutReq.current) return;
      // 오려 낸 그림이 대상 사진에서 차지하는 자리(비율) — 대상 위에 경계 사각형으로 보인다
      const { width: tw, height: th } = body;
      const rectOf = ([x, y, w, h]: number[]): Rect => ({
        left: x / tw,
        top: y / th,
        width: w / tw,
        height: h / th,
      });
      const box = rectOf(body.box);
      // 범위를 주지 않았으면 오려 낸 그림이 곧 대상 전체다
      setWhole(
        body.whole
          ? { image: body.whole.image, box: rectOf(body.whole.box) }
          : { image: body.image, box }
      );
      setCut({ image: body.image, width: img.naturalWidth, height: img.naturalHeight, box });
      setBounds(box);
    } catch (err) {
      if (req === cutReq.current)
        setError(`오려 내지 못했습니다: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (req === cutReq.current) setCutting(false);
    }
  }

  /**
   * 경계 사각형대로 붙일 그림을 다시 자른다(서버를 부르지 않는다) — 배경을 투명하게 두면 처음 오려 낼 때 받아 둔
   * 대상 전체(`whole`)에서 그 사각형 안만 남기고(윤곽 밖은 투명), 아니면 대상 사진의 그 사각형 안을 배경까지 그대로
   * 쓴다. 배경 위에서 이미 맞춰 둔 것이 흐트러지지 않게, 대상의 같은 곳이 같은 크기로 같은 자리에 오도록 그림의
   * 높이와 중심도 옮긴다.
   * @param rect 경계 사각형(사진 대비 비율)
   * @param transparent 배경을 투명하게 둘지
   */
  async function cropToBounds(rect: Rect, transparent: boolean) {
    if (!tgUrl || !tgSize || !cut || !whole) return;
    const req = ++cutReq.current; // 아직 오지 않은 오려 내기 응답은 버린다
    setCutting(false);
    const [w, h] = tgSize;
    const made = transparent
      ? await cropCut(whole.image, whole.box, w, h, rect)
      : await cropCut(tgUrl, WHOLE_PHOTO, w, h, rect);
    if (req !== cutReq.current) return;
    // 중심이 옮겨 간 만큼을 뒤집기·기울기에 맞춰 돌려 더한다
    const per = size / cut.box.height; // 대상 사진 높이 1 이 배경 높이의 몇 배로 놓였는지
    const [mx, my] = turn(
      ((flip ? -1 : 1) *
        (rect.left + rect.width / 2 - cut.box.left - cut.box.width / 2) *
        per *
        tgAspect) /
        bgAspect,
      (rect.top + rect.height / 2 - cut.box.top - cut.box.height / 2) * per,
      tilt,
      bgAspect
    );
    setSize(clampSize(per * rect.height));
    setPlace((at) => ({ x: clamp01(at.x + mx), y: clamp01(at.y + my) }));
    setCut(made);
  }

  /**
   * 갤러리의 "사진 합성에서 다시 만들기"로 넘겨받은 결과를 이 화면에 되살린다. 화면 상태(merge)가 있으면 배경·대상
   * 원본을 사진을 고른 것과 같은 길(`pickBackground`·`pickTarget`)로 올린 뒤 — 그때 비우는 상자·점·지운 칠 등을
   * 그다음에 채운다 — 저장된 상태를 채우고, 오려 붙이기의 붙일 그림은 받아 둔 대상 전체에서 저장된 경계 사각형으로
   * 화면에서 다시 자른다(서버의 오려 내기는 부르지 않고, 자리·크기는 저장된 그대로). 화면 상태가 없는 예전 결과는
   * 모델에 보낸 두 그림을 배경·대상으로 올리고 지시문 방식의 직접 고친 지시문에 그때의 지시문을 넣는다.
   * 모델은 지금 설정에 있으면 고르고, LoRA 는 그 모델에 붙일 수 있는 파일만 켠다. 받지 못한 사진과 쓸 수 없는 모델은
   * 오류 자리에 알린다. 브라우저가 기억한 선택을 되살린 뒤에 불리므로 그보다 우선한다.
   * @param item 넘겨받은 결과
   * @param list 지금 설정의 모델 목록
   * @param files 서버 LoRA 폴더에 있는 파일
   */
  async function restoreRedo(item: Redo, list: Model[], files: LoraFile[]) {
    const notes: string[] = []; // 다 되살리지 못한 것 — 끝에 오류 자리에 알린다
    const m = item.merge;
    // 서버가 보관한 사진 하나를 받아 올린 파일 이름의 File 로 — 못 받으면 알릴 말을 남기고 null
    const fetchSource = async (
      name: string | undefined,
      fileName: string | undefined,
      what: string
    ) => {
      if (!name) return null;
      try {
        const res = await fetch(`${API_BASE}/api/photo/edit/sources/${encodeURIComponent(name)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        return new File([blob], fileName ?? name, { type: blob.type });
      } catch (e) {
        notes.push(`${what}을 받지 못했습니다(${e instanceof Error ? e.message : String(e)})`);
        return null;
      }
    };
    const [bg, tg, wholeFile] = await Promise.all([
      m
        ? fetchSource(m.bg, m.bg_name, "배경 사진")
        : fetchSource(item.source, item.source_name, "배경 사진"),
      m
        ? fetchSource(m.target, m.target_name, "대상 사진")
        : fetchSource(item.source2, item.source2_name, "대상 사진"),
      fetchSource(m?.cut, undefined, "오려 낸 그림"),
    ]);
    const mode = m?.mode ?? "text";

    // 오려 낸 대상 전체와 저장된 경계 사각형으로 붙일 그림을 다시 만든다 — 배경 투명이면 대상 전체에서, 아니면 대상
    // 사진에서 자른다(cropToBounds 와 같은 자르기)
    let rebuilt: { whole: { image: string; box: Rect }; cut: Cut } | null = null;
    if (m && tg && wholeFile && m.wholeBox && m.bounds) {
      const whole = { image: URL.createObjectURL(wholeFile), box: m.wholeBox };
      const tgObject = URL.createObjectURL(tg);
      try {
        const img = await loadImage(tgObject);
        const [w, h] = [img.naturalWidth, img.naturalHeight];
        const made = m.clear
          ? await cropCut(whole.image, whole.box, w, h, m.bounds)
          : await cropCut(tgObject, WHOLE_PHOTO, w, h, m.bounds);
        rebuilt = { whole, cut: made };
      } finally {
        URL.revokeObjectURL(tgObject);
      }
    } else if (mode === "paste" && tg)
      notes.push("오려 낸 그림이 없어 대상 사진에서 다시 오려 내야 합니다");

    // 사진을 올린다 — 고를 때 비우는 상태가 있어 저장된 상태는 그다음에 채운다
    if (bg) pickBackground(bg);
    if (tg) pickTarget(tg);
    setMode(mode);
    if (m) {
      setFields({ ...m.fields, extra: toExtras(m.fields.extra) });
      setCustom((c) => ({ ...c, [mode]: m.custom ?? undefined }));
      setNoText(m.noText);
      setHair(m.hair === true); // 이 항목이 생기기 전에 만든 결과에는 없다
      setFlip(m.flip);
      setFrame(m.frame ?? null); // 이 항목이 생기기 전에 만든 결과에는 없다
      setBox(m.box);
      setBoxTilt(m.boxTilt);
      setTgBox(m.tgBox);
      setTgTilt(m.tgTilt);
      setErased(m.erased);
      setPoints(m.points);
      setPart(m.part);
      setClear(m.clear);
      setPlace(m.place);
      setSize(m.size);
      setTilt(m.tilt);
      setSoft(m.soft);
      setFade(m.fade);
      if (rebuilt) {
        setWhole(rebuilt.whole);
        setCut(rebuilt.cut);
        setBounds(m.bounds);
      }
    } else {
      const text = [item.change, item.keep].filter(Boolean).join("\n");
      setCustom((c) => ({ ...c, text }));
    }

    // 모델과 그 모델에서 켤 LoRA — 고를 수 있는 것은 화면의 기존 거르기(usable·choosable)와 같게 따진다
    const model = list.find((x) => x.name === item.model);
    if (!model) notes.push(`이 결과를 만든 모델이 지금 설정에 없습니다: ${item.model}`);
    else {
      if (!(model.ready && (mode === "paste" || model.multi)))
        notes.push(`이 결과를 만든 모델(${model.name})은 지금 이 방식에서 쓸 수 없습니다`);
      setModel(model.name);
      const names = (item.loras ?? [])
        .map((l) => l.name)
        .filter((name) =>
          files.some(
            (f) =>
              f.name === name && f.name !== model.lora && (f.models?.includes(model.name) ?? true)
          )
        );
      setLoraPicks((picks) => ({ ...picks, [model.name]: names }));
    }
    setError(notes.join(" · "));
  }

  /**
   * 결과를 되살리다 실패하면 오류 자리에 알린다.
   * @param item 넘겨받은 결과
   * @param list 지금 설정의 모델 목록
   * @param files 서버 LoRA 폴더에 있는 파일
   */
  function restore(item: Redo, list: Model[], files: LoraFile[]) {
    restoreRedo(item, list, files).catch((e) =>
      setError(`결과를 되살리지 못했습니다: ${e instanceof Error ? e.message : String(e)}`)
    );
  }
  // 지시 편집 화면에서 넘겨받은 결과를 화면이 뜰 때 되살린다
  const redoOnOpen = useEffectEvent(restore);

  // 다른 창(갤러리·다른 탭)이 알린 지우기를 이 화면의 결과에 반영한다 — 새 결과·favorite 알림은 넘긴다
  const onGalleryMessage = useEffectEvent((msg: GalleryMessage) => {
    if (msg.type !== "deleted") return;
    const rest = results.filter((x) => x.file !== msg.file);
    if (rest.length === results.length) return;
    setResults(rest);
    if (shown?.file === msg.file) setShownId(rest[rest.length - 1]?.id ?? null);
  });

  // 갤러리 창의 다시 만들기 — 받았다고 답하고 이 창을 앞으로 가져와 채운다
  const onRedoMessage = useEffectEvent((e: MessageEvent<RedoMessage>) => {
    const reply: RedoReply = {
      type: REDO_REPLY,
      note: running ? "사진 합성이 도는 중이라 다시 만들기를 하지 않았습니다" : "",
    };
    (e.source as Window | null)?.postMessage(reply, e.origin);
    if (running) return;
    window.focus();
    redo(e.data.item);
  });

  useEffect(() => {
    const channel = new BroadcastChannel(GALLERY_CHANNEL);
    channel.onmessage = (e: MessageEvent<GalleryMessage>) => onGalleryMessage(e.data);
    const onMessage = (e: MessageEvent<RedoMessage>) => {
      if (e.origin === window.location.origin && e.data?.type === REDO_MESSAGE) onRedoMessage(e);
    };
    window.addEventListener("message", onMessage);
    return () => {
      channel.close();
      window.removeEventListener("message", onMessage);
    };
  }, []);

  /**
   * 갤러리에서 고른 결과를 다시 만든다 — 사진 합성으로 만든 결과(merge 나 source2 가 있다)는 이 화면에 되살리고,
   * 지시 편집으로 만든 결과는 그 항목을 sessionStorage 에 담아 지시 편집 화면으로 옮겨 간다. 올려 둔 사진이 있어도
   * 묻지 않는다(갤러리 창이 앞에 있는 동안에는 브라우저가 이 창의 확인 창을 띄우지 않고 거절로 처리한다).
   * @param item 갤러리에서 고른 결과(만든 정보가 있는 것)
   */
  function redo(item: StoredResult) {
    if (running) return;
    if (item.merge || item.source2) restore(item as Redo, models ?? [], loraFiles);
    else {
      window.sessionStorage.setItem(EDIT_REDO_KEY, JSON.stringify(item));
      router.push("/studio/edit");
    }
  }

  /**
   * 배경 위에서 누르기 시작 — 상자 방식은 새 상자(모서리 손잡이를 눌렀으면 그 상자의 크기 바꾸기, 위쪽
   * 손잡이를 눌렀으면 기울이기)를, 오려 붙이기는 그림의 모서리 손잡이를 눌렀을 때
   * 크기 바꾸기를, 위쪽 손잡이를 눌렀을 때 기울이기를, 그림 위를 눌렀을 때 옮기기를 시작한다. 지우개를 켠
   * 동안에는 그보다 먼저 왼쪽 버튼은 새 칠을, 오른쪽 버튼은 확대한 배경 옮기기를 시작한다. 경계를 고치는
   * 동안에는 경계의 변 손잡이를 눌렀을 때만 그 변을 끈다.
   * @param e 배경 칸의 포인터 이벤트
   */
  function onBgPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (running || (e.button !== 0 && !(erasing && e.button === 2 && view.z > 1))) return;
    const [x, y] = bgRatio(e);
    const target = e.target as HTMLElement;
    if (framing) {
      const side = target.dataset.frame as Side | undefined;
      if (!side) return;
      drag.current = { kind: "frame", side };
    } else if (erasing && e.button === 2) {
      drag.current = { kind: "pan", px: e.clientX, py: e.clientY, x: view.x, y: view.y };
    } else if (erasing) {
      // 누르기만 해도 그 자리가 지워진다
      drag.current = { kind: "erase" };
      setErased((list) => [...list, { r: brush / 200, pts: [[x, y]] }]);
    } else if (mode === "box" && box && target.dataset.rotate) {
      drag.current = { kind: "rotate" };
    } else if (mode === "box") {
      // 모서리 손잡이를 잡았으면 맞은편 모서리를 고정한 채 그 상자를 고치고, 아니면 바로 선 새 상자를 그린다
      const fixed = oppositeCorner(e, box, boxTilt, bgAspect);
      drag.current = { kind: "box", x: fixed?.[0] ?? x, y: fixed?.[1] ?? y };
      if (!fixed) {
        setBox({ left: x, top: y, width: 0, height: 0 });
        setBoxTilt(0);
      }
    } else if (mode === "paste" && cutRect && target.dataset.handle) {
      drag.current = { kind: "resize" };
    } else if (mode === "paste" && cutRect && target.dataset.rotate) {
      drag.current = { kind: "rotate" };
    } else if (mode === "paste" && cutRect && target.closest("[data-cut]")) {
      drag.current = { kind: "move", dx: x - place.x, dy: y - place.y };
    } else return;
    // 끌다가 래퍼 밖으로 나가도 이어지게 포인터를 붙잡는다
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  /**
   * 배경 위에서 움직이는 중 — 지우개를 켰으면 포인터 자리의 원을 따라 옮기고, 끄는 중이면 상자를 넓히거나
   * 오려 낸 그림을 옮기거나 그 크기·기울기를 바꾸거나, 배경을 지우거나, 확대한 배경을 옮기거나, 경계의 변을
   * 옮긴다.
   * @param e 배경 칸의 포인터 이벤트
   */
  function onBgPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const [x, y] = bgRatio(e);
    if (erasing) setHover([x, y]);
    const d = drag.current;
    if (!d) return;
    if (d.kind === "erase")
      // 마지막 칠에 점을 잇는다 — 제자리 움직임은 넘긴다
      setErased((list) => {
        const last = list[list.length - 1];
        const tip = last?.pts[last.pts.length - 1];
        if (!last || (tip[0] === x && tip[1] === y)) return list;
        return [...list.slice(0, -1), { ...last, pts: [...last.pts, [x, y]] }];
      });
    else if (d.kind === "frame")
      // 잡은 변만 포인터 자리로 옮긴다 — 사진 밖으로는 PAD_MAX 까지, 사진 가장자리 가까이에서는 가장자리에 붙는다
      setFrame((f) => moveSide(f ?? WHOLE_PHOTO, d.side, x, y, PAD_MAX, EDGE_SNAP));
    else if (d.kind === "pan") {
      // 포인터가 움직인 만큼(바깥 칸 크기 대비) 옮긴다
      const frame = e.currentTarget.parentElement?.getBoundingClientRect();
      if (frame)
        setView((now) => ({
          z: now.z,
          x: clampPan(d.x + (e.clientX - d.px) / frame.width, now.z),
          y: clampPan(d.y + (e.clientY - d.py) / frame.height, now.z),
        }));
    } else if (d.kind === "box") setBox(spanRect(d.x, d.y, x, y, boxTilt, bgAspect));
    else if (d.kind === "move")
      // 그림의 중심은 보이는 범위 안에 둔다
      setPlace({
        x: clampTo(x - d.dx, seen.left, seen.left + seen.width),
        y: clampTo(y - d.dy, seen.top, seen.top + seen.height),
      });
    else if (d.kind === "resize" && cut && bgSize) {
      // 중심은 그대로 두고, 중심에서 포인터까지의 거리(배경 높이 대비)를 그림 대각선의 절반으로 삼아 높이를
      // 정한다 — 그림을 기울여도 같다
      const reach = Math.hypot((x - place.x) * (bgSize[0] / bgSize[1]), y - place.y);
      setSize(clampSize((2 * reach) / Math.hypot(cut.width / cut.height, 1)));
    } else if (d.kind === "rotate" && mode === "box" && box) {
      setBoxTilt(angleTo(box.left + box.width / 2, box.top + box.height / 2, x, y, bgAspect));
    } else if (d.kind === "rotate") {
      setTilt(angleTo(place.x, place.y, x, y, bgAspect));
    }
  }

  /** 끌기를 마친다 — 너무 작은 상자(그냥 누른 것)는 지우고, 사진 전체로 돌아온 경계는 없는 것으로 한다. */
  function onBgPointerUp() {
    if (drag.current?.kind === "box")
      setBox((b) => (b && b.width > 0.01 && b.height > 0.01 ? b : null));
    else if (drag.current?.kind === "frame") setFrame((f) => (f && isWhole(f) ? null : f));
    drag.current = null;
  }

  /**
   * 대상 위에서 누르기 시작 — 오려 붙이기에서는 경계 사각형의 변을 잡았을 때만 그 변을 끌고, 지시문·상자
   * 방식에서는 쓸 부분의 상자를 새로 그리거나, 모서리 손잡이를
   * 눌렀으면 그 상자의 크기를, 위쪽 손잡이를 눌렀으면 기울기를 바꾼다.
   * @param e 대상 래퍼의 포인터 이벤트
   */
  function onTgPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    // 오려 붙이기에서는 경계 사각형의 변만 끈다(그 밖은 눌러서 점을 찍는다)
    const side = (e.target as HTMLElement).dataset.bound as Side | undefined;
    skipClick.current = mode === "paste" && !!side;
    if (running || e.button !== 0 || (mode === "paste" && !side)) return;
    const [x, y] = tgRatio(e);
    if (mode === "paste" && side) drag.current = { kind: "bound", side };
    else if (tgBox && (e.target as HTMLElement).dataset.rotate) drag.current = { kind: "rotate" };
    else {
      const fixed = oppositeCorner(e, tgBox, tgTilt, tgAspect);
      drag.current = { kind: "box", x: fixed?.[0] ?? x, y: fixed?.[1] ?? y };
      if (!fixed) {
        setTgBox({ left: x, top: y, width: 0, height: 0 });
        setTgTilt(0);
      }
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  /**
   * 대상 위에서 끄는 중 — 경계 사각형의 변을 옮기거나, 상자를 넓히거나 기울인다.
   * @param e 대상 래퍼의 포인터 이벤트
   */
  function onTgPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    const [x, y] = tgRatio(e);
    if (d.kind === "bound") {
      // 잡은 변만 포인터 자리로 옮긴다 — 사진 안에서, 맞은편 변과 BOUND_MIN 은 떨어지게
      const { side } = d;
      setBounds((b) => b && moveSide(b, side, x, y, 0, 0));
    } else if (d.kind === "box") setTgBox(spanRect(d.x, d.y, x, y, tgTilt, tgAspect));
    else if (d.kind === "rotate" && tgBox)
      setTgTilt(
        angleTo(tgBox.left + tgBox.width / 2, tgBox.top + tgBox.height / 2, x, y, tgAspect)
      );
  }

  /**
   * 대상 위의 끌기를 마친다 — 경계 사각형의 변을 끌었으면 그 사각형으로 붙일 그림을 다시 자르고,
   * 상자를 그렸으면 너무 작은 상자(그냥 누른 것)는 지워 사진 전체를 쓰게 한다.
   */
  function onTgPointerUp() {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === "bound") {
      if (bounds) void cropToBounds(bounds, clear);
    } else if (d) setTgBox((b) => (b && b.width > 0.01 && b.height > 0.01 ? b : null));
  }

  /**
   * 결과 하나를 지운다 — 저장 폴더의 파일도 함께 지운다(되돌릴 수 없다).
   * @param r 지울 결과
   */
  async function remove(r: Result) {
    try {
      const url = `${API_BASE}/api/photo/edit/results/${encodeURIComponent(r.file)}`;
      const res = await fetch(url, { method: "DELETE" });
      // 404 = 파일이 이미 없다 — 화면에서만 뺀다
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      setError(`지우지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    const rest = results.filter((x) => x.id !== r.id);
    setResults(rest);
    if (shownId === r.id) setShownId(rest[rest.length - 1]?.id ?? null);
    notifyGallery({ type: "deleted", file: r.file });
  }

  /** 방식에 맞게 보낼 사진을 만들어 편집을 돌리고, 진행과 결과를 화면에 반영한다. */
  async function run() {
    const m = picked;
    if (missing || running || !bgFile || !bgSize || !m) return;
    const controller = new AbortController();
    aborter.current = controller;
    setError("");
    setElapsed(0);
    setPreview("");
    setStage("요청하는 중");
    setRunning(true);
    try {
      // 상자·오려 붙이기와 배경을 지웠거나 경계를 둔 경우는 화면에서 배경 위에 그린 한 장을 첫째 사진으로 보낸다
      const mark =
        mode === "box" && box
          ? { box, tilt: boxTilt }
          : mode === "paste" && cut && cutRect
            ? {
                image: cut.image,
                rect: cutRect,
                flip,
                tilt,
                blur: soft * SOFT_UNIT,
                fade: fade / 100,
              }
            : null;
      const main: Blob =
        mark || erased.length > 0 || frame
          ? await composeImage(bgUrl, bgSize[0], bgSize[1], mark, erased, frame)
          : bgFile;
      const form = new FormData();
      form.append("file", main, bgFile.name);
      // 대상에 상자를 그렸거나 좌우를 뒤집었으면 그렇게 만든 그림을 둘째 사진으로 보낸다
      if (mode !== "paste" && tgFile)
        form.append(
          "file2",
          (tgBox || flip) && tgSize
            ? await cropImage(tgUrl, tgSize[0], tgSize[1], tgBox, flip, tgBox ? tgTilt : 0)
            : tgFile,
          tgFile.name
        );
      form.append("prompt", prompt);
      form.append("model", m.name);
      // 이 화면에서 켠 LoRA 만 이번 요청에 쓴다 — 빈 목록이어도 보내야 지시 편집에서 붙여 둔 것이
      // 섞이지 않는다. 지금 서버 목록에 없는 파일은 뺀다
      const loras = chosen.flatMap((name) => {
        const f = choosable.find((x) => x.name === name);
        return f ? [{ name: f.name, strength: f.strength }] : [];
      });
      form.append("loras", JSON.stringify(loras));
      // 갤러리에서 이 화면을 그대로 되살릴 수 있게 화면 상태와 원본(배경·대상·오려 낸 대상 전체)을 함께 보낸다 —
      // 서버가 결과의 만든 정보에 남긴다
      const state: MergeState = {
        mode,
        fields,
        custom: custom[mode] ?? null,
        noText,
        hair,
        flip,
        frame,
        box,
        boxTilt,
        tgBox,
        tgTilt,
        erased,
        points,
        part,
        bounds,
        clear,
        wholeBox: whole?.box ?? null,
        place,
        size,
        tilt,
        soft,
        fade,
      };
      form.append("merge", JSON.stringify(state));
      form.append("merge_bg", bgFile, bgFile.name);
      if (tgFile) form.append("merge_target", tgFile, tgFile.name);
      if (whole) form.append("merge_cut", await (await fetch(whole.image)).blob(), "cut.png");
      await runEdit(
        form,
        (ev) => {
          if (ev.type === "stage") setStage(ev.label);
          else if (ev.type === "progress") setStage(`그리는 중 ${ev.value}/${ev.max}`);
          else if (ev.type === "preview") setPreview(ev.image);
          else if (ev.type === "error") setError(ev.message);
          else {
            const id = nextId.current++;
            const { image, file, width, height, seconds } = ev;
            const made = { id, image, file, width, height, seconds, model: m.label };
            setResults((list) => [...list, made].slice(-KEPT_RESULTS));
            setShownId(id);
            notifyGallery({ type: "added", file });
            setPreview("");
            setStage("정리하는 중");
          }
        },
        controller.signal
      );
    } catch (e) {
      // 중지로 끊긴 것은 오류로 보이지 않는다
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
      setPreview("");
    }
  }

  /**
   * 기울기 슬라이더 — 두 번 누르면 0° 로 돌아간다.
   * @param value 지금 기울기(도)
   * @param set 기울기를 바꾸는 함수
   * @returns 슬라이더
   */
  const tiltSlider = (value: number, set: (deg: number) => void) => (
    <label className="flex items-center gap-3 text-sm">
      <span className="shrink-0">기울기</span>
      <input
        type="range"
        min={-180}
        max={180}
        step={1}
        value={value}
        onChange={(e) => set(Number(e.target.value))}
        onDoubleClick={() => set(0)}
        disabled={running}
        className="min-w-0 flex-1 accent-primary"
      />
      <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">{value}°</span>
    </label>
  );

  /**
   * 사진 칸의 "사진 선택" 버튼 — 숨긴 파일 입력을 감싼 label.
   * @param slot 고른 사진을 넣을 칸 — "bg"(배경) 또는 "tg"(대상)
   * @returns 버튼
   */
  const pickButton = (slot: "bg" | "tg") => (
    <label className={`${SMALL_BUTTON} ${running ? "pointer-events-none opacity-40" : ""}`}>
      사진 선택
      <input
        type="file"
        accept="image/*"
        onChange={(e) => {
          if (slot === "bg") pickBackground(e.target.files?.[0]);
          else pickTarget(e.target.files?.[0]);
          e.target.value = "";
        }}
        className="hidden"
      />
    </label>
  );

  return (
    <div className="relative flex-1 flex flex-col min-h-0">
      <AppHeader active="merge" />

      {/* 가로로 넓은 화면(landscape + lg 이상)은 왼쪽 400px 칸(방식·모델·입력·실행)과 오른쪽(배경·대상·결과
          세 칸)으로 나누고, 좁은 화면은 세로로 쌓는다 */}
      <main className="flex-1 min-h-0 overflow-y-auto landscape:lg:grid landscape:lg:grid-cols-[400px_minmax(0,1fr)] landscape:lg:overflow-hidden">
        <div className="mx-auto w-full max-w-[900px] space-y-6 px-4 py-6 landscape:lg:max-w-none landscape:lg:min-h-0 landscape:lg:overflow-y-auto landscape:lg:border-r landscape:lg:border-border landscape:lg:p-6">
          <div className="space-y-2">
            <h2 className="text-sm font-semibold tracking-tight">위치 지정 방식</h2>
            <div className="flex flex-wrap gap-1.5">
              {MODES.map((x) => (
                <button
                  key={x.key}
                  onClick={() => setMode(x.key)}
                  disabled={running}
                  aria-pressed={x.key === mode}
                  className={`${SMALL_BUTTON} ${x.key === mode ? "border-primary text-primary" : ""}`}
                >
                  {x.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              {MODES.find((x) => x.key === mode)?.hint}
            </p>
          </div>

          <div className="space-y-2">
            <h2 className="text-sm font-semibold tracking-tight">모델</h2>
            <div className="flex flex-wrap gap-1.5">
              {/* 지금 방식에서 쓸 수 있는 모델만 보인다 */}
              {models?.filter(usable).map((m) => (
                <button
                  key={m.name}
                  onClick={() => setModel(m.name)}
                  disabled={running}
                  aria-pressed={m.name === picked?.name}
                  title={`${m.label} — ${m.note}`}
                  className={`${SMALL_BUTTON} ${
                    m.name === picked?.name ? "border-primary text-primary" : ""
                  }`}
                >
                  {m.name}
                </button>
              ))}
            </div>
          </div>

          {/* 고른 모델에 이번 합성에만 붙일 LoRA — 켠 것을 그 파일의 세기로 보낸다 */}
          {picked && (
            <div className="space-y-2">
              <h2 className="text-sm font-semibold tracking-tight">LoRA</h2>
              {!picked.lora && choosable.length === 0 ? (
                <p className="text-xs text-muted-foreground">없음</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {picked.lora && (
                    <span
                      title={`${picked.lora} — 설정에 고정된 LoRA 라 끌 수 없습니다`}
                      className="rounded-lg border border-primary px-3 py-1.5 text-sm text-primary opacity-60"
                    >
                      기본
                    </span>
                  )}
                  {choosable.map((f) => {
                    const on = chosen.includes(f.name);
                    return (
                      <button
                        key={f.name}
                        onClick={() =>
                          setLoraPicks({
                            ...loraPicks,
                            [picked.name]: on
                              ? chosen.filter((n) => n !== f.name)
                              : [...chosen, f.name],
                          })
                        }
                        disabled={running}
                        aria-pressed={on}
                        title={`${f.note || f.name}${f.prompt ? ` — 켜면 지시문에 붙습니다: ${f.prompt}` : ""}`}
                        className={`${SMALL_BUTTON} ${on ? "border-primary text-primary" : ""}`}
                      >
                        {f.tag || f.name.replace(/\.safetensors$/, "")}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="space-y-3">
            <h2 className="text-sm font-semibold tracking-tight">지시</h2>
            {FIELD_ITEMS.filter((it) => it.modes.includes(mode)).map((it) => (
              <label key={it.key} className="block space-y-1">
                <span className="text-sm">{it.label}</span>
                <input
                  value={fields[it.key]}
                  onChange={(e) => setFields({ ...fields, [it.key]: e.target.value })}
                  placeholder={it.placeholder}
                  disabled={running}
                  className={`${FIELD} w-full px-4 py-2`}
                />
              </label>
            ))}
            <div className="space-y-2">
              <span className="text-sm">추가 지시</span>
              <ExtraFields
                extras={fields.extra}
                onChange={(extra) => setFields({ ...fields, extra })}
                label="추가 지시"
                maxLength={2000}
                disabled={running}
              />
            </div>
            <label title={REMOVE_TEXT} className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={noText}
                onChange={(e) => setNoText(e.target.checked)}
                disabled={running}
                className="accent-primary"
              />
              글자 제거
            </label>
            <label title={MATCH_HAIR} className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={hair}
                onChange={(e) => setHair(e.target.checked)}
                disabled={running}
                className="accent-primary"
              />
              머리 모양 맞추기
            </label>
            <p className="text-xs text-muted-foreground">
              모두 비워도 됩니다. 영어로 적으면 가장 잘 따릅니다.
            </p>
            <div className="space-y-2 rounded-[18px] bg-muted p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold tracking-tight">모델에 넘기는 지시문</p>
                {edited && (
                  <button
                    onClick={() => setCustom({ ...custom, [mode]: undefined })}
                    disabled={running}
                    className={SMALL_BUTTON}
                  >
                    칸으로 다시 만들기
                  </button>
                )}
              </div>
              <textarea
                value={prompt}
                onChange={(e) => setCustom({ ...custom, [mode]: e.target.value })}
                disabled={running}
                rows={7}
                maxLength={2000}
                // 내용만큼 커져 스크롤 없이 다 보인다(field-sizing 을 모르는 브라우저는 rows 높이에 스크롤)
                className="block field-sizing-content min-h-20 w-full resize-none rounded-[18px] border border-border bg-card px-4 py-3 text-xs outline-none focus:border-primary disabled:opacity-40"
              />
              <p className="text-xs text-muted-foreground">
                {edited
                  ? "직접 고친 지시문을 보냅니다. 위 입력 칸·글자 제거·지운 자리·켠 LoRA 의 문장은 반영되지 않습니다."
                  : "위 입력 칸·글자 제거·지운 자리·켠 LoRA 로 만든 문장입니다. 여기서 직접 고칠 수 있습니다."}
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={() => void run()}
                disabled={!!missing || running}
                className="rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] text-sm disabled:bg-muted disabled:text-muted-foreground active:scale-95 transition-transform"
              >
                합성하기
              </button>
              {running && (
                <button onClick={() => aborter.current?.abort()} className={SMALL_BUTTON}>
                  중지
                </button>
              )}
            </div>
            {missing && !running && <p className="text-xs text-muted-foreground">{missing}</p>}
            {error && <p className="text-xs text-destructive">{error}</p>}
          </div>
        </div>

        <div className="mx-auto grid w-full max-w-[900px] items-start gap-6 px-4 py-6 landscape:lg:max-w-none landscape:lg:min-h-0 landscape:lg:grid-cols-3 landscape:lg:overflow-y-auto landscape:lg:p-6">
          {/* 배경 — 상자 방식은 위에서 끌어 상자를 그리고, 오려 붙이기는 겹친 그림을 끌어 옮긴다 */}
          <section
            className="min-w-0 space-y-2"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (!running) pickBackground(e.dataTransfer.files[0]);
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold tracking-tight">1. 배경</h2>
              {pickButton("bg")}
            </div>
            {bgUrl ? (
              <>
                {/* 바깥 칸은 크기가 그대로고, 그 안의 칸(보이는 범위 seen 과 크기가 같다)만 확대·이동한다. 사진과
                    그 위에 겹치는 것들은 다시 그 안의 사진 칸(사진과 크기가 같다)에 두어, 보이는 범위가 사진과 달라도
                    (경계 안만 보이거나 사진 둘레까지 보이거나) 모두 사진 대비 비율로 놓는다 */}
                <div
                  className={`${PHOTO_BOX} ${PHOTO_MAX}`}
                  // 보이는 범위가 칸보다 작아도 칸의 가로(와 최대 높이)에 맞게 키워 보인다
                  style={
                    bgSize
                      ? {
                          width: `min(100%, calc(var(--photo-max) * ${(seen.width * bgSize[0]) / (seen.height * bgSize[1])}))`,
                        }
                      : undefined
                  }
                >
                  <div
                    onPointerDown={onBgPointerDown}
                    onPointerMove={onBgPointerMove}
                    onPointerUp={onBgPointerUp}
                    onPointerCancel={onBgPointerUp}
                    onPointerLeave={() => setHover(null)}
                    onContextMenu={(e) => {
                      if (erasing) e.preventDefault(); // 오른쪽 버튼은 확대한 배경을 옮기는 데 쓴다
                    }}
                    ref={bgStage}
                    className={`relative touch-none select-none ${erasing ? "cursor-none" : mode === "box" && !framing ? "cursor-crosshair" : ""}`}
                    style={{
                      // 사진을 읽기 전에는 높이를 사진 칸의 그림이 정한다
                      aspectRatio: bgSize
                        ? `${seen.width * bgSize[0]} / ${seen.height * bgSize[1]}`
                        : undefined,
                      ...(view.z > 1 && {
                        transform: `translate(${view.x * 100}%, ${view.y * 100}%) scale(${view.z})`,
                        transformOrigin: "0 0",
                      }),
                    }}
                  >
                    <div
                      ref={bgBox}
                      className={bgSize ? "absolute" : "relative"}
                      style={
                        bgSize
                          ? {
                              left: `${(-seen.left / seen.width) * 100}%`,
                              top: `${(-seen.top / seen.height) * 100}%`,
                              width: `${100 / seen.width}%`,
                              height: `${100 / seen.height}%`,
                            }
                          : undefined
                      }
                    >
                      {frame && (
                        // 경계 안 — 사진 밖으로 나간 자리는 모델에 보내는 그림과 같게 흰색으로 보인다
                        <div
                          className="pointer-events-none absolute"
                          style={{
                            left: `${frame.left * 100}%`,
                            top: `${frame.top * 100}%`,
                            width: `${frame.width * 100}%`,
                            height: `${frame.height * 100}%`,
                            background: ERASED_COLOR,
                          }}
                        />
                      )}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={bgUrl}
                        alt="배경 사진"
                        draggable={false}
                        onLoad={(e) =>
                          setBgSize([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])
                        }
                        className={
                          bgSize
                            ? "absolute inset-0 block h-full w-full max-w-none"
                            : `${PHOTO} w-full`
                        }
                      />
                      {bgSize && erased.length > 0 && (
                        // 지운 자리 — 모델에 보내는 그림과 같게 흰색으로 칠한다(점 하나짜리 칠도 보이게 첫 점에 원)
                        <svg
                          viewBox={`0 0 ${bgSize[0]} ${bgSize[1]}`}
                          preserveAspectRatio="none"
                          className="pointer-events-none absolute inset-0 h-full w-full"
                        >
                          {erased.map((stroke, i) => (
                            <g key={i}>
                              <circle
                                cx={stroke.pts[0][0] * bgSize[0]}
                                cy={stroke.pts[0][1] * bgSize[1]}
                                r={stroke.r * bgSize[0]}
                                fill={ERASED_COLOR}
                              />
                              <polyline
                                points={stroke.pts
                                  .map(([x, y]) => `${x * bgSize[0]},${y * bgSize[1]}`)
                                  .join(" ")}
                                fill="none"
                                stroke={ERASED_COLOR}
                                strokeWidth={2 * stroke.r * bgSize[0]}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </g>
                          ))}
                        </svg>
                      )}
                      {mode === "box" && box && (
                        // 상자 — 모델에 그려 보내는 표시와 같은 색이라 토큰 색이 아닌 MARK_COLOR 를 쓴다
                        <div
                          className="pointer-events-none absolute"
                          style={{
                            left: `${box.left * 100}%`,
                            top: `${box.top * 100}%`,
                            width: `${box.width * 100}%`,
                            height: `${box.height * 100}%`,
                            border: `2px solid ${MARK_COLOR}`,
                            rotate: `${boxTilt}deg`,
                          }}
                        >
                          {!erasing && !framing && boxHandles(false)}
                        </div>
                      )}
                      {mode === "paste" && cut && cutRect && !erasing && (
                        // 오려 낸 그림 — 안쪽을 끌어 옮기고, 모서리 손잡이를 끌거나 휠을 굴려 크기를 바꾸고,
                        // 위쪽 손잡이를 끌어 기울인다. 지우개를 켠 동안에는 그리지 않는다(그림 밑의 배경을 지울 수 있게 —
                        // 자리·크기·기울기는 그대로라 끄면 제자리에 다시 보인다)
                        <div
                          data-cut
                          className={`absolute outline-1 outline-dashed outline-primary ${framing ? "pointer-events-none" : "cursor-move"}`}
                          style={{
                            left: `${cutRect.left * 100}%`,
                            top: `${cutRect.top * 100}%`,
                            width: `${cutRect.width * 100}%`,
                            height: `${cutRect.height * 100}%`,
                            rotate: `${tilt}deg`,
                            // 안의 그림이 흐리게 정도를 이 칸의 높이 대비(cqh)로 잡게 한다
                            containerType: "size",
                          }}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={cut.image}
                            alt="오려 낸 대상"
                            draggable={false}
                            className={`block h-full w-full max-w-none ${flip ? "-scale-x-100" : ""}`}
                            style={{
                              opacity: 1 - seeThrough / 100,
                              filter: soft ? `blur(${soft * SOFT_UNIT * 100}cqh)` : undefined,
                              maskImage: fade
                                ? `linear-gradient(to bottom, #000 ${100 - fade}%, transparent)`
                                : undefined,
                            }}
                          />
                          {HANDLES.map((h) => (
                            <span
                              key={h.corner}
                              data-handle
                              className={`${HANDLE} ${h.at} ${CURSORS[h.diag]}`}
                            />
                          ))}
                          <span data-rotate title="끌어서 기울입니다" className={TURN_HANDLE} />
                        </div>
                      )}
                      {erasing && hover && (
                        // 지우개 포인터 — 굵기만큼의 원. 밝은 사진에서도 어두운 사진에서도 보이게 흰 테두리에 검은
                        // 바깥선을 둘러, 토큰 색 대신 흰색·검은색을 쓴다
                        <span
                          className="pointer-events-none absolute aspect-square -translate-x-1/2 -translate-y-1/2 rounded-full border border-white outline-1 outline-black"
                          style={{
                            left: `${hover[0] * 100}%`,
                            top: `${hover[1] * 100}%`,
                            width: `${brush}%`,
                          }}
                        />
                      )}
                      {framing && (
                        // 합성에 쓸 경계 — 변 가운데의 네모 손잡이를 끌어 줄이거나 사진 밖으로 늘린다. 경계 밖은
                        // 화면 바탕색으로 덮어 흐리게 보인다
                        <div
                          className="pointer-events-none absolute border border-dashed border-primary"
                          style={{
                            left: `${(frame ?? WHOLE_PHOTO).left * 100}%`,
                            top: `${(frame ?? WHOLE_PHOTO).top * 100}%`,
                            width: `${(frame ?? WHOLE_PHOTO).width * 100}%`,
                            height: `${(frame ?? WHOLE_PHOTO).height * 100}%`,
                            boxShadow:
                              "0 0 0 100vmax color-mix(in srgb, var(--background) 65%, transparent)",
                          }}
                        >
                          {EDGES.map((edge) => (
                            <span
                              key={edge.side}
                              data-frame={edge.side}
                              title="끌어서 합성에 쓸 경계를 줄이거나 사진 밖으로 늘립니다"
                              className={`pointer-events-auto absolute h-2.5 w-2.5 border border-background bg-primary ${edge.at} ${edge.cursor}`}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                <p className="break-all text-xs text-muted-foreground">
                  {bgFile?.name}
                  {bgSize && ` · ${bgSize[0]}×${bgSize[1]}px`}
                  {bgSize &&
                    frame &&
                    ` · 경계 ${Math.round(frame.width * bgSize[0])}×${Math.round(frame.height * bgSize[1])}px`}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => {
                      // 끄면 확대도 푼다 — 꺼진 뒤에는 휠로 되돌릴 수 없다
                      setErasing(!erasing);
                      setFraming(false);
                      setView(NO_ZOOM);
                      setHover(null);
                    }}
                    disabled={running}
                    aria-pressed={erasing}
                    className={`${SMALL_BUTTON} ${erasing ? "border-primary text-primary" : ""}`}
                  >
                    지우개
                  </button>
                  <button
                    onClick={() => {
                      // 경계를 고치는 동안에는 지우개를 끄고 확대도 푼다
                      setFraming(!framing);
                      setErasing(false);
                      setView(NO_ZOOM);
                      setHover(null);
                    }}
                    disabled={running}
                    aria-pressed={framing}
                    className={`${SMALL_BUTTON} ${framing ? "border-primary text-primary" : ""}`}
                  >
                    경계
                  </button>
                  {framing && (
                    <button
                      onClick={() => setFrame(null)}
                      disabled={running || !frame}
                      className={SMALL_BUTTON}
                    >
                      사진 전체
                    </button>
                  )}
                  {erasing && (
                    <>
                      <button
                        onClick={() => setErased((list) => list.slice(0, -1))}
                        disabled={running || erased.length === 0}
                        className={SMALL_BUTTON}
                      >
                        되돌리기
                      </button>
                      <button
                        onClick={() => setErased([])}
                        disabled={running || erased.length === 0}
                        className={SMALL_BUTTON}
                      >
                        모두 되살리기
                      </button>
                    </>
                  )}
                  {view.z > 1 && (
                    <>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        확대 {Math.round(view.z * 100)}%
                      </span>
                      <button onClick={() => setView(NO_ZOOM)} className={SMALL_BUTTON}>
                        확대 풀기
                      </button>
                    </>
                  )}
                </div>
                {erasing && (
                  <label className="flex items-center gap-3 text-sm">
                    <span className="shrink-0">굵기</span>
                    <input
                      type="range"
                      min={1}
                      max={20}
                      step={1}
                      value={brush}
                      onChange={(e) => setBrush(Number(e.target.value))}
                      disabled={running}
                      className="min-w-0 flex-1 accent-primary"
                    />
                    <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">
                      {brush}%
                    </span>
                  </label>
                )}
                {erasing && (
                  <p className="text-xs text-muted-foreground">
                    배경 사진 위를 끌어 지웁니다. 지운 자리는 흰색으로 보내고 모델이 주변에 맞게
                    채워 그립니다. 휠을 굴리면 포인터 자리를 기준으로 확대·축소하고, 확대한 뒤에는
                    오른쪽 버튼으로 끌어 옮깁니다. 지우개를 켠 동안에는 상자·붙인 그림을 움직이지
                    않습니다.
                  </p>
                )}
                {framing && (
                  <p className="text-xs text-muted-foreground">
                    변 가운데의 네모 점을 끌어 합성에 쓸 범위를 정합니다. 사진 안쪽으로 줄이면 그
                    안만 보내고, 사진 밖으로 늘리면(가로·세로의 {PAD_MAX * 100}%까지) 늘어난 자리를
                    흰색으로 보내 모델이 장면을 이어 그립니다. 사진 가장자리 가까이에서는 가장자리에
                    붙습니다. 경계를 끄면 배경 칸에 보낼 범위만 보입니다.
                  </p>
                )}
                {mode === "box" && box && tiltSlider(boxTilt, setBoxTilt)}
                {mode === "paste" && cut && (
                  <p className="text-xs text-muted-foreground">
                    붙인 그림을 끌어 옮깁니다. 모서리 점을 끌거나 그림 위에서 휠을 굴리면 크기가
                    바뀌고, 위쪽 점을 끌면 기울어집니다. 흐리게는 대상이 배경보다 선명할 때 배경만큼
                    흐리게 맞춥니다. 끝 지우기는 그림의 아래쪽 끝을 그 길이만큼 서서히 투명하게 해
                    잘린 머리카락·몸이 뚝 끊겨 보이지 않게 합니다(&quot;끊긴 곳 이어 그리기&quot;와
                    함께 쓰면 모델이 그 자리를 이어 그립니다). 비침은 붙인 그림 뒤로 배경이 비쳐
                    보이는 정도로, 화면에서만 그렇게 보이고 모델에는 또렷한 그대로 보냅니다.
                    기울기·흐리게·끝 지우기는 두 번 누르면 0 으로, 비침은 처음 값으로 돌아갑니다.
                  </p>
                )}
                {mode === "paste" && cut && (
                  <label className="flex items-center gap-3 text-sm">
                    <span className="shrink-0">크기</span>
                    <input
                      type="range"
                      min={SIZE_MIN}
                      max={1}
                      step={0.01}
                      value={size}
                      onChange={(e) => setSize(Number(e.target.value))}
                      disabled={running}
                      className="min-w-0 flex-1 accent-primary"
                    />
                    <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">
                      {Math.round(size * 100)}%
                    </span>
                  </label>
                )}
                {mode === "paste" && cut && tiltSlider(tilt, setTilt)}
                {mode === "paste" && cut && (
                  <label className="flex items-center gap-3 text-sm">
                    <span className="shrink-0">흐리게</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={soft}
                      onChange={(e) => setSoft(Number(e.target.value))}
                      onDoubleClick={() => setSoft(0)}
                      disabled={running}
                      className="min-w-0 flex-1 accent-primary"
                    />
                    <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">
                      {soft}
                    </span>
                  </label>
                )}
                {mode === "paste" && cut && (
                  <label className="flex items-center gap-3 text-sm">
                    <span className="shrink-0">끝 지우기</span>
                    <input
                      type="range"
                      min={0}
                      max={60}
                      step={1}
                      value={fade}
                      onChange={(e) => setFade(Number(e.target.value))}
                      onDoubleClick={() => setFade(0)}
                      disabled={running}
                      className="min-w-0 flex-1 accent-primary"
                    />
                    <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">
                      {fade}%
                    </span>
                  </label>
                )}
                {mode === "paste" && cut && (
                  <label className="flex items-center gap-3 text-sm">
                    <span className="shrink-0">비침</span>
                    <input
                      type="range"
                      min={0}
                      max={80}
                      step={5}
                      value={seeThrough}
                      onChange={(e) => setSeeThrough(Number(e.target.value))}
                      onDoubleClick={() => setSeeThrough(SEE_THROUGH)}
                      className="min-w-0 flex-1 accent-primary"
                    />
                    <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">
                      {seeThrough}%
                    </span>
                  </label>
                )}
              </>
            ) : (
              <div className={EMPTY_SLOT}>배경 사진을 끌어다 놓거나 사진 선택을 누릅니다</div>
            )}
          </section>

          {/* 대상 — 지시문·상자 방식은 끌어서 쓸 부분의 상자를 그리고, 오려 붙이기는 누른 자리를 점으로 쌓아
              대상을 오려 낸다 */}
          <section
            className="min-w-0 space-y-2"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (!running) pickTarget(e.dataTransfer.files[0]);
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold tracking-tight">2. 대상</h2>
              <div className="flex items-center gap-1.5">
                {tgUrl && (
                  <button
                    onClick={() => setFlip(!flip)}
                    disabled={running}
                    aria-pressed={flip}
                    className={`${SMALL_BUTTON} ${flip ? "border-primary text-primary" : ""}`}
                  >
                    좌우 반전
                  </button>
                )}
                {mode === "paste" && (points.length > 0 || cut) && (
                  <button onClick={clearCut} disabled={running} className={SMALL_BUTTON}>
                    다시 고르기
                  </button>
                )}
                {mode !== "paste" && tgBox && (
                  <button
                    onClick={() => setTgBox(null)}
                    disabled={running}
                    className={SMALL_BUTTON}
                  >
                    전체 사용
                  </button>
                )}
                {pickButton("tg")}
              </div>
            </div>
            {tgUrl ? (
              <>
                <div
                  onClick={(e) => void togglePoint(e)}
                  onPointerDown={onTgPointerDown}
                  onPointerMove={onTgPointerMove}
                  onPointerUp={onTgPointerUp}
                  onPointerCancel={onTgPointerUp}
                  className={`${PHOTO_BOX} cursor-crosshair select-none ${mode === "paste" ? "" : "touch-none"} ${flip ? "-scale-x-100" : ""}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={tgUrl}
                    alt="대상 사진"
                    draggable={false}
                    onLoad={(e) =>
                      setTgSize([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])
                    }
                    className={PHOTO}
                  />
                  {mode !== "paste" && tgBox && (
                    <div
                      className="pointer-events-none absolute border-2 border-primary"
                      style={{
                        left: `${tgBox.left * 100}%`,
                        top: `${tgBox.top * 100}%`,
                        width: `${tgBox.width * 100}%`,
                        height: `${tgBox.height * 100}%`,
                        rotate: `${tgTilt}deg`,
                      }}
                    >
                      {boxHandles(flip)}
                    </div>
                  )}
                  {mode === "paste" && cut && bounds && (
                    // 오려 낸 범위의 경계 — 변 가운데의 네모 손잡이를 끌어 늘이거나 줄이면 그 사각형으로 다시 자른다
                    <div
                      className="pointer-events-none absolute border border-dashed border-primary"
                      style={{
                        left: `${bounds.left * 100}%`,
                        top: `${bounds.top * 100}%`,
                        width: `${bounds.width * 100}%`,
                        height: `${bounds.height * 100}%`,
                      }}
                    >
                      {EDGES.map((edge) => (
                        <span
                          key={edge.side}
                          data-bound={edge.side}
                          title="끌어서 오려 낼 경계를 늘이거나 줄입니다"
                          className={`pointer-events-auto absolute h-2.5 w-2.5 touch-none border border-background bg-primary ${edge.at} ${edge.cursor}`}
                        />
                      ))}
                    </div>
                  )}
                  {mode === "paste" &&
                    points.map(([x, y], i) => (
                      <span
                        key={i}
                        className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-background bg-primary"
                        style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
                      />
                    ))}
                </div>
                <p className="break-all text-xs text-muted-foreground">
                  {tgFile?.name}
                  {tgSize && ` · ${tgSize[0]}×${tgSize[1]}px`}
                </p>
                {mode !== "paste" && tgBox && tiltSlider(tgTilt, setTgTilt)}
                {mode === "paste" && (
                  <div className="flex flex-wrap gap-2">
                    {PARTS.map((x) => (
                      <button
                        key={x.key}
                        onClick={() => {
                          setPart(x.key);
                          // 같은 범위를 다시 눌러도 오려 낸다 — 끌어 바꾼 경계를 그 범위의 처음 모양으로 되돌린다
                          if (tgFile && points.length > 0) void cutOut(tgFile, points, x.key);
                        }}
                        disabled={running}
                        aria-pressed={x.key === part}
                        className={`${SMALL_BUTTON} ${x.key === part ? "border-primary text-primary" : ""}`}
                      >
                        {x.label}
                      </button>
                    ))}
                    <label
                      title="켜면 경계를 바꿔도 대상의 윤곽 밖은 투명하게 두고, 끄면 사각형 안의 사진을 배경까지 그대로 붙입니다"
                      className="flex cursor-pointer items-center gap-2 text-sm"
                    >
                      <input
                        type="checkbox"
                        checked={clear}
                        onChange={(e) => {
                          setClear(e.target.checked);
                          if (bounds) void cropToBounds(bounds, e.target.checked);
                        }}
                        disabled={running}
                        className="accent-primary"
                      />
                      배경 투명
                    </label>
                  </div>
                )}
                <p className="text-xs text-muted-foreground">
                  {mode !== "paste"
                    ? tgBox && tgSize
                      ? `상자 안(${Math.round(tgBox.width * tgSize[0])}×${Math.round(tgBox.height * tgSize[1])}px)만 보냅니다. 기울이면 그 각도로 잘라 바로 세워 보냅니다. 다시 끌면 새로 그립니다.`
                      : "쓸 부분만 끌어서 상자로 고를 수 있습니다. 고르지 않으면 사진 전체를 보냅니다."
                    : cutting
                      ? "오려 내는 중…"
                      : "넣을 부분을 누릅니다. 여러 곳을 누르면 함께 오려 내고, 점을 다시 누르면 그 선택을 뺍니다. 상반신·얼굴은 누른 사람의 얼굴을 기준으로 그 아래를 잘라 내고(얼굴은 머리카락·목 조금까지), 얼굴만은 이마·턱·머리카락을 뺀 눈·코·입 둘레만 남깁니다. 오려 낸 범위는 점선 사각형으로 보이고, 변 가운데의 네모 점을 끌어 늘이거나 줄입니다 — 위의 범위와 상관없이 누른 대상의 윤곽 안에서 그 사각형만큼을 쓰고(늘이면 잘렸던 머리카락·몸이 다시 들어옵니다), 배경 투명을 끄면 사각형 안의 사진을 배경까지 그대로 붙입니다. 범위 버튼을 다시 누르면 그 범위의 처음 모양으로 돌아갑니다."}
                </p>
              </>
            ) : (
              <div className={EMPTY_SLOT}>대상 사진을 끌어다 놓거나 사진 선택을 누릅니다</div>
            )}
          </section>

          <section className="min-w-0 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold tracking-tight">결과</h2>
              <button
                onClick={() => {
                  if (!openGallery()) setError(POPUP_BLOCKED);
                }}
                className={SMALL_BUTTON}
              >
                갤러리
              </button>
            </div>
            <div className="relative flex min-h-48 items-center justify-center rounded-[18px] border border-border bg-muted">
              {preview || shown ? (
                // 그리는 도중에는 서버가 단계마다 보내는 작은 미리보기를 보여 준다
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={preview || shown?.image}
                  alt={preview ? "그리는 중인 모습" : "합성 결과"}
                  title={preview ? undefined : "누르면 크게 봅니다"}
                  onClick={() => setZoom(!preview)}
                  className={`${PHOTO} w-full object-contain rounded-[18px] ${preview ? "" : "cursor-zoom-in"}`}
                />
              ) : (
                <span className="text-xs text-muted-foreground">
                  합성하면 여기에 결과가 나옵니다
                </span>
              )}
              {shown && !running && (
                <button
                  onClick={() => void remove(shown)}
                  aria-label="이 결과 지우기"
                  title="이 결과 지우기 — 저장된 파일도 지웁니다"
                  className="absolute right-2 top-2 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border border-border bg-background/90 text-sm leading-none transition-transform active:scale-95"
                >
                  ×
                </button>
              )}
              {running && (
                <div
                  role="status"
                  className="pointer-events-none absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border border-border bg-background/90 px-3.5 py-1.5 text-xs text-foreground tabular-nums"
                >
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
                  {stage} · {elapsed}초
                </div>
              )}
            </div>
            {shown && (
              <p className="break-all text-xs text-muted-foreground tabular-nums">
                {shown.model} · {shown.width}×{shown.height}px · {shown.seconds}초 · {shown.file}
              </p>
            )}
            {results.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {[...results].reverse().map((r) => (
                  <button
                    key={r.id}
                    onClick={() => setShownId(r.id)}
                    aria-pressed={r.id === shownId}
                    title={r.file}
                    className={`h-16 w-16 overflow-hidden rounded-lg border cursor-pointer active:scale-95 transition-transform ${
                      r.id === shownId ? "border-primary" : "border-border"
                    }`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={r.image} alt="" className="h-full w-full object-cover object-top" />
                  </button>
                ))}
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              결과는 서버의 저장 폴더에 자동 저장됩니다. 저장된 결과는 갤러리에서 봅니다.
            </p>
          </section>
        </div>
      </main>

      {/* 결과를 누르면 화면 가득 크게 본다 — 아무 곳이나 누르거나 Esc 로 닫는다 */}
      {zoom && shown && (
        <div
          role="dialog"
          aria-label="합성 결과 크게 보기"
          onClick={() => setZoom(false)}
          className="fixed inset-0 z-50 flex cursor-zoom-out flex-col gap-2 bg-background/95 p-3"
        >
          <p className="text-sm font-semibold tracking-tight">
            {shown.model}{" "}
            <span className="font-normal text-muted-foreground">
              {shown.width}×{shown.height}px · {shown.seconds}초
            </span>
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={shown.image} alt="합성 결과" className="min-h-0 w-full flex-1 object-contain" />
        </div>
      )}
    </div>
  );
}
