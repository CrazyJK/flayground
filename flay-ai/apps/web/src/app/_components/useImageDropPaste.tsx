"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";

// 화면 전체 이미지 드래그&드롭 + 클립보드(캡처) 붙여넣기를 받아 onImage 로 전달하는 훅.
// 반환한 dropProps 를 페이지 루트 요소에 펼치고, dragOver 일 때 <DropOverlay reject={dragReject} /> 를 띄운다.
// dragReject 는 끌고 있는 파일에 이미지가 하나도 없다는 뜻 — 놓아도 받지 않는다.
// onImage 의 첫 인자는 첫 이미지, 둘째 인자는 한 번에 놓거나 붙여 넣은 이미지 전부(첫 이미지 포함)다.
export function useImageDropPaste(onImage: (file: File, files: File[]) => void) {
  const [dragOver, setDragOver] = useState(false);
  const [dragReject, setDragReject] = useState(false);
  const dragDepth = useRef(0); // 자식 위를 지날 때 dragleave 오작동 방지(깊이 카운트)
  const cbRef = useRef(onImage); // 최신 콜백 유지(전역 paste 리스너 재등록 방지)
  useEffect(() => {
    cbRef.current = onImage;
  }, [onImage]);

  const hasFiles = (e: DragEvent) =>
    Array.from(e.dataTransfer?.types ?? []).includes("Files");
  // 끄는 동안에는 파일 내용은 못 읽어도 종류(MIME)는 보인다
  const hasImage = (e: DragEvent) =>
    Array.from(e.dataTransfer?.items ?? []).some(
      (it) => it.kind === "file" && it.type.startsWith("image/")
    );

  const dropProps = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current += 1;
      setDragOver(true);
      setDragReject(!hasImage(e));
    },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // 브라우저가 파일을 여는 기본 동작을 막는다
      if (!hasImage(e)) e.dataTransfer.dropEffect = "none"; // 커서도 '놓을 수 없음'으로
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragOver(false);
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragOver(false);
      const imgs = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/"));
      if (imgs.length > 0) cbRef.current(imgs[0], imgs);
    },
  };

  // 문서 전역 paste — 클립보드에 이미지가 있을 때만 가로챈다(텍스트 붙여넣기는 그대로)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.items ?? [])
        .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter((f): f is File => f !== null);
      if (files.length > 0) {
        e.preventDefault();
        cbRef.current(files[0], files);
      }
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  return { dragOver, dragReject, dropProps };
}

/**
 * 파일을 끌어온 동안 화면 전체에 덮는 안내.
 * @param reject 끌고 있는 파일에 이미지가 없으면 true — 받을 수 없다는 안내로 바꾼다
 * @returns 안내 오버레이
 */
export function DropOverlay({ reject = false }: { reject?: boolean }) {
  if (reject)
    return (
      <div className="absolute inset-0 z-50 m-2 flex items-center justify-center rounded-2xl border-2 border-dashed border-destructive bg-destructive/10 backdrop-blur-[1px] pointer-events-none">
        <div className="rounded-xl bg-card px-5 py-3 text-sm font-semibold text-destructive shadow-lg">
          이미지 파일만 올릴 수 있습니다
        </div>
      </div>
    );
  return (
    <div className="absolute inset-0 z-50 m-2 flex items-center justify-center rounded-2xl border-2 border-dashed border-blue-500 bg-blue-500/10 backdrop-blur-[1px] pointer-events-none">
      <div className="rounded-xl bg-card px-5 py-3 text-sm font-semibold text-blue-600 dark:text-blue-300 shadow-lg">
        여기에 놓으면 이미지 첨부
      </div>
    </div>
  );
}
