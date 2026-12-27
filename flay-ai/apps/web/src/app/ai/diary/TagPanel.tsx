"use client";

import { useCallback, useEffect, useState } from "react";
import { API_BASE } from "../../_components/api";

// 태그 관리 패널 — 전체 태그(건수순) 클릭 = 필터, 합치기(alias → canonical) 로 표기 통일
export function TagPanel({
  onFilter,
  onClose,
}: {
  onFilter: (tag: string) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<{ tag: string; count: number; person: boolean }[]>([]);
  const [q, setQ] = useState("");
  const [alias, setAlias] = useState("");
  const [canonical, setCanonical] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`${API_BASE}/api/diary/tags`);
    if (r.ok) setItems(((await r.json()).items ?? []) as typeof items);
  }, []);
  useEffect(() => {
    // 패널이 열릴 때 목록 로드(데이터 로딩 패턴)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const merge = async () => {
    if (!alias.trim() || !canonical.trim()) return;
    const r = await fetch(`${API_BASE}/api/diary/tags/merge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ alias: alias.trim(), canonical: canonical.trim() }),
    });
    if (!r.ok) {
      setMsg("합치기 실패");
      return;
    }
    const j = await r.json();
    setItems((j.items ?? []) as typeof items);
    setMsg(`${alias} → ${canonical} (${j.changed}편 변경)`);
    setAlias("");
    setCanonical("");
  };

  const shown = q ? items.filter((t) => t.tag.includes(q)) : items;
  return (
    <div className="font-sans absolute right-4 top-14 z-40 w-[360px] max-h-[70vh] overflow-y-auto rounded-[18px] border border-border bg-card p-4 flex flex-col gap-3 text-sm">
      <div className="flex items-center gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="태그 찾기"
          className="flex-1 border-b border-border bg-transparent px-1 py-1 outline-none focus:border-[var(--diary-accent)]"
        />
        <button
          type="button"
          onClick={onClose}
          className="text-muted-foreground hover:text-foreground"
        >
          닫기
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {shown.map((t) => (
          <span
            key={t.tag}
            className={
              "inline-flex items-center gap-1 mr-2 text-[12.5px] " +
              (t.person ? "text-[var(--diary-accent)]" : "text-muted-foreground")
            }
          >
            <button type="button" onClick={() => onFilter(t.tag)} className="hover:underline">
              #{t.tag}
            </button>
            <span className="opacity-60">{t.count}</span>
            <button
              type="button"
              title="이 태그를 다른 태그로 합치기"
              onClick={() => setAlias(t.tag)}
              className="opacity-50 hover:opacity-100"
            >
              →
            </button>
          </span>
        ))}
        {shown.length === 0 && <span className="text-muted-foreground">태그 없음</span>}
      </div>
      <div className="flex items-center gap-1.5 border-t border-border pt-3">
        <input
          value={alias}
          onChange={(e) => setAlias(e.target.value)}
          placeholder="없앨 표기"
          className="w-28 border-b border-border bg-transparent px-1 py-1 outline-none focus:border-[var(--diary-accent)]"
        />
        <span className="text-muted-foreground">→</span>
        <input
          value={canonical}
          onChange={(e) => setCanonical(e.target.value)}
          placeholder="남길 표기"
          className="w-28 border-b border-border bg-transparent px-1 py-1 outline-none focus:border-[var(--diary-accent)]"
        />
        <button
          type="button"
          onClick={() => void merge()}
          disabled={!alias.trim() || !canonical.trim()}
          className="rounded-lg border border-border px-2.5 py-1 active:scale-95 disabled:opacity-40"
        >
          합치기
        </button>
      </div>
      {msg && <div className="text-xs text-muted-foreground">{msg}</div>}
    </div>
  );
}
