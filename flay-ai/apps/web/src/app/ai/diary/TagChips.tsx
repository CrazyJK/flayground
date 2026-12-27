"use client";

import { useState } from "react";
import { API_BASE } from "../../_components/api";
import { type TagItem } from "./types";

// 일기 한 편의 #태그 칩 — 클릭 = 그 태그로 이전 일기 필터, × = 삭제(LLM 태그는 '거부'로 기억되어
// 앞으로 덜 뽑힘), + = 직접 추가. 사람 이름은 강조색.
export function TagChips({
  messageId,
  tags,
  onChange,
}: {
  messageId: number;
  tags: TagItem[];
  onChange: (tags: TagItem[]) => void;
}) {
  // editing: "" = 새 태그 입력 중, 태그 문자열 = 그 태그를 고치는 중, null = 입력 없음
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const api = async (path: string, init?: RequestInit) => {
    const r = await fetch(`${API_BASE}/api/diary/messages/${messageId}/tags${path}`, init);
    if (r.ok) onChange(((await r.json()).tags ?? []) as TagItem[]);
  };
  const remove = (tag: string) => api(`/${encodeURIComponent(tag)}`, { method: "DELETE" });
  const add = (tag: string) =>
    api("", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tag }),
    });

  // 입력 확정: 새 태그면 추가, 기존 태그를 고친 것이면 rename(거부 아님 — 사람 이름이면 사전 등록 +
  // 모든 일기에 적용, 그 외는 이 일기만. 다른 일기의 칩은 다시 불러올 때 반영)
  const commit = async () => {
    const tag = draft.trim().replace(/^#/, "");
    const prev = editing;
    setEditing(null);
    setDraft("");
    if (!tag || prev === null || tag === prev) return;
    setBusy(true);
    try {
      if (prev)
        await api(`/${encodeURIComponent(prev)}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tag }),
        });
      else await add(tag);
    } finally {
      setBusy(false);
    }
  };
  const input = (
    <input
      autoFocus
      value={draft}
      disabled={busy}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void commit();
        } else if (e.key === "Escape") {
          setEditing(null);
          setDraft("");
        }
      }}
      placeholder="태그"
      className="w-24 border-b border-border bg-transparent px-1 py-[2px] text-[12.5px] outline-none focus:border-[var(--diary-accent)]"
    />
  );

  return (
    <div className="font-sans flex flex-wrap items-center gap-x-1.5 gap-y-1 mt-3 text-[12.5px]">
      {tags.map((t) =>
        editing === t.tag ? (
          <span key={t.tag}>{input}</span>
        ) : (
          <span
            key={t.tag}
            className={
              "group inline-flex items-center gap-0.5 leading-[18px] " +
              (t.person ? "text-[var(--diary-accent)]" : "text-muted-foreground")
            }
          >
            <button
              type="button"
              title="태그 수정"
              disabled={busy}
              onClick={() => {
                setEditing(t.tag);
                setDraft(t.tag);
              }}
              className="cursor-text hover:underline"
            >
              #{t.tag}
            </button>
            <button
              type="button"
              title="태그 삭제"
              disabled={busy}
              onClick={() => void remove(t.tag)}
              className="ml-0.5 px-1 text-[14px] leading-none cursor-pointer opacity-35 transition-opacity hover:opacity-100 hover:text-destructive"
            >
              ×
            </button>
          </span>
        )
      )}
      {editing === "" ? (
        input
      ) : (
        <button
          type="button"
          title="태그 추가"
          onClick={() => {
            setEditing("");
            setDraft("");
          }}
          className="px-1 leading-[18px] text-muted-foreground opacity-50 hover:opacity-100"
        >
          +
        </button>
      )}
    </div>
  );
}
