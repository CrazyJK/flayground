"use client";

import {
  BACKGROUND,
  CHANGE_ITEMS,
  type ChangeForm,
  type Extra,
  KEEP_ITEMS,
  type KeepForm,
  LIGHTING,
} from "./promptForm";

// 글을 적는 칸 — 길게 적어도 줄을 바꾸지 않고 한 줄로 보인다(넘치는 글은 커서를 옮겨 본다)
const TEXT_BOX =
  "w-full resize-none overflow-hidden whitespace-pre rounded-full border border-border bg-card px-4 py-1.5 text-sm outline-none focus:border-primary";

const SMALL_BUTTON =
  "rounded-lg border border-border px-2 py-1 text-xs cursor-pointer active:scale-95 transition-transform";

/**
 * 자유롭게 적는 칸들 — 칸마다 한 문장을 적고 체크박스로 켜고 끈다. 꺼도 적은 내용은 칸에 남고, 꺼진 칸에 적기 시작하면 켜진다.
 * 아래의 버튼으로 칸을 더하고, 칸이 둘 이상이면 칸 옆의 x 로 지운다.
 * @param extras 자유 문장들
 * @param onChange 켜고 끄거나 내용을 고치거나 칸을 더하고 지웠을 때
 * @param label 무엇을 적는 칸인지
 * @param maxLength 칸마다 적을 수 있는 길이
 * @param onKeyDown 키를 눌렀을 때(단축키용)
 * @param disabled 고칠 수 없게 막을지(도는 중)
 */
export function ExtraFields({
  extras,
  onChange,
  label,
  maxLength,
  onKeyDown,
  disabled,
}: {
  extras: Extra[];
  onChange: (extras: Extra[]) => void;
  label: string;
  maxLength: number;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  disabled?: boolean;
}) {
  /** 칸 하나를 고친다. */
  const setExtra = (index: number, next: Extra) =>
    onChange(extras.map((x, i) => (i === index ? next : x)));

  return (
    <>
      {extras.map((extra, i) => (
        <div key={i} className="grid grid-cols-[4rem_minmax(0,1fr)] items-start gap-2">
          <label className="flex cursor-pointer items-center gap-2 pt-1.5 text-sm">
            <input
              type="checkbox"
              checked={extra.on}
              onChange={(e) => setExtra(i, { ...extra, on: e.target.checked })}
              disabled={disabled}
              aria-label={`${label} ${i + 1} 켜기`}
              className="accent-primary"
            />
            추가
          </label>
          <div className="flex items-start gap-2">
            <textarea
              value={extra.value}
              onChange={(e) =>
                setExtra(i, { on: true, value: e.target.value.replace(/\s*\n\s*/g, " ") })
              }
              onKeyDown={onKeyDown}
              rows={1}
              maxLength={maxLength}
              disabled={disabled}
              placeholder={`${label}을 한 문장으로 적습니다.`}
              aria-label={`${label} ${i + 1}`}
              className={`${TEXT_BOX} ${extra.on ? "" : "opacity-40"}`}
            />
            {extras.length > 1 && (
              <button
                onClick={() => onChange(extras.filter((_, j) => j !== i))}
                disabled={disabled}
                title="이 칸을 지웁니다"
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
        className={`${SMALL_BUTTON} ml-[4.5rem]`}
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
 */
export default function PromptFields({
  change,
  keep,
  onChange,
  onKeep,
  maxLength,
  onKeyDown,
  action,
}: {
  change: ChangeForm;
  keep: KeepForm;
  onChange: (form: ChangeForm) => void;
  onKeep: (form: KeepForm) => void;
  maxLength: number;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  action?: React.ReactNode;
}) {
  /** 지킬 것의 항목 하나를 켜거나 끈다. */
  const setKeepOn = (index: number, on: boolean) =>
    onKeep({ ...keep, on: keep.on.map((x, i) => (i === index ? on : x)) });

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
          <div
            key={item.label}
            title={item.note}
            className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-2"
          >
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={on}
                onChange={(e) => setItem(i, { on: e.target.checked, value })}
                className="accent-primary"
              />
              {item.label}
            </label>
            {/* 한 문장이 되는 칸이라 줄바꿈은 빈칸으로 바꾼다. 꺼진 항목에 적기 시작하면 켜진다 */}
            <textarea
              value={value}
              onChange={(e) =>
                setItem(i, { on: true, value: e.target.value.replace(/\s*\n\s*/g, " ") })
              }
              onKeyDown={onKeyDown}
              rows={1}
              maxLength={maxLength}
              placeholder="to 다음에 올 내용"
              aria-label={`${item.label} — 바꿀 내용`}
              className={`${TEXT_BOX} ${on ? "" : "opacity-40"}`}
            />
          </div>
        );
      })}
      <ExtraFields
        extras={change.extra}
        onChange={(extra) => onChange({ ...change, extra })}
        label="그 밖에 바꿀 것"
        maxLength={maxLength}
        onKeyDown={onKeyDown}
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
