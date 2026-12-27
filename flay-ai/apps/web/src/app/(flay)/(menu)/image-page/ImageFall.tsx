"use client";

import { useEffect, useRef, useState } from "react";
import { randomInt } from "../../_lib/format";
import { getImage, getImageCount, imageUrl } from "../../_lib/query";
import { openImagePopup, preloadImage } from "./images";
import styles from "./ImageFall.module.css";

const PANE_WIDTH = 360;
const INTERVAL_MS = 3000;
const PER_COLUMN = 9;

interface Item {
  key: number;
  idx: number;
  title: string;
  /** 칸을 다시 나눈 사진은 떨어지는 효과 없이 보인다 */
  settled: boolean;
}

/** 떨어진 사진 한 장. 그림을 읽으면 높이를 늘려 아래 사진을 밀어낸다 */
function FallItem({ item }: { item: Item }) {
  const [height, setHeight] = useState<string | number>(item.settled ? "auto" : 0);
  return (
    <div style={{ height }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- 원본 그림을 그대로 줄여 보인다 */}
      <img
        src={imageUrl(item.idx)}
        alt=""
        title={item.title}
        onLoad={(e) => {
          if (!item.settled) setHeight(`calc(${e.currentTarget.height}px + 1rem)`);
        }}
        onClick={(e) => {
          const { naturalWidth, naturalHeight } = e.currentTarget;
          openImagePopup(item.idx, `width=${naturalWidth}px,height=${naturalHeight}px`);
        }}
      />
    </div>
  );
}

/** 3초마다 사진이 한 장씩 떨어진다. Space 멈춤·재개, R 무작위, F 차례대로 */
export default function ImageFall() {
  const root = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState<Item[][]>([]);

  useEffect(() => {
    let live = true;
    let running = true;
    let random = false;
    let count = 0;
    let width = 0;
    let serial = 0;
    /** 아직 고르지 않은 칸·사진과 차례대로 고를 때의 자리 */
    let columnPool: number[] = [];
    let columnAt = 0;
    let imagePool: number[] = [];
    let imageAt = 0;
    let resizeTimer = 0;

    const layout = () => {
      width = Math.max(1, Math.round((root.current?.clientWidth ?? 0) / PANE_WIDTH));
      setColumns((prev) => {
        const next: Item[][] = Array.from({ length: width }, () => []);
        prev.flat().forEach((item, i) => next[i % width].push({ ...item, settled: true }));
        return next;
      });
    };

    const pickColumn = () => {
      if (columnPool.length === 0 || width < columnPool.length) {
        columnPool = Array.from({ length: width }, (_, i) => i);
        columnAt = 0;
      }
      if (random) columnAt = randomInt(0, columnPool.length);
      else if (columnAt >= columnPool.length) columnAt = 0;
      return columnPool.splice(columnAt, 1)[0];
    };

    const pickImage = () => {
      if (imagePool.length === 0) {
        imagePool = Array.from({ length: count }, (_, i) => i);
        imageAt = randomInt(0, imagePool.length);
      }
      if (random) imageAt = randomInt(0, imagePool.length);
      else if (imageAt >= imagePool.length) imageAt = 0;
      return imagePool.splice(imageAt, 1)[0];
    };

    const addImage = async () => {
      const column = pickColumn();
      const idx = pickImage();
      const [info] = await Promise.all([getImage(idx), preloadImage(idx)]);
      if (!live || !info) return;
      const item = {
        key: serial++,
        idx,
        title: `Idx: ${idx}\nName: ${info.name}\nPath: ${info.path}`,
        settled: false,
      };
      setColumns((prev) =>
        prev.map((list, i) => {
          const next = i === column % prev.length ? [item, ...list] : list;
          return next.length > PER_COLUMN ? next.slice(0, -1) : next;
        })
      );
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") running = !running;
      else if (e.code === "KeyR") random = true;
      else if (e.code === "KeyF") random = false;
    };
    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(layout, 300);
    };

    layout();
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("resize", onResize);
    getImageCount()
      .then((size) => {
        count = size;
      })
      .catch(console.error);
    const timer = window.setInterval(() => {
      if (running && count > 0) addImage().catch(console.error);
    }, INTERVAL_MS);

    return () => {
      live = false;
      clearInterval(timer);
      clearTimeout(resizeTimer);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return (
    <div ref={root} className={styles.fall}>
      {columns.map((list, i) => (
        <div key={i} className={styles.column}>
          {list.map((item) => (
            <FallItem key={item.key} item={item} />
          ))}
        </div>
      ))}
    </div>
  );
}
