import type { Variant } from "./api";

export const PRIMARY_BUTTON =
  "rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] text-sm cursor-pointer active:scale-95 transition-transform disabled:cursor-not-allowed disabled:opacity-40";
export const CARD = "rounded-[18px] bg-card border border-border p-4";
export const HEADING = "text-sm font-semibold tracking-tight";

// 조합에 고를 수 있는 값과 화면 이름 — 값은 서버(POST /variants)와 약속한 것
export const BRIGHTS: [number, string][] = [
  [0, "끔"],
  [1, "조금"],
  [2, "많이"],
];
export const ENHANCES: [number, string][] = [
  [0, "끔"],
  [1, "크기 그대로"],
  [2, "2배"],
  [4, "4배"],
];
export const FACE_LABELS: Record<string, string> = { gfpgan: "매끈하게", gpen: "또렷하게" };

/** 목록에서 값 하나를 넣거나 뺀다(마지막 하나는 빼지 않는다 — 조합에는 축마다 값이 하나는 있어야 한다). */
export function toggle<T>(list: T[], value: T): T[] {
  if (!list.includes(value)) return [...list, value];
  return list.length > 1 ? list.filter((v) => v !== value) : list;
}

/** 조합의 화면 이름 — 밝게 · 선명하게 · 얼굴 복원 가운데 켠 것만 적는다(모두 껐으면 "원본 그대로"). */
export function variantLabel(v: Variant): string {
  const parts: string[] = [];
  if (v.bright) parts.push(`밝게 ${BRIGHTS.find(([n]) => n === v.bright)?.[1] ?? v.bright}`);
  if (v.enhance) parts.push(`선명 ${ENHANCES.find(([n]) => n === v.enhance)?.[1] ?? v.enhance}`);
  if (v.face) parts.push(`얼굴 ${FACE_LABELS[v.face] ?? v.face}`);
  return parts.join(" · ") || "원본 그대로";
}

/**
 * 고르는 버튼 묶음 — 누르면 그 값을 넣거나 뺀다.
 * @param title 묶음 이름
 * @param options [값, 화면 이름] 목록
 * @param picked 지금 고른 값들
 * @param onToggle 값을 눌렀을 때
 * @param blocked 지금은 쓸 수 없는 값들 — 고른 채로 두되 흐리게 보이고(쓰이지 않는다) 까닭을 툴팁으로 알린다
 * @param blockedNote 쓸 수 없는 까닭
 */
export function Choice<T extends string | number>({
  title,
  options,
  picked,
  onToggle,
  blocked = [],
  blockedNote,
}: {
  title: string;
  options: [T, string][];
  picked: T[];
  onToggle: (value: T) => void;
  blocked?: T[];
  blockedNote?: string;
}) {
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="w-20 text-xs text-muted-foreground">{title}</span>
      {options.map(([value, label]) => (
        <button
          key={String(value)}
          type="button"
          aria-pressed={picked.includes(value)}
          title={blocked.includes(value) ? blockedNote : undefined}
          onClick={() => onToggle(value)}
          className={`rounded-lg border px-3 py-1 text-xs cursor-pointer active:scale-95 transition-transform ${
            picked.includes(value)
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border text-muted-foreground hover:text-foreground"
          } ${blocked.includes(value) ? "line-through opacity-40" : ""}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
