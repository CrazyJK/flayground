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

const TEXT_BOX =
  "w-full rounded-[18px] border border-border bg-card px-4 text-sm outline-none focus:border-primary";

/**
 * 자유롭게 적는 칸 — 체크박스로 켜고 끈다. 꺼도 적은 내용은 칸에 남고, 꺼진 칸에 적기 시작하면 켜진다.
 * @param extra 자유 문장
 * @param onChange 켜고 끄거나 내용을 고쳤을 때
 * @param label 무엇을 적는 칸인지
 * @param maxLength 적을 수 있는 길이
 * @param onKeyDown 키를 눌렀을 때(단축키용)
 */
function ExtraField({
  extra,
  onChange,
  label,
  maxLength,
  onKeyDown,
}: {
  extra: Extra;
  onChange: (extra: Extra) => void;
  label: string;
  maxLength: number;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  return (
    <div className="grid grid-cols-[4rem_minmax(0,1fr)] items-start gap-2">
      <label className="flex cursor-pointer items-center gap-2 pt-2 text-sm">
        <input
          type="checkbox"
          checked={extra.on}
          onChange={(e) => onChange({ ...extra, on: e.target.checked })}
          aria-label={`${label} 켜기`}
          className="accent-primary"
        />
        추가
      </label>
      <textarea
        value={extra.value}
        onChange={(e) => onChange({ on: true, value: e.target.value })}
        onKeyDown={onKeyDown}
        rows={2}
        maxLength={maxLength}
        placeholder={`${label}을 한 줄에 한 문장씩 적습니다.`}
        aria-label={label}
        className={`${TEXT_BOX} field-sizing-content min-h-16 resize-y py-2 ${extra.on ? "" : "opacity-40"}`}
      />
    </div>
  );
}

/**
 * 지시문 입력 칸 — 바꿀 것은 항목마다 체크박스와 바꿀 내용 칸, 지킬 것은 체크박스만 있고,
 * 각각 끝에 체크박스가 달린 자유롭게 적는 칸("추가")이 있다. 켠 것만 지시문에 들어가고, 항목에 마우스를 올리면 주의사항이 나온다.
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
              className={`${TEXT_BOX} field-sizing-content resize-none py-1.5 ${on ? "" : "opacity-40"}`}
            />
          </div>
        );
      })}
      <ExtraField
        extra={change.extra}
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
      <ExtraField
        extra={keep.extra}
        onChange={(extra) => onKeep({ ...keep, extra })}
        label="그 밖에 지킬 것"
        maxLength={maxLength}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}
