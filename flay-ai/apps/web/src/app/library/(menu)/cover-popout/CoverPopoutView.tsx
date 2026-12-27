"use client";

import { useEffect, useRef, useState } from "react";
import { coverUrl } from "../../_lib/client";
import { randomInt } from "../../_lib/format";
import { popupFlay } from "../../_lib/popup";
import { getOpusList } from "../../_lib/query";
import styles from "./cover-popout.module.css";

const COVER_RATIO = 269 / 400;
const MARGIN = 100;

interface Cover {
  turn: number;
  opus: string;
  style: React.CSSProperties;
  leaving?: boolean;
}

/** 다음 차례. 10초에서 30초 사이에서 아무렇게나 정한다 */
const nextTurn = (no: number) => ({ no, seconds: randomInt(10, 30) });

/** 커버를 놓을 크기·자리·기울기를 아무렇게나 정한다 */
function randomPlace(): React.CSSProperties {
  const { innerWidth, innerHeight } = window;
  const width = Math.min(1000, innerWidth / 2) + randomInt(0, MARGIN * 2);
  return {
    width,
    left: randomInt(MARGIN, innerWidth - width - MARGIN),
    top: randomInt(MARGIN, innerHeight - width * COVER_RATIO - MARGIN),
    "--angle": `${randomInt(-10, 10)}deg`,
  } as React.CSSProperties;
}

/** 아무 커버나 하나씩 튀어나오는 화면. 오른쪽 아래 고리가 다 줄면 다음 커버로 바뀌고, 커버를 누르면 작품 창이 열린다 */
export default function CoverPopoutView() {
  const [list, setList] = useState<string[]>([]);
  const [turn, setTurn] = useState(() => nextTurn(0));
  const [covers, setCovers] = useState<Cover[]>([]);
  // 아직 안 나온 품번. 다 나오면 처음부터 다시 고른다
  const unseen = useRef<string[]>([]);

  useEffect(() => {
    let live = true;
    getOpusList({ sort: "RELEASE" })
      .then((opusList) => {
        if (live) setList(opusList);
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (list.length === 0) return;
    let live = true;
    if (unseen.current.length === 0) unseen.current = [...list];
    const [opus] = unseen.current.splice(randomInt(0, unseen.current.length), 1);
    const image = new Image();
    image.src = coverUrl(opus);
    image
      .decode()
      .then(() => {
        if (live) setCovers((prev) => [...prev, { turn: turn.no, opus, style: randomPlace() }]);
      })
      .catch((error) => console.error("커버를 불러오지 못했습니다", opus, error));
    return () => {
      live = false;
    };
  }, [list, turn]);

  const next = () => {
    setCovers((prev) => prev.map((cover) => ({ ...cover, leaving: true })));
    setTurn(nextTurn(turn.no + 1));
  };

  return (
    <main className={styles.main}>
      {covers.map(({ turn: no, opus, style, leaving }) => (
        <button
          key={no}
          type="button"
          aria-label={`${opus} 작품 창 열기`}
          className={styles.cover}
          style={style}
          data-leaving={leaving}
          onClick={() => popupFlay(opus)}
          onAnimationEnd={() => {
            if (leaving) setCovers((prev) => prev.filter((cover) => cover.turn !== no));
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- 라이브러리 서버의 원본을 그대로 보인다 */}
          <img src={coverUrl(opus)} alt="" />
        </button>
      ))}
      {list.length > 0 && (
        <svg key={turn.no} viewBox="0 0 32 32" className={styles.countdown} aria-hidden>
          <circle cx="16" cy="16" r="10" />
          {/* 애니메이션이 끝나는 것을 시계로 쓴다. 창이 가려진 동안은 넘어가지 않는다 */}
          <circle
            cx="16"
            cy="16"
            r="10"
            pathLength="1"
            style={{ animationDuration: `${turn.seconds}s` }}
            onAnimationEnd={next}
          />
        </svg>
      )}
    </main>
  );
}
