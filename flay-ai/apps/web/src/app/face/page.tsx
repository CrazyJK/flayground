"use client";

import { useEffect, useRef, useState } from "react";
import AppHeader from "../_components/AppHeader";
import { DropOverlay, useImageDropPaste } from "../_components/useImageDropPaste";
import { FLAY_WEB } from "../crawl/api";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";

// faces: 가까운 얼굴 중 그 배우 얼굴 수. 순서는 서버가 닮은 정도로 정렬
type Actress = { name: string; faces: number; best_score: number };
type Neighbor = {
  opus: string;
  face_idx: number;
  cluster_id: number | null;
  score: number;
  actresses: string[];
};

type SearchResult = {
  actresses: Actress[];
  neighbors: Neighbor[];
  faces_detected?: number;
  elapsed_ms?: number;
  message?: string;
};

/**
 * flay-web 의 영상 상세 화면을 새 창으로 연다.
 * @param opus 품번
 */
function openFlayPopup(opus: string) {
  window.open(
    `${FLAY_WEB}/dist/popup.flay.html?opus=${encodeURIComponent(opus)}`,
    `flay_${opus}`,
    "width=900,height=1400,resizable=yes,scrollbars=yes"
  );
}

export default function FaceSearchPage() {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [res, setRes] = useState<SearchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  // 레이어로 크게 보고 있는 포스터의 품번
  const [zoom, setZoom] = useState<string | null>(null);

  // 포스터 레이어는 ESC 로 닫는다
  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoom(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom]);

  function onPick(f: File | null) {
    setFile(f);
    if (preview) URL.revokeObjectURL(preview);
    setPreview(f ? URL.createObjectURL(f) : null);
    setRes(null);
  }

  // 드래그&드롭·붙여넣기로 들어온 이미지 — 파일 입력의 이전 선택 표시는 비운다
  const { dragOver, dragReject, dropProps } = useImageDropPaste((f) => {
    if (fileRef.current) fileRef.current.value = "";
    onPick(f);
  });

  async function go() {
    if (!file) return;
    setBusy(true);
    setErr(null);
    setRes(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch(`${API_BASE}/api/face/search?top_k=10&face_neighbors=80`, {
        method: "POST",
        body: fd,
      });
      if (!r.ok) throw new Error(await r.text());
      setRes(await r.json());
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative flex-1 flex flex-col" {...dropProps}>
      {dragOver && <DropOverlay reject={dragReject} />}
      <AppHeader active="face" />

      <div className="px-4 py-3 border-b border-border flex gap-3 items-start">
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          onChange={(e) => onPick(e.target.files?.[0] ?? null)}
          className="text-sm"
        />
        {preview && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview} alt="preview" className="h-32 rounded border border-border" />
        )}
        <button
          onClick={go}
          disabled={busy || !file}
          className="ml-auto px-[22px] py-[11px] bg-primary hover:bg-primary/90 text-primary-foreground disabled:bg-muted disabled:text-muted-foreground rounded-full text-sm active:scale-95 transition-transform"
        >
          배우 추정
        </button>
      </div>

      <main className="flex-1 overflow-y-auto p-4 space-y-4">
        {busy && <div className="text-sm text-muted-foreground">분석 중…</div>}
        {err && <div className="text-sm text-destructive">{err}</div>}

        {res && (
          <>
            <div className="text-xs text-muted-foreground">
              얼굴 {res.faces_detected ?? 0}개 검출 · {res.elapsed_ms} ms
              {res.message && <span className="text-amber-400 ml-2">{res.message}</span>}
            </div>

            <section>
              <h2 className="text-sm font-semibold mb-2">가까운 얼굴 (상위 10)</h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
                {res.neighbors.map((n, i) => (
                  <div
                    key={i}
                    className="rounded-[18px] border border-border overflow-hidden bg-card"
                  >
                    {/* 포스터(가로 400:269)의 오른쪽 절반만 세로로 보여 준다 — 오른쪽이 인물 단독 사진인 구성이 대부분 */}
                    <button
                      type="button"
                      onClick={() => setZoom(n.opus)}
                      title="포스터 전체 보기"
                      className="block w-full cursor-zoom-in"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`${API_BASE}/static/posters/${encodeURIComponent(n.opus)}`}
                        alt={n.opus}
                        loading="lazy"
                        className="w-full aspect-[200/269] object-cover object-right bg-muted"
                      />
                    </button>
                    <div className="p-1.5 text-xs">
                      <button
                        type="button"
                        onClick={() => openFlayPopup(n.opus)}
                        title="flay-web 상세 화면 열기"
                        className="font-mono cursor-pointer hover:text-primary hover:underline"
                      >
                        {n.opus}
                      </button>
                      <div className="flex justify-between text-muted-foreground">
                        <span>c{n.cluster_id ?? "-"}</span>
                        <span className="text-success">{n.score.toFixed(3)}</span>
                      </div>
                      <div className="text-muted-foreground line-clamp-2 leading-snug">
                        {n.actresses?.join(", ")}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {res.actresses.length > 0 && (
              <section>
                <h2 className="text-sm font-semibold mb-1">닮은 배우</h2>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  {res.actresses.map((a, i) => (
                    <span key={a.name} title={`가까운 얼굴 중 ${a.faces}개`}>
                      {i + 1}. <span className="text-foreground">{a.name}</span> ×{a.faces}
                    </span>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </main>

      {/* 포스터 전체 보기 레이어 — 아무 곳이나 누르거나 ESC 로 닫는다 */}
      {zoom && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6 cursor-zoom-out"
          onClick={() => setZoom(null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`${API_BASE}/static/posters/${encodeURIComponent(zoom)}`}
            alt={zoom}
            className="max-w-full max-h-full object-contain rounded-[18px] shadow-[3px_5px_30px_rgba(0,0,0,0.22)]"
          />
        </div>
      )}
    </div>
  );
}
