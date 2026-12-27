"use client";

import { useEffect, useState } from "react";
import { API_BASE, failure } from "../../../_components/api";
import { FIELD, SMALL_BUTTON } from "../ui";
import { MAX_PROMPT } from "./editApi";
import PromptFields from "./PromptFields";
import {
  type ChangeForm,
  changeText,
  type KeepForm,
  keepText,
  parsePrompt,
  type UsedValues,
} from "./promptForm";

const MEMO_STORAGE_KEY = "flayai-edit-memo"; // 임시 메모 — 적는 대로 브라우저에 둔다
const PROMPT_BOX =
  "w-full resize-y rounded-[18px] border border-border bg-card px-4 py-3 text-sm outline-none focus:border-primary";

/** 제목을 붙여 저장한 지시문 — 바꿀 것과 지킬 것 중 한쪽은 비어 있어도 된다 */
export type SavedPrompt = { title: string; change: string; keep: string };

/** 저장한 지시문 창이 받는 것 */
type LibraryProps = {
  open: boolean; // 창이 열려 있는지
  onClose: () => void; // 창 닫기 — 렌더마다 새로 만들지 않은 함수(Esc 를 듣는 effect 가 쓴다)
  saved: SavedPrompt[]; // 저장한 지시문(서버 보관) — 화면이 여는 버튼에 개수를 보이므로 화면이 갖는다
  onSaved: (saved: SavedPrompt[]) => void; // 서버에 저장한 뒤의 새 목록
  change: string; // 지금 화면의 바꿀 것 — 저장·덮어쓰기에 쓴다
  keep: string; // 지금 화면의 지킬 것
  onChange: (form: ChangeForm) => void; // 불러온 바꿀 것을 화면의 칸에 넣는다
  onKeep: (form: KeepForm) => void; // 불러온 지킬 것을 화면의 칸에 넣는다
  used: UsedValues; // 고치는 창의 지시문 칸마다 고를 수 있는 이전 내용
  error: string; // 화면의 오류 — 창 안에도 보인다
  onError: (message: string) => void; // 화면의 오류를 바꾼다(빈 문자열이면 지운다)
};

/**
 * 저장한 지시문 창 — 지금 지시문에 제목을 붙여 서버에 저장하고, 저장해 둔 것을 불러오거나 고치거나 덮어쓰거나 지운다.
 * "한글로 쓰기" 탭은 한글로 적은 것을 영문 지시문으로 옮겨 저장하고, "임시 메모" 탭은 자유롭게 적는 칸이다(브라우저 보관).
 * 닫아도 고른 탭과 적던 내용이 남게 화면이 늘 마운트해 두고 open 으로 여닫는다. 창 안에서 글자를 쳐도 화면은 다시
 * 그려지지 않는다.
 * @param props 여닫기 · 저장한 목록 · 지금 지시문 · 오류(LibraryProps)
 * @returns 창과 그 위에 뜨는 고치는 창(둘 다 닫혀 있으면 아무것도 그리지 않는다)
 */
export default function PromptLibrary({
  open,
  onClose,
  saved,
  onSaved,
  change,
  keep,
  onChange,
  onKeep,
  used,
  error,
  onError,
}: LibraryProps) {
  const [saveTitle, setSaveTitle] = useState(""); // 저장할 때 붙일 제목
  // 창에서 고치는 중인 저장 지시문 — origin 은 고치기 전 제목(목록에서 그 항목을 찾는 데 쓴다)
  const [editing, setEditing] = useState<{
    origin: string;
    title: string;
    change: ChangeForm;
    keep: KeepForm;
  } | null>(null);
  const [libraryTab, setLibraryTab] = useState<"saved" | "translate" | "memo">("saved"); // 창에서 보는 탭
  const [koChange, setKoChange] = useState(""); // 한글로 적은 바꿀 것
  const [koKeep, setKoKeep] = useState(""); // 한글로 적은 지킬 것
  const [enChange, setEnChange] = useState(""); // 영문으로 옮긴 바꿀 것(고칠 수 있다)
  const [enKeep, setEnKeep] = useState(""); // 영문으로 옮긴 지킬 것(고칠 수 있다)
  const [translating, setTranslating] = useState(false); // 번역이 도는 중인지
  // 임시 메모 — 다듬는 중인 지시문을 적어 두는 곳. 창이 닫힌 채로 뜨므로 처음부터 읽어도 서버가 그린 것과 어긋나지 않는다
  const [memo, setMemo] = useState(() =>
    typeof window === "undefined" ? "" : (window.localStorage.getItem(MEMO_STORAGE_KEY) ?? "")
  );

  // 저장한 지시문 창은 Esc 로 닫는다 — 지시문을 고치는 창이 떠 있으면 그 창만 닫는다
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (editing) {
        setEditing(null);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, editing, onClose]);

  /**
   * 저장한 지시문 목록을 서버에 통째로 바꿔 쓰고 화면에 반영한다.
   * @param next 새 목록 전체
   * @returns 저장했으면 true
   */
  async function storePrompts(next: SavedPrompt[]): Promise<boolean> {
    try {
      const res = await fetch(`${API_BASE}/api/photo/edit/prompts`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompts: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      onSaved(((await res.json()) as { prompts: SavedPrompt[] }).prompts);
      onError("");
      return true;
    } catch (e) {
      onError(`지시문을 저장하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  /**
   * 지시문을 적어 둔 제목으로 저장한다 — 같은 제목이 있으면 물어본 뒤 그 자리에 덮어쓴다.
   * @param changeText 바꿀 것
   * @param keepText 지킬 것
   * @returns 저장했으면 true(제목·내용이 비었거나 덮어쓰기를 거절하면 false)
   */
  async function savePrompt(changeText: string, keepText: string): Promise<boolean> {
    const item = { title: saveTitle.trim(), change: changeText.trim(), keep: keepText.trim() };
    if (!item.title || (!item.change && !item.keep)) return false;
    const exists = saved.some((p) => p.title === item.title);
    if (exists && !window.confirm(`"${item.title}" 에 덮어쓸까요?`)) return false;
    await storePrompts(
      exists ? saved.map((p) => (p.title === item.title ? item : p)) : [...saved, item]
    );
    setSaveTitle("");
    return true;
  }

  /** 한글로 적은 바꿀 것·지킬 것을 서버의 번역 모델로 영문 지시문으로 옮긴다. */
  async function translateNotes() {
    if (translating || (!koChange.trim() && !koKeep.trim())) return;
    setTranslating(true);
    onError("");
    try {
      const res = await fetch(`${API_BASE}/api/photo/edit/translate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ change: koChange, keep: koKeep }),
      });
      if (!res.ok) throw await failure(res);
      const j = (await res.json()) as { change: string; keep: string };
      setEnChange(j.change);
      setEnKeep(j.keep);
    } catch (e) {
      onError(`번역하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setTranslating(false);
    }
  }

  /**
   * 저장해 둔 지시문 하나를 지금 두 칸의 내용으로 덮어쓴다(제목과 자리는 그대로).
   * @param title 덮어쓸 지시문의 제목
   */
  async function overwritePrompt(title: string) {
    const item = { title, change, keep };
    if (!item.change && !item.keep) return;
    if (!window.confirm(`"${title}" 을(를) 지금 지시문으로 덮어쓸까요?`)) return;
    await storePrompts(saved.map((p) => (p.title === title ? item : p)));
  }

  /** 창에서 고친 저장 지시문을 그 자리에 저장한다 — 바꾼 제목이 다른 지시문과 겹치면 저장하지 않는다. */
  async function saveEditing() {
    if (!editing) return;
    const item = {
      title: editing.title.trim(),
      change: changeText(editing.change),
      keep: keepText(editing.keep),
    };
    if (!item.title || (!item.change && !item.keep)) return;
    if (item.title !== editing.origin && saved.some((p) => p.title === item.title)) {
      onError(`"${item.title}" 제목의 지시문이 이미 있습니다`);
      return;
    }
    if (await storePrompts(saved.map((p) => (p.title === editing.origin ? item : p))))
      setEditing(null);
  }

  /**
   * 저장한 지시문을 두 칸에 넣고 창을 닫는다 — 저장할 때 비어 있던 쪽은 지금 칸을 그대로 둔다.
   * @param p 불러올 지시문
   */
  function loadPrompt(p: SavedPrompt) {
    const form = parsePrompt(p.change, p.keep);
    if (changeText(form.change)) onChange(form.change);
    if (keepText(form.keep)) onKeep(form.keep);
    onClose();
  }

  return (
    <>
      {/* 저장한 지시문 — 지금 지시문에 제목을 붙여 저장하고, 저장해 둔 것을 불러오거나 지운다.
          "임시 메모" 탭은 자유롭게 적는 칸 하나다. 바깥을 누르거나 Esc 로 닫는다 */}
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="저장한 지시문"
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-full w-full max-w-[1100px] flex-col gap-4 rounded-[18px] border border-border bg-card p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {(["saved", "translate", "memo"] as const).map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setLibraryTab(tab)}
                    aria-pressed={libraryTab === tab}
                    className={`${SMALL_BUTTON} ${libraryTab === tab ? "border-primary text-primary" : ""}`}
                  >
                    {{ saved: "저장한 지시문", translate: "한글로 쓰기", memo: "임시 메모" }[tab]}
                  </button>
                ))}
              </div>
              <button onClick={onClose} className={SMALL_BUTTON}>
                닫기
              </button>
            </div>

            {libraryTab === "memo" && (
              <div className="flex min-h-0 flex-1 flex-col gap-2">
                <textarea
                  value={memo}
                  onChange={(e) => {
                    setMemo(e.target.value);
                    window.localStorage.setItem(MEMO_STORAGE_KEY, e.target.value);
                  }}
                  rows={20}
                  placeholder="다듬는 중인 지시문이나 생각나는 문장을 자유롭게 적어 둡니다."
                  aria-label="임시 메모"
                  className={`${PROMPT_BOX} min-h-0 flex-1 bg-background`}
                />
                <p className="text-xs text-muted-foreground">
                  적는 대로 이 브라우저에 보관합니다. 지시문 칸과는 따로이고, 편집할 때 보내지
                  않습니다.
                </p>
              </div>
            )}

            {/* 한글로 쓰기 — 왼쪽에 한글, 오른쪽에 옮긴 영문(고칠 수 있다). 영문을 제목을 붙여 저장한다 */}
            {libraryTab === "translate" && (
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
                <div className="grid gap-3 md:grid-cols-2">
                  {(
                    [
                      ["바꿀 것 — 한글", koChange, setKoChange, "예: 배경은 노을 지는 해변으로"],
                      ["바꿀 것 — 영문", enChange, setEnChange, ""],
                      ["지킬 것 — 한글", koKeep, setKoKeep, "예: 얼굴과 자세는 그대로"],
                      ["지킬 것 — 영문", enKeep, setEnKeep, ""],
                    ] as const
                  ).map(([label, value, set, placeholder]) => (
                    <label key={label} className="space-y-1">
                      <span className="text-sm font-semibold tracking-tight">{label}</span>
                      <textarea
                        value={value}
                        onChange={(e) => set(e.target.value)}
                        rows={8}
                        maxLength={MAX_PROMPT}
                        placeholder={placeholder}
                        className={`${PROMPT_BOX} bg-background`}
                      />
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => void translateNotes()}
                    disabled={translating || (!koChange.trim() && !koKeep.trim())}
                    className="rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] text-sm disabled:bg-muted disabled:text-muted-foreground active:scale-95 transition-transform"
                  >
                    {translating ? "번역하는 중…" : "영문으로 번역"}
                  </button>
                  {saved.length > 0 && (
                    <select
                      value={saved.some((p) => p.title === saveTitle) ? saveTitle : ""}
                      onChange={(e) => setSaveTitle(e.target.value)}
                      aria-label="덮어쓸 저장한 지시문"
                      className={`${FIELD} max-w-[16rem] px-4 py-2`}
                    >
                      <option value="">새 제목으로 저장</option>
                      {saved.map((p) => (
                        <option key={p.title} value={p.title}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    value={saveTitle}
                    onChange={(e) => setSaveTitle(e.target.value)}
                    maxLength={100}
                    placeholder="제목"
                    aria-label="저장할 지시문의 제목"
                    className={`${FIELD} min-w-0 flex-1 px-4 py-2`}
                  />
                  <button
                    onClick={() =>
                      void savePrompt(enChange, enKeep).then((ok) => ok && setLibraryTab("saved"))
                    }
                    disabled={!saveTitle.trim() || (!enChange.trim() && !enKeep.trim())}
                    className={SMALL_BUTTON}
                  >
                    {saved.some((p) => p.title === saveTitle.trim())
                      ? "이 지시문에 덮어쓰기"
                      : "지시문으로 저장"}
                  </button>
                </div>
                <p className="text-xs text-muted-foreground">
                  한 줄에 하나씩 한글로 적고 번역하면 편집 모델이 잘 따르는 영문 문장으로 옮깁니다.
                  영문은 고쳐 쓸 수 있고, 새 제목을 적거나 목록에서 저장한 지시문을 골라
                  저장합니다(고르면 그 지시문을 덮어씁니다). 편집 엔진이 켜져 있으면 번역이 느릴 수
                  있고, 편집이 도는 중에는 번역하지 못합니다.
                </p>
              </div>
            )}

            {libraryTab === "saved" && (
              <>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={saveTitle}
                      onChange={(e) => setSaveTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void savePrompt(change, keep);
                      }}
                      maxLength={100}
                      placeholder="제목"
                      aria-label="저장할 지시문의 제목"
                      className={`${FIELD} min-w-0 flex-1 px-4 py-2`}
                    />
                    <button
                      onClick={() => void savePrompt(change, keep)}
                      disabled={!saveTitle.trim() || (!change && !keep)}
                      className={SMALL_BUTTON}
                    >
                      지금 지시문 저장
                    </button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    지금 켜 둔 바꿀 것과 지킬 것을 이 제목으로 저장합니다(끈 항목은 저장하지
                    않습니다). 한쪽만 적어 저장해도 되고, 같은 제목이 있으면 덮어씁니다.
                  </p>
                </div>

                {saved.length === 0 ? (
                  <p className="text-sm text-muted-foreground">저장한 지시문이 없습니다.</p>
                ) : (
                  <ul className="min-h-0 flex-1 space-y-3 overflow-y-auto">
                    {saved.map((p) => (
                      <li
                        key={p.title}
                        className="space-y-2 rounded-[18px] border border-border bg-background p-4"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="min-w-0 flex-1 break-words text-sm font-semibold tracking-tight">
                            {p.title}
                          </h3>
                          <button onClick={() => loadPrompt(p)} className={SMALL_BUTTON}>
                            불러오기
                          </button>
                          <button
                            onClick={() =>
                              setEditing({
                                origin: p.title,
                                title: p.title,
                                ...parsePrompt(p.change, p.keep),
                              })
                            }
                            title="저장해 둔 제목과 내용을 고치는 창을 엽니다"
                            className={SMALL_BUTTON}
                          >
                            고치기
                          </button>
                          <button
                            onClick={() => void overwritePrompt(p.title)}
                            disabled={!change && !keep}
                            title="지금 켜 둔 바꿀 것과 지킬 것으로 이 지시문을 바꿉니다"
                            className={SMALL_BUTTON}
                          >
                            덮어쓰기
                          </button>
                          <button
                            onClick={() => {
                              if (window.confirm(`"${p.title}" 을(를) 지울까요?`))
                                void storePrompts(saved.filter((x) => x.title !== p.title));
                            }}
                            className={SMALL_BUTTON}
                          >
                            삭제
                          </button>
                        </div>
                        {p.change && (
                          <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
                            <span className="text-foreground">바꿀 것</span> {p.change}
                          </p>
                        )}
                        {p.keep && (
                          <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
                            <span className="text-foreground">지킬 것</span> {p.keep}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {error && <p className="text-xs text-destructive">{error}</p>}
          </div>
        </div>
      )}

      {/* 저장한 지시문 고치기 — 저장한 지시문 창 위에 뜬다. 고치던 내용을 잃지 않게 바깥을 눌러도 닫지 않는다 */}
      {editing && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="저장한 지시문 고치기"
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4"
        >
          <div className="flex max-h-full w-full max-w-[640px] flex-col gap-4 rounded-[18px] border border-border bg-card p-5">
            <input
              value={editing.title}
              onChange={(e) => setEditing({ ...editing, title: e.target.value })}
              maxLength={100}
              placeholder="제목"
              aria-label="지시문 제목"
              className={`${FIELD} w-full px-4 py-2`}
            />
            <div className="min-h-0 flex-1 overflow-y-auto">
              <PromptFields
                change={editing.change}
                keep={editing.keep}
                onChange={(form) => setEditing((prev) => prev && { ...prev, change: form })}
                onKeep={(form) => setEditing((prev) => prev && { ...prev, keep: form })}
                maxLength={MAX_PROMPT}
                used={used}
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              {error && <p className="min-w-0 flex-1 text-xs text-destructive">{error}</p>}
              <button onClick={() => setEditing(null)} className={SMALL_BUTTON}>
                취소
              </button>
              <button
                onClick={() => void saveEditing()}
                disabled={
                  !editing.title.trim() || (!changeText(editing.change) && !keepText(editing.keep))
                }
                className={`${SMALL_BUTTON} border-primary text-primary`}
              >
                저장
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
