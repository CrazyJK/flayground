"use client";

import { useEffect, useId, useRef } from "react";

import {
  BACKGROUND,
  CHANGE_ITEMS,
  type ChangeForm,
  type Extra,
  FRAMING,
  KEEP_ITEMS,
  type KeepForm,
  LIGHTING,
  type UsedValues,
  WIDE,
} from "./promptForm";

// 글을 적는 칸 — 한 줄 입력 칸이라 길게 적어도 한 줄로 보이고(넘치는 글은 커서를 옮겨 본다), 고를 목록(datalist)을 붙일 수 있다
const TEXT_BOX =
  "w-full rounded-full border border-border bg-card px-4 py-1.5 text-sm outline-none focus:border-primary";

const SMALL_BUTTON =
  "rounded-lg border border-border px-2 py-1 text-xs cursor-pointer active:scale-95 transition-transform";
// 항목 이름 칸과 글 칸 — 항목 줄과 추가 칸 줄이 같은 너비를 써서 글 칸이 나란히 선다
const ROW = "grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2";
const LABEL_MAX = 20; // 추가 칸 이름의 최대 길이

// 마지막으로 칸을 지운 ExtraFields — 한 화면에 여럿 있어도 Ctrl+Z 는 마지막으로 지운 쪽만 되살린다
let lastRemover: object | null = null;

/**
 * 자유롭게 적는 칸들 — 칸마다 한 문장을 적고 체크박스로 켜고 끈다. 꺼도 적은 내용은 칸에 남고, 꺼진 칸에 적기 시작하면 켜진다.
 * 체크박스 옆의 이름("추가")은 눌러서 고칠 수 있다 — 무슨 지시인지 알아보는 이름으로, 지시문에는 들어가지 않는다.
 * 아래의 버튼으로 칸을 더하고, 칸이 둘 이상이면 칸 옆의 x 로 지운다. 마지막으로 지운 칸 하나는 기억해 두어,
 * 글을 적는 칸 밖에서 Ctrl(⌘)+Z 를 누르면 지우기 전 자리에 되살린다(글 칸 안의 Ctrl+Z 는 브라우저의 글 되돌리기).
 * @param extras 자유 문장들
 * @param onChange 켜고 끄거나 내용을 고치거나 칸을 더하고 지웠을 때
 * @param label 무엇을 적는 칸인지
 * @param maxLength 칸마다 적을 수 있는 길이
 * @param onKeyDown 키를 눌렀을 때(단축키용)
 * @param disabled 고칠 수 없게 막을지(도는 중)
 * @param suggestions 칸에서 고를 수 있는 문장들(이전에 쓴 것) — 주면 칸마다 고르는 목록이 붙는다
 */
export function ExtraFields({
  extras,
  onChange,
  label,
  maxLength,
  onKeyDown,
  disabled,
  suggestions,
}: {
  extras: Extra[];
  onChange: (extras: Extra[]) => void;
  label: string;
  maxLength: number;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  disabled?: boolean;
  suggestions?: string[];
}) {
  const listId = useId(); // 고르는 목록의 id — 칸들이 함께 쓴다
  const self = useRef({}); // 이 칸들을 가리키는 표시(lastRemover 와 견준다)
  const removed = useRef<{ index: number; extra: Extra } | null>(null); // 마지막으로 지운 칸과 그 자리

  /** 칸 하나를 고친다. */
  const setExtra = (index: number, next: Extra) =>
    onChange(extras.map((x, i) => (i === index ? next : x)));

  /** 칸 하나를 지우고, Ctrl+Z 로 되살릴 수 있게 기억한다. */
  const removeExtra = (index: number) => {
    removed.current = { index, extra: extras[index] };
    lastRemover = self.current;
    onChange(extras.filter((_, j) => j !== index));
  };

  // Ctrl(⌘)+Z — 마지막으로 지운 칸을 지우기 전 자리에 되살린다. 글을 적는 칸에서는 브라우저의 글 되돌리기에 맡긴다
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.code !== "KeyZ") return;
      const t = e.target;
      const typing =
        t instanceof HTMLTextAreaElement ||
        (t instanceof HTMLInputElement && t.type !== "checkbox" && t.type !== "range");
      if (typing || disabled || lastRemover !== self.current || !removed.current) return;
      e.preventDefault();
      const { index, extra } = removed.current;
      removed.current = null;
      onChange([...extras.slice(0, index), extra, ...extras.slice(index)]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <>
      {suggestions && (
        <datalist id={listId}>
          {suggestions.map((text) => (
            <option key={text} value={text} />
          ))}
        </datalist>
      )}
      {extras.map((extra, i) => (
        <div key={i} className={`${ROW} items-start`}>
          <div className="flex items-center gap-2 pt-1.5 text-sm">
            <input
              type="checkbox"
              checked={extra.on}
              onChange={(e) => setExtra(i, { ...extra, on: e.target.checked })}
              disabled={disabled}
              aria-label={`${label} ${i + 1} 켜기`}
              className="cursor-pointer accent-primary"
            />
            <input
              value={extra.label ?? ""}
              onChange={(e) => setExtra(i, { ...extra, label: e.target.value })}
              maxLength={LABEL_MAX}
              disabled={disabled}
              placeholder="추가"
              title={`${extra.label || "추가"} — 이 칸의 이름입니다. 눌러서 고칩니다(지시문에는 들어가지 않습니다).`}
              aria-label={`${label} ${i + 1} 이름`}
              className={`min-w-0 flex-1 border-b border-transparent bg-transparent outline-none placeholder:text-foreground hover:border-border focus:border-primary ${extra.on ? "" : "opacity-40"}`}
            />
          </div>
          <div className="flex items-start gap-2">
            <input
              value={extra.value}
              onChange={(e) => setExtra(i, { ...extra, on: true, value: e.target.value })}
              onKeyDown={onKeyDown}
              list={suggestions && listId}
              autoComplete="off"
              maxLength={maxLength}
              disabled={disabled}
              placeholder={`${label}을 한 문장으로 적습니다.`}
              aria-label={`${label} ${i + 1}`}
              className={`${TEXT_BOX} ${extra.on ? "" : "opacity-40"}`}
            />
            {extras.length > 1 && (
              <button
                onClick={() => removeExtra(i)}
                disabled={disabled}
                title="이 칸을 지웁니다 — 글 칸 밖에서 Ctrl+Z 를 누르면 되살립니다"
                aria-label={`${label} ${i + 1} 지우기`}
                className={`${SMALL_BUTTON} mt-1`}
              >
                ×
              </button>
            )}
          </div>
        </div>
      ))}
      <button
        onClick={() => onChange([...extras, { on: false, value: "" }])}
        disabled={disabled}
        className={`${SMALL_BUTTON} ml-[7rem]`}
      >
        추가 칸 더하기
      </button>
    </>
  );
}

/**
 * 지시문 입력 칸 — 바꿀 것은 항목마다 체크박스와 바꿀 내용 칸이 있고 끝에 체크박스가 달린 자유롭게 적는
 * 칸("추가")들이 있다(칸은 더하고 지울 수 있다). 지킬 것은 체크박스만 있다. 켠 것만 지시문에 들어가고, 항목에 마우스를 올리면 주의사항이 나온다.
 * @param change 바꿀 것
 * @param keep 지킬 것
 * @param onChange 바꿀 것이 바뀌었을 때
 * @param onKeep 지킬 것이 바뀌었을 때
 * @param maxLength 칸마다 적을 수 있는 길이
 * @param onKeyDown 글을 적는 칸에서 키를 눌렀을 때(단축키용)
 * @param action "바꿀 것" 제목 오른쪽에 놓을 버튼
 * @param used 이전에 쓴 지시문에서 모은 내용 — 주면 바꿀 것의 칸마다 고르는 목록이 붙는다
 */
export default function PromptFields({
  change,
  keep,
  onChange,
  onKeep,
  maxLength,
  onKeyDown,
  action,
  used,
}: {
  change: ChangeForm;
  keep: KeepForm;
  onChange: (form: ChangeForm) => void;
  onKeep: (form: KeepForm) => void;
  maxLength: number;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  action?: React.ReactNode;
  used?: UsedValues;
}) {
  const listId = useId(); // 항목마다 고르는 목록의 id 앞머리
  /** 지킬 것의 항목 하나를 켜거나 끈다 — 구도 항목과 넓힐 때 항목은 하나를 켜면 다른 하나를 끈다. */
  const setKeepOn = (index: number, on: boolean) => {
    const other = index === FRAMING ? WIDE : index === WIDE ? FRAMING : -1;
    onKeep({
      ...keep,
      on: keep.on.map((x, i) => (i === index ? on : on && i === other ? false : x)),
    });
  };

  /** 바꿀 것의 항목 하나를 고친다 — 배경이 켜지거나 꺼지면 조명 항목도 따라간다. */
  const setItem = (index: number, next: ChangeForm["items"][number]) => {
    onChange({ ...change, items: change.items.map((x, i) => (i === index ? next : x)) });
    if (index === BACKGROUND && next.on !== change.items[index].on) setKeepOn(LIGHTING, next.on);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-tight">바꿀 것</h2>
        {action}
      </div>
      {CHANGE_ITEMS.map((item, i) => {
        const { on, value } = change.items[i];
        return (
          <div key={item.label} title={item.note} className={`${ROW} items-center`}>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={on}
                onChange={(e) => setItem(i, { on: e.target.checked, value })}
                className="accent-primary"
              />
              {item.label}
            </label>
            {/* 꺼진 항목에 적기 시작하면 켜진다. 이전에 쓴 내용이 있으면 고르는 목록이 붙는다 */}
            <input
              value={value}
              onChange={(e) => setItem(i, { on: true, value: e.target.value })}
              onKeyDown={onKeyDown}
              list={used && `${listId}-${i}`}
              autoComplete="off"
              maxLength={maxLength}
              placeholder="to 다음에 올 내용"
              aria-label={`${item.label} — 바꿀 내용`}
              className={`${TEXT_BOX} ${on ? "" : "opacity-40"}`}
            />
            {used && (
              <datalist id={`${listId}-${i}`}>
                {used.items[i].map((text) => (
                  <option key={text} value={text} />
                ))}
              </datalist>
            )}
          </div>
        );
      })}
      <ExtraFields
        extras={change.extra}
        onChange={(extra) => onChange({ ...change, extra })}
        label="그 밖에 바꿀 것"
        maxLength={maxLength}
        onKeyDown={onKeyDown}
        suggestions={used?.extra}
      />

      <h2 className="pt-1 text-sm font-semibold tracking-tight">지킬 것</h2>
      {KEEP_ITEMS.map((item, i) => (
        <label
          key={item.label}
          title={item.note}
          className="flex cursor-pointer items-center gap-2 text-sm"
        >
          <input
            type="checkbox"
            checked={keep.on[i]}
            onChange={(e) => setKeepOn(i, e.target.checked)}
            className="accent-primary"
          />
          <span className={keep.on[i] ? "" : "opacity-40"}>{item.label}</span>
        </label>
      ))}
    </div>
  );
}
