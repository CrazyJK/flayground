"use client";

import { useEffect, useRef } from "react";
import { randomInt } from "../../_lib/format";
import { getImageCount, imageUrl } from "../../_lib/query";
import styles from "./ImageSequence.module.css";

/** 투명도를 바꾸는 효과. 끝나거나 취소되면 넘어간다 */
async function fade(cell: Element, show: boolean, duration: number): Promise<void> {
  const frames = [{ opacity: 0.25 }, { opacity: 1 }];
  const animation = cell.animate(show ? frames : frames.reverse(), {
    duration,
    easing: "ease-in-out",
    fill: "forwards",
  });
  await animation.finished.catch(() => {});
}

/**
 * 한 번호에서 시작해 위 줄은 앞 번호, 아래 줄은 뒤 번호로 한 장씩 채운 뒤,
 * 가운데에서 바깥으로 돌아가며 사진을 바꾼다.
 */
export default function ImageSequence() {
  const root = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLElement>(null);
  const footer = useRef<HTMLElement>(null);

  useEffect(() => {
    const host = root.current;
    const top = header.current;
    const bottom = footer.current;
    if (!host || !top || !bottom) return;
    /** 값이 바뀌면 앞서 돌던 흐름은 멈춘다 */
    let generation = 0;
    let resizeTimer = 0;

    const createCell = (idx: number) => {
      const cell = document.createElement("div");
      cell.className = styles.cell;
      const image = cell.appendChild(document.createElement("img"));
      image.src = imageUrl(idx);
      image.alt = "";
      return cell;
    };
    const setImage = (cell: Element, idx: number) => {
      const image = cell.querySelector("img");
      if (image) image.src = imageUrl(idx);
    };

    const start = async () => {
      const mine = ++generation;
      const count = await getImageCount();
      if (mine !== generation) return;
      top.replaceChildren();
      bottom.replaceChildren();
      if (count === 0) return;

      const wrap = (i: number) => ((i % count) + count) % count;
      let startAt = randomInt(0, count);
      let offset = 0;

      // 줄이 화면 너비를 채울 때까지 양쪽에 한 장씩 더한다
      let right = 0;
      do {
        const before = createCell(wrap(startAt - offset));
        const after = createCell(wrap(startAt + offset));
        top.prepend(before);
        bottom.append(after);
        await Promise.all([fade(before, true, 1000), fade(after, true, 1000)]);
        if (mine !== generation) return;
        right = after.getBoundingClientRect().right;
        offset++;
      } while (host.clientWidth - right > 0.5);

      const above = Array.from(top.children);
      const below = Array.from(bottom.children);
      for (let column = 0; ; column = (column + 1) % below.length) {
        const pair = [above[below.length - column - 1], below[column]];
        pair.forEach((cell) => cell.classList.add(styles.current));
        await Promise.all(pair.map((cell) => fade(cell, false, 300)));
        if (mine !== generation) return;
        setImage(pair[0], wrap(startAt - offset));
        setImage(pair[1], wrap(startAt + offset));
        await Promise.all(pair.map((cell) => fade(cell, true, 700)));
        pair.forEach((cell) => cell.classList.remove(styles.current));
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (mine !== generation) return;
        if (++offset >= count) {
          offset = 0;
          startAt = randomInt(0, count);
        }
      }
    };
    const run = () => void start().catch(console.error);
    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(run, 300);
    };

    run();
    window.addEventListener("resize", onResize);
    return () => {
      generation++;
      clearTimeout(resizeTimer);
      window.removeEventListener("resize", onResize);
      top.replaceChildren();
      bottom.replaceChildren();
    };
  }, []);

  return (
    <div ref={root} className={styles.sequence}>
      <header ref={header} />
      <div />
      <footer ref={footer} />
    </div>
  );
}
