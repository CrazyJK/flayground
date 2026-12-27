"use client";

import { useEffect, useRef, useState } from "react";
import { randomInt } from "../../_lib/format";
import { getImageCount, imageUrl } from "../../_lib/query";
import { openSmallImagePopup } from "./images";
import styles from "./ImageThumbnail.module.css";

/** 썸네일 크기(rem) */
const WIDTH = 15;
const HEIGHT = 20;
/** 그림을 바꾸는 시점과 바꾼 뒤 효과를 거두는 시점. 효과 길이의 절반 */
const HALF_MS = 600;
const ROW_DELAY_MS = 200;
const RANDOM_DELAY_MS = 50;

interface View {
  cols: number;
  /** 첫 칸의 사진 번호 */
  start: number;
  count: number;
  /** 칸마다 바꾸기 시작하는 시각(ms) */
  delays: number[];
  /** 그릴 때마다 늘어난다 */
  seq: number;
  /** 칸을 새로 만들 때 늘어난다 */
  epoch: number;
}

/** 썸네일 한 칸. 흐려졌다가 새 사진으로 돌아온다 */
function Cell({ idx, delay, seq }: { idx: number; delay: number; seq: number }) {
  const [image, setImage] = useState<{ idx: number | null; loaded: boolean }>({
    idx: null,
    loaded: false,
  });
  const [blurring, setBlurring] = useState(false);

  useEffect(() => {
    let swap = 0;
    const start = window.setTimeout(() => {
      setBlurring(true);
      setImage((prev) => ({ ...prev, loaded: false }));
      swap = window.setTimeout(
        // 같은 사진이면 load 가 다시 오지 않으므로 바로 보인다
        () => setImage((prev) => ({ idx, loaded: prev.idx === idx })),
        HALF_MS
      );
    }, delay);
    return () => {
      clearTimeout(start);
      clearTimeout(swap);
    };
  }, [idx, delay, seq]);

  useEffect(() => {
    if (!image.loaded) return;
    const timer = window.setTimeout(() => setBlurring(false), HALF_MS);
    return () => clearTimeout(timer);
  }, [image.loaded]);

  const settle = () => setImage((prev) => ({ ...prev, loaded: true }));

  return (
    // eslint-disable-next-line @next/next/no-img-element -- 원본 그림을 그대로 줄여 보인다
    <img
      src={image.idx === null ? undefined : imageUrl(image.idx)}
      alt={image.idx === null ? "" : `Image ${image.idx}`}
      className={`${image.loaded ? styles.loaded : ""} ${blurring ? styles.blurring : ""}`}
      onLoad={settle}
      onError={settle}
      onClick={() => {
        if (image.idx !== null) openSmallImagePopup(image.idx);
      }}
    />
  );
}

/**
 * 화면을 썸네일로 채우고 10~20초마다 다음 묶음으로 넘긴다.
 * 휠·← → 로 넘기고 R 무작위, Space 자동 넘김. 손대면 자동 넘김이 멈춘다.
 */
export default function ImageThumbnail() {
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View | null>(null);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const abort = new AbortController();
    const { signal } = abort;
    let count = 0;
    let start = 0;
    let cols = 0;
    let rows = 0;
    let seq = 0;
    let epoch = 0;
    let playing = false;
    let timer = 0;
    let resizeTimer = 0;

    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      cols = Math.floor(el.clientWidth / (WIDTH * rem));
      rows = Math.floor(el.clientHeight / (HEIGHT * rem));
      epoch++;
    };

    const render = (direction: "next" | "previous" | "random") => {
      const total = cols * rows;
      let delays: number[];
      if (direction === "random") {
        const order = Array.from({ length: total }, (_, i) => i);
        for (let i = order.length - 1; i > 0; i--) {
          const j = randomInt(0, i + 1);
          [order[i], order[j]] = [order[j], order[i]];
        }
        delays = new Array<number>(total);
        order.forEach((cell, at) => (delays[cell] = at * RANDOM_DELAY_MS));
      } else {
        delays = Array.from({ length: total }, (_, i) => {
          const row = Math.floor(i / cols);
          return (direction === "next" ? row : rows - 1 - row) * ROW_DELAY_MS;
        });
      }
      setView({ cols, start, count, delays, seq: ++seq, epoch });
    };

    const move = (step: 1 | -1) => {
      start = (((start + step * cols * rows) % count) + count) % count;
      render(step > 0 ? "next" : "previous");
    };
    const stop = () => {
      playing = false;
      clearTimeout(timer);
    };
    const slide = () => {
      move(1);
      timer = window.setTimeout(slide, randomInt(10000, 20000));
    };
    const play = () => {
      if (playing) return;
      playing = true;
      slide();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (playing) {
        stop();
        if (e.code === "Space") return;
      }
      if (e.code === "ArrowLeft") move(-1);
      else if (e.code === "ArrowRight") move(1);
      else if (e.code === "KeyR") {
        start = randomInt(0, count);
        render("random");
      } else if (e.code === "Space") play();
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      stop();
      move(e.deltaY < 0 ? -1 : 1);
    };
    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        measure();
        render("next");
      }, 300);
    };

    getImageCount()
      .then((size) => {
        if (signal.aborted || size === 0) return;
        count = size;
        start = randomInt(0, count);
        window.addEventListener("keydown", onKeyDown, { signal });
        window.addEventListener("resize", onResize, { signal });
        el.addEventListener("wheel", onWheel, { signal, passive: false });
        measure();
        play();
      })
      .catch(console.error);

    return () => {
      abort.abort();
      stop();
      clearTimeout(resizeTimer);
    };
  }, []);

  return (
    <div ref={root} className={styles.gallery}>
      {view?.delays.map((delay, i) => (
        <Cell
          key={`${view.epoch}-${i}`}
          idx={(view.start + i) % view.count}
          delay={delay}
          seq={view.seq}
        />
      ))}
    </div>
  );
}
