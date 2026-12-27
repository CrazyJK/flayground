"use client";

import { useCallback, useEffect, useState } from "react";
import { randomInt } from "../../_lib/format";
import { getImageCount } from "../../_lib/query";
import type { ImageInfo } from "../../_lib/types";
import FlayImage from "./FlayImage";
import { accentColor } from "./images";
import styles from "./ImageOne.module.css";

const SECONDS = 10;

/** 한 장씩 보기 — 10초마다 넘기고, 누르면 자동 넘김을 켜고 끈다 */
export default function ImageOne() {
  const [count, setCount] = useState(0);
  const [idx, setIdx] = useState(0);
  const [random, setRandom] = useState(true);
  const [full, setFull] = useState(false);
  /** 0 이면 멈춤. 값이 바뀌면 카운트다운을 처음부터 다시 센다 */
  const [run, setRun] = useState(0);
  const [info, setInfo] = useState<ImageInfo | null>(null);
  const [color, setColor] = useState<string>();

  useEffect(() => {
    let live = true;
    getImageCount()
      .then((size) => {
        if (!live || size === 0) return;
        setCount(size);
        setIdx(randomInt(0, size));
        setRun(1);
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, []);

  const onInfo = useCallback((found: ImageInfo, image: HTMLImageElement) => {
    setInfo(found);
    setColor(accentColor(image));
  }, []);

  /** 키·휠 코드에 따라 다른 사진으로 옮긴다 */
  const go = (code: string) => {
    if (count === 0) return;
    if (code === "Space") setIdx(randomInt(0, count));
    else if (code === "Home") setIdx(0);
    else if (code === "End") setIdx(count - 1);
    else if (code === "ArrowUp" || code === "ArrowLeft")
      setIdx((i) => (i === 0 ? count - 1 : i - 1));
    else if (code === "ArrowDown" || code === "ArrowRight")
      setIdx((i) => (i === count - 1 ? 0 : i + 1));
  };

  const press = (action: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    action();
  };

  return (
    <div
      className={styles.one}
      tabIndex={0}
      onClick={() => setRun((r) => (r ? 0 : 1))}
      onWheel={(e) => go(e.deltaY > 0 ? "ArrowDown" : "ArrowUp")}
      onKeyUp={(e) => go(e.code)}
    >
      {count > 0 && (
        <FlayImage idx={idx} color={color} className={full ? styles.full : ""} onInfo={onInfo} />
      )}
      <footer>
        <div className={styles.info}>
          <span>{info?.idx}</span>
          <span>{info?.path}</span>
          <span>{info?.name}</span>
          <span>{info && `${info.width} x ${info.height}`}</span>
          <button type="button" className={styles.view} onClick={press(() => setFull(!full))}>
            {full ? "fullsize" : "original"}
          </button>
          <button type="button" onClick={press(() => setRandom(!random))}>
            {random ? "random" : "forward"}
          </button>
          <button
            type="button"
            aria-label="카운트다운 다시 시작"
            onClick={press(() => setRun((r) => r + 1))}
          >
            <span
              key={run}
              className={styles.countdown}
              style={run ? { animationDuration: `${SECONDS}s` } : { animationName: "none" }}
              onAnimationEnd={() => {
                go(random ? "Space" : "ArrowRight");
                setRun((r) => r + 1);
              }}
            />
          </button>
        </div>
        <div className={styles.progress}>
          <div style={{ width: count ? `${((idx + 1) / count) * 100}%` : 0 }} />
        </div>
      </footer>
    </div>
  );
}
