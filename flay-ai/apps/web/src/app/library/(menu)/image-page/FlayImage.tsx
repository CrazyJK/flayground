"use client";

import { useEffect, useState } from "react";
import { imageUrl } from "../../_lib/client";
import { getImage } from "../../_lib/query";
import type { ImageInfo } from "../../_lib/types";
import styles from "./FlayImage.module.css";

const LENS = 300;
const ZOOM = 2;

interface Props {
  idx: number;
  /** 마우스를 올리면 돋보기를 보일지 */
  magnifier?: boolean;
  /** 돋보기 테두리 색. 없으면 테두리를 그리지 않는다 */
  color?: string;
  className?: string;
  /** 사진과 정보를 다 받으면 부른다. 바뀌지 않는 함수를 넘긴다 */
  onInfo?: (info: ImageInfo, image: HTMLImageElement) => void;
}

/** 번호로 고른 사진. 원본보다 작게 보일 때는 돋보기를 쓸 수 있다 */
export default function FlayImage({ idx, magnifier = true, color, className, onInfo }: Props) {
  const [loaded, setLoaded] = useState<{ idx: number; image: HTMLImageElement } | null>(null);
  const [info, setInfo] = useState<ImageInfo | null>(null);
  const [lens, setLens] = useState<React.CSSProperties | null>(null);

  useEffect(() => {
    if (!loaded) return;
    let live = true;
    getImage(loaded.idx)
      .then((found) => {
        if (!live || !found) return;
        const { naturalWidth: width, naturalHeight: height } = loaded.image;
        const full = { ...found, width, height };
        setInfo(full);
        onInfo?.(full, loaded.image);
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, [loaded, onInfo]);

  useEffect(() => {
    const hide = () => setLens(null);
    window.addEventListener("resize", hide);
    return () => window.removeEventListener("resize", hide);
  }, []);

  const moveLens = (e: React.MouseEvent<HTMLSpanElement>) => {
    const box = e.currentTarget;
    const image = box.querySelector("img");
    if (!image) return;
    // 원본보다 크게 보이는 사진은 돋보기가 필요 없다
    if (box.offsetWidth > image.naturalWidth || box.offsetHeight > image.naturalHeight) {
      setLens(null);
      return;
    }
    const rect = box.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setLens({
      left: e.clientX - LENS / 2,
      top: e.clientY - LENS / 2,
      backgroundPosition: `${-x * ZOOM + LENS / 2}px ${-y * ZOOM + LENS / 2}px`,
      backgroundSize: `${box.offsetWidth * ZOOM}px ${box.offsetHeight * ZOOM}px`,
    });
  };

  const shown = info?.idx === idx ? info : null;

  return (
    <span
      className={`${styles.image} ${className ?? ""}`}
      style={lens ? { cursor: "none" } : undefined}
      onMouseMove={magnifier ? moveLens : undefined}
      onMouseLeave={() => setLens(null)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- 원본 크기 그대로 보인다 */}
      <img
        src={imageUrl(idx)}
        crossOrigin="anonymous"
        alt={
          shown
            ? `※ Idx: ${shown.idx}\n※ Path: ${shown.path}\n※ Name: ${shown.name}\n※ Size: ${shown.width} x ${shown.height}`
            : ""
        }
        onLoad={(e) => setLoaded({ idx, image: e.currentTarget })}
      />
      {lens && (
        <span
          aria-hidden
          className={styles.lens}
          style={{
            ...lens,
            width: LENS,
            height: LENS,
            backgroundImage: `url("${imageUrl(idx)}")`,
            border: color ? `3px solid ${color}` : undefined,
            boxShadow: color ? `0 0 10px ${color}` : undefined,
          }}
        />
      )}
    </span>
  );
}
