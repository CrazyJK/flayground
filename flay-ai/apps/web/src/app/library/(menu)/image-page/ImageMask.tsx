"use client";

import { useEffect, useRef, useState } from "react";
import { formatDate, randomInt } from "../../_lib/format";
import { getImage, getImageCount, imageUrl } from "../../_lib/query";
import type { ImageInfo } from "../../_lib/types";
import { preloadImage } from "./images";
import styles from "./ImageMask.module.css";

const RETRY_MS = 1000;

/**
 * 마우스를 따라다니는 원 안으로 사진을 들여다본다. 누르면 전체를 보이고 휠로 원 크기를 바꾼다.
 * 사진은 10~19초마다 바뀐다.
 */
export default function ImageMask() {
  const mask = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<{ info: ImageInfo; count: number } | null>(null);
  const [full, setFull] = useState(false);

  useEffect(() => {
    let live = true;
    let timer = 0;
    getImageCount()
      .then((count) => {
        if (!live) return;
        const pool = Array.from({ length: count }, (_, i) => i);
        const next = async () => {
          if (!live || pool.length === 0) return;
          const idx = pool.splice(randomInt(0, pool.length), 1)[0];
          let delay = RETRY_MS;
          try {
            const [info] = await Promise.all([getImage(idx), preloadImage(idx)]);
            if (!live) return;
            if (info) {
              setShown({ info: { ...info, idx }, count });
              delay = randomInt(10, 20) * 1000;
            }
          } catch (error) {
            console.error(error);
            if (!live) return;
          }
          timer = window.setTimeout(next, delay);
        };
        void next();
      })
      .catch(console.error);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const el = mask.current;
    if (!el) return;
    const abort = new AbortController();
    const { signal } = abort;
    let x = 0;
    let y = 0;
    let radius = 0;
    let frame = 0;

    const clip = (duration: number, cx = x, cy = y, r = radius) => {
      el.style.setProperty("--clip-duration", `${duration}ms`);
      el.style.setProperty("--clip-x", `${cx}px`);
      el.style.setProperty("--clip-y", `${cy}px`);
      el.style.setProperty("--clip-radius", `${r}px`);
    };
    const measure = () => {
      radius = Math.min(el.offsetWidth, el.offsetHeight) / 4;
    };
    const follow = (e: MouseEvent) => {
      [x, y] = [e.clientX, e.clientY];
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => clip(50));
    };

    measure();
    window.addEventListener("resize", measure, { signal });
    document.addEventListener("mouseenter", follow, { signal });
    document.addEventListener("mousemove", follow, { signal });
    document.addEventListener(
      "mouseleave",
      () => {
        cancelAnimationFrame(frame);
        clip(500, x, y, 0);
      },
      { signal }
    );
    el.addEventListener("click", () => clip(500), { signal });
    el.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        radius = Math.max(10, radius + (e.deltaY > 0 ? 10 : -10));
        clip(200);
      },
      { signal, passive: false }
    );
    return () => {
      abort.abort();
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div
      ref={mask}
      className={styles.mask}
      data-full={full || undefined}
      style={shown ? { backgroundImage: `url("${imageUrl(shown.info.idx)}")` } : undefined}
      onClick={() => setFull(!full)}
    >
      {shown && (
        <div className={styles.info}>
          <span>
            {shown.info.idx} / {shown.count}
          </span>
          <span className={styles.name}>{shown.info.name}</span>
          <span>{shown.info.path}</span>
          <span>{formatDate(shown.info.modified, "yyyy-MM-dd")}</span>
        </div>
      )}
    </div>
  );
}
