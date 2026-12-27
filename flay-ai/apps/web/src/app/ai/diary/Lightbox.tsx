"use client";

import { createContext, useCallback, useContext, useEffect } from "react";

// 미디어 확대 보기 — 일기 안의 사진/영상을 클릭하면 화면에 맞게 최대화(영상은 바로 재생).
// 열기 함수는 컨텍스트로 내려보내 raw_html(innerHTML) 안의 <img>/<video> 도 위임 클릭으로 잡는다.
export type MediaViewer = { kind: "image" | "video"; src: string };
export const ViewerContext = createContext<(v: MediaViewer) => void>(() => {});

/** diary-html(innerHTML) 컨테이너용 클릭 위임 — IMG/VIDEO 를 누르면 뷰어로 */
export function useMediaClick() {
  const open = useContext(ViewerContext);
  return useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const el = e.target as HTMLElement;
      if (el instanceof HTMLImageElement && el.src) {
        e.preventDefault();
        open({ kind: "image", src: el.src });
      } else if (el instanceof HTMLVideoElement && el.currentSrc) {
        e.preventDefault();
        el.pause();
        open({ kind: "video", src: el.currentSrc || el.src });
      }
    },
    [open]
  );
}

export function Lightbox({ viewer, onClose }: { viewer: MediaViewer | null; onClose: () => void }) {
  useEffect(() => {
    if (!viewer) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewer, onClose]);
  if (!viewer) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={viewer.kind === "image" ? "사진 크게 보기" : "동영상 크게 보기"}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
      onClick={onClose}
    >
      <button
        type="button"
        aria-label="닫기"
        onClick={onClose}
        className="absolute top-4 right-5 text-white/80 hover:text-white text-2xl leading-none"
      >
        ×
      </button>
      <div className="max-h-full max-w-full" onClick={(e) => e.stopPropagation()}>
        {viewer.kind === "image" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={viewer.src}
            alt=""
            className="max-h-[92vh] max-w-[94vw] rounded-lg object-contain"
          />
        ) : (
          <video
            src={viewer.src}
            controls
            autoPlay
            playsInline
            className="max-h-[92vh] max-w-[94vw] rounded-lg"
          />
        )}
      </div>
    </div>
  );
}
