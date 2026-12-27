"use client";

import { useEffect, useRef, useState } from "react";
import { formatDate, prettySize } from "../../_lib/format";
import { getImageAll, imageUrl } from "../../_lib/query";
import type { ImageInfo } from "../../_lib/types";
import { accentColor } from "./images";
import styles from "./ImagePage.module.css";

interface Folder {
  /** 맨 위부터 이 폴더까지의 경로 */
  key: string;
  name: string;
  /** 이 폴더에 바로 든 사진 */
  images?: ImageInfo[];
  children: Folder[];
}

/** 사진 목록을 경로순 폴더 나무로 만든다 */
function toTree(list: ImageInfo[]): Folder[] {
  const byPath = new Map<string, ImageInfo[]>();
  for (const image of list) {
    const group = byPath.get(image.path);
    if (group) group.push(image);
    else byPath.set(image.path, [image]);
  }
  const roots: Folder[] = [];
  const folders = new Map<string, Folder>();
  // 상위 폴더가 하위 폴더보다 먼저 오게 구분 문자를 붙여 비교한다
  const entries = [...byPath].sort((a, b) => (`${a[0]},` < `${b[0]},` ? -1 : 1));
  for (const [path, images] of entries) {
    let siblings = roots;
    let key = "";
    path.split("\\").forEach((name, i, parts) => {
      key = i === 0 ? name : `${key}\\${name}`;
      let folder = folders.get(key);
      if (!folder) {
        folder = { key, name, children: [] };
        folders.set(key, folder);
        siblings.push(folder);
      }
      if (i === parts.length - 1) folder.images = images;
      siblings = folder.children;
    });
  }
  return roots;
}

/** 폴더별로 보기 — 오른쪽 폴더 나무에서 고른 폴더의 사진을 바둑판으로 늘어놓는다 */
export default function ImagePage() {
  const [tree, setTree] = useState<Folder[]>([]);
  const [selected, setSelected] = useState<Folder | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [size, setSize] = useState(200);
  const [preview, setPreview] = useState<ImageInfo | null>(null);
  const [shadow, setShadow] = useState<string>();
  /** 폴더 나무 너비. null 이면 처음 배치 */
  const [sideWidth, setSideWidth] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ x: number; width: number } | null>(null);
  const grid = useRef<HTMLElement>(null);
  const aside = useRef<HTMLElement>(null);

  useEffect(() => {
    let live = true;
    getImageAll()
      .then((list) => {
        if (live) setTree(toTree(list));
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!drag) return;
    const move = (e: MouseEvent) =>
      setSideWidth(Math.max(100, drag.width - (e.clientX - drag.x) + 4));
    const up = () => setDrag(null);
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
    document.documentElement.style.cursor = "col-resize";
    return () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      document.documentElement.style.cursor = "";
    };
  }, [drag]);

  const resize = (step: number) => {
    const max = Math.ceil((grid.current?.clientWidth ?? 0) / 50) * 50;
    setSize(Math.min(max, Math.max(100, size + step)));
  };

  const toggleFold = (key: string) => {
    const next = new Set(folded);
    if (!next.delete(key)) next.add(key);
    setFolded(next);
  };

  const renderFolder = (folder: Folder) => {
    const hasChild = folder.children.length > 0;
    const isFolded = folded.has(folder.key);
    return (
      <div key={folder.key} title={folder.key}>
        <p>
          <span
            className={hasChild ? (isFolded ? styles.closed : styles.open) : styles.leaf}
            onClick={hasChild ? () => toggleFold(folder.key) : undefined}
          >
            {hasChild ? (isFolded ? "📁" : "📂") : "🗂️"}
          </span>
          <button
            type="button"
            data-active={selected?.key === folder.key || undefined}
            onClick={() => {
              if (!folder.images) return;
              setSelected(folder);
              setPreview(null);
            }}
          >
            {folder.name}
            {folder.images && <i> ({folder.images.length})</i>}
          </button>
        </p>
        {!isFolded && folder.children.map(renderFolder)}
      </div>
    );
  };

  return (
    <div className={styles.page}>
      <header>
        <span>{selected?.images?.[0]?.path ?? "Image path"}</span>
        <span className={styles.count}>
          {selected?.images ? (
            <>
              {selected.images.length} <small>images</small>
            </>
          ) : (
            "Image count"
          )}
        </span>
        <button type="button" title="크게" onClick={() => resize(50)}>
          ┼
        </button>
        <button type="button" title="작게" onClick={() => resize(-50)}>
          ━
        </button>
      </header>
      <div
        className={styles.body}
        style={sideWidth === null ? undefined : { gridTemplateColumns: `1fr 5px ${sideWidth}px` }}
      >
        {/* 폴더가 바뀌면 새로 그려 맨 위부터 보인다 */}
        <div key={selected?.key} className={styles.scroll}>
          <article
            ref={grid}
            style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${size}px, 1fr))` }}
          >
            {selected?.images?.map((image) => (
              // eslint-disable-next-line @next/next/no-img-element -- 원본 그림을 그대로 줄여 보인다
              <img
                key={image.idx}
                src={imageUrl(image.idx)}
                alt={image.name}
                loading="lazy"
                style={{ width: size, height: size }}
                title={`#${image.idx} - ${image.name} - ${prettySize(image.length).join(" ")} - ${formatDate(image.modified, "yyyy-MM-dd")}`}
                onClick={() => {
                  setShadow(undefined);
                  setPreview(image);
                }}
              />
            ))}
          </article>
        </div>
        <div
          className={styles.resizer}
          data-resizing={drag ? true : undefined}
          onMouseDown={(e) => {
            e.preventDefault();
            setDrag({ x: e.clientX, width: aside.current?.clientWidth ?? 300 });
          }}
        />
        <aside ref={aside}>
          <div className={styles.root}>{tree.map(renderFolder)}</div>
        </aside>
      </div>
      {preview && (
        <div
          className={styles.preview}
          style={{ right: sideWidth ?? 300 }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setPreview(null);
          }}
        >
          <div className={styles.frame}>
            {/* eslint-disable-next-line @next/next/no-img-element -- 원본 그림을 보인다 */}
            <img
              key={preview.idx}
              src={imageUrl(preview.idx)}
              crossOrigin="anonymous"
              alt={preview.name}
              style={{ boxShadow: shadow }}
              onLoad={(e) => setShadow(`0.25rem 0.5rem 2rem 0 ${accentColor(e.currentTarget)}`)}
            />
            <div className={styles.info}>
              <span>#{preview.idx}</span>
              <span>{preview.name}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
