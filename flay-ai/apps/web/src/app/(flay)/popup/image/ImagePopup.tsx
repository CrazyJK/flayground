"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import FlayImage from "../../(menu)/image-page/FlayImage";
import { deleteImage, openFolder, run } from "../../_lib/action";
import { randomInt } from "../../_lib/format";
import { useTitle } from "../../_lib/hooks";
import { showConfirm } from "../../_lib/notify";
import { getImageCount } from "../../_lib/query";
import type { ImageInfo } from "../../_lib/types";
import { FolderIcon, TrashIcon } from "../../_components/icons";
import styles from "./image-popup.module.css";

const RESIZE_MS = 100;

/**
 * 창 가운데를 지키며 창 크기를 부드럽게 바꾼다.
 * @returns 진행 중인 효과를 멈추는 함수
 */
function animateResize(width: number, height: number): () => void {
  const { outerWidth, outerHeight, screenX, screenY } = window;
  const startedAt = performance.now();
  let frame = 0;
  const step = (now: number) => {
    const progress = Math.min(Math.max((now - startedAt) / RESIZE_MS, 0), 1);
    const eased = 0.5 - Math.cos(progress * Math.PI) / 2;
    const dw = (width - outerWidth) * eased;
    const dh = (height - outerHeight) * eased;
    window.resizeTo(Math.round(outerWidth + dw), Math.round(outerHeight + dh));
    window.moveTo(screenX - dw / 2, screenY - dh / 2);
    if (progress < 1) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

/**
 * 주소의 `#번호` 사진을 보인다(없으면 아무거나). 휠·화살표로 넘기고 Space 무작위, Esc 닫기.
 * 창 크기는 사진 크기를 따른다.
 */
export default function ImagePopup() {
  const [count, setCount] = useState(0);
  const [idx, setIdx] = useState(0);
  const [info, setInfo] = useState<ImageInfo | null>(null);
  const stopResize = useRef<() => void>(undefined);

  useTitle(info && `${info.idx} - ${info.name}`);

  useEffect(() => {
    let live = true;
    getImageCount()
      .then((size) => {
        if (!live || size === 0) return;
        const asked = parseInt(window.location.hash.slice(1));
        setIdx(Number.isNaN(asked) ? randomInt(0, size) : asked);
        setCount(size);
      })
      .catch(console.error);
    return () => {
      live = false;
      stopResize.current?.();
    };
  }, []);

  useEffect(() => {
    if (count > 0) window.history.replaceState(window.history.state, "", `#${idx}`);
  }, [count, idx]);

  useEffect(() => {
    if (count === 0) return;
    const prev = () => setIdx((i) => (i - 1 < 0 ? count - 1 : i - 1));
    const next = () => setIdx((i) => (i + 1 >= count ? 0 : i + 1));
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.deltaY > 0) next();
      else prev();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setIdx(randomInt(0, count));
      else if (e.code === "ArrowUp" || e.code === "ArrowLeft") prev();
      else if (e.code === "ArrowRight" || e.code === "ArrowDown") next();
      else if (e.code === "Escape") window.close();
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [count]);

  const onInfo = useCallback((found: ImageInfo) => {
    setInfo(found);
    stopResize.current?.();
    stopResize.current = animateResize(found.width ?? 0, found.height ?? 0);
  }, []);

  const remove = async () => {
    const target = idx;
    if (!(await showConfirm("이 사진을 삭제할까요?"))) return;
    await deleteImage(target);
    const size = await getImageCount();
    setCount(size);
    setIdx(target + 1 >= size ? 0 : target + 1);
  };

  if (count === 0) return null;

  return (
    <main className={styles.popup}>
      <FlayImage idx={idx} className={styles.image} onInfo={onInfo} />
      {/* 초점이 남으면 Space 단축키가 버튼까지 누른다 */}
      <button
        type="button"
        title="폴더 열기"
        className={styles.folder}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (info?.idx === idx) run(openFolder(info.path));
        }}
      >
        <FolderIcon />
      </button>
      <button
        type="button"
        title="삭제"
        className={styles.trash}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => run(remove())}
      >
        <TrashIcon />
      </button>
    </main>
  );
}
