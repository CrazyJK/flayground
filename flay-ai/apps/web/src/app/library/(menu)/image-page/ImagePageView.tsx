"use client";

import { useState } from "react";
import { readStored, writeStored } from "../../_lib/storage";
import ImageCircle from "./ImageCircle";
import ImageFall from "./ImageFall";
import ImageMask from "./ImageMask";
import ImageOne from "./ImageOne";
import ImagePage from "./ImagePage";
import ImageSequence from "./ImageSequence";
import ImageThumbnail from "./ImageThumbnail";
import styles from "./ImagePageView.module.css";

const STORE_KEY = "imagePageActiveIndex";

const TABS = [
  { name: "One", View: ImageOne },
  { name: "Page", View: ImagePage },
  { name: "Fall", View: ImageFall },
  { name: "Circle", View: ImageCircle },
  { name: "Mask", View: ImageMask },
  { name: "Thumbnail", View: ImageThumbnail },
  { name: "Sequence", View: ImageSequence },
];

/** 위쪽에 마우스를 올리면 탭 줄이 보인다. 보고 있는 탭만 그려 다른 탭의 타이머·리스너는 멈춘다 */
export default function ImagePageView() {
  const [active, setActive] = useState(() => {
    const index = readStored(STORE_KEY, 0);
    return TABS[index] ? index : 0;
  });
  const { View } = TABS[active];

  return (
    <>
      <header role="tablist" className={styles.tabs}>
        {TABS.map(({ name }, i) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={i === active}
            // 초점이 남으면 Space 단축키가 탭 버튼까지 누른다
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setActive(i);
              writeStored(STORE_KEY, i);
            }}
          >
            {name}
          </button>
        ))}
      </header>
      <main className={styles.main}>
        <View />
      </main>
    </>
  );
}
