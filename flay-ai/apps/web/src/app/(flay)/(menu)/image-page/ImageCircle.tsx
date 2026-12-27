"use client";

import { useEffect, useRef, useState } from "react";
import { formatDate, randomInt } from "../../_lib/format";
import { getImage, getImageCount, imageUrl } from "../../_lib/query";
import { accentColor, openSmallImagePopup, preloadImage } from "./images";
import styles from "./ImageCircle.module.css";

const MIN_DELAY_MS = 5000;
const MIN_RESUME_MS = 100;
const GROW_MS = 3000;

/** 화면에 들어가는 가장 큰 원의 지름(rem) */
function availableRem(): number {
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Math.floor(Math.min(window.innerWidth, window.innerHeight) / root);
}

/** 숨 쉬는 원 안에 크기를 바꿔 가며 사진을 보인다. 마우스를 올리면 멈추고, 누르면 사진 창을 연다 */
export default function ImageCircle() {
  const [rem] = useState(availableRem);
  const circle = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = circle.current;
    if (!el) return;
    const abort = new AbortController();
    const { signal } = abort;
    let count = 0;
    let pool: number[] = [];
    let shown: number | null = null;
    let timer = 0;
    let delay = 0;
    let startedAt = 0;

    const wait = (ms: number) => {
      delay = ms;
      startedAt = Date.now();
      timer = window.setTimeout(next, ms);
    };

    const show = async (idx: number, size: number) => {
      const [info, image] = await Promise.all([getImage(idx), preloadImage(idx, true)]);
      if (signal.aborted || !info) return;
      shown = idx;
      el.style.setProperty("--breathe-color", accentColor(image));
      el.title = `${info.name}\n${info.path}\n${formatDate(info.modified)}`;
      el.style.backgroundImage = `url("${imageUrl(idx)}")`;
      el.style.width = el.style.height = `${size}rem`;
      el.animate(
        [{ transform: "scale(0.1)" }, { transform: "scale(1.05)" }, { transform: "scale(1)" }],
        { duration: GROW_MS, easing: "ease-in-out" }
      );
    };

    function next() {
      if (pool.length === 0) pool = Array.from({ length: count }, (_, i) => i);
      const size = rem / 2 + randomInt(0, rem - 1) / 2;
      show(pool.splice(randomInt(0, pool.length), 1)[0], size).catch(console.error);
      wait(MIN_DELAY_MS + (size % 10) * 1000);
    }

    let paused = false;
    const pause = () => {
      if (!timer || paused) return;
      paused = true;
      clearTimeout(timer);
      delay = Math.max(0, delay - (Date.now() - startedAt));
      el.style.animationPlayState = "paused";
    };
    const resume = () => {
      if (!paused) return;
      paused = false;
      el.style.animationPlayState = "";
      wait(delay > 0 ? delay : MIN_RESUME_MS);
    };

    el.addEventListener("mouseenter", pause, { signal });
    el.addEventListener("mouseleave", resume, { signal });
    el.addEventListener(
      "click",
      () => {
        if (shown !== null) openSmallImagePopup(shown);
        resume();
      },
      { signal }
    );
    getImageCount()
      .then((size) => {
        if (signal.aborted || size === 0) return;
        count = size;
        next();
      })
      .catch(console.error);

    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [rem]);

  return (
    <div className={styles.host} style={{ width: `${rem}rem`, height: `${rem}rem` }}>
      <div
        ref={circle}
        className={styles.circle}
        style={{ width: `${rem - 1}rem`, height: `${rem - 1}rem` }}
      />
    </div>
  );
}
