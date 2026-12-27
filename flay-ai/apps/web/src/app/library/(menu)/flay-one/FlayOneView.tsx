"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import Condition from "../../_components/Condition";
import FlayArticle from "../../_components/FlayArticle";
import { randomInt } from "../../_lib/format";
import { useFullyFlay } from "../../_lib/hooks";
import { useLayer } from "../../_lib/layer";
import "./flay-one.css";

/** 조건에 맞는 작품을 아무거나 한 편씩 보이는 화면. 휠을 아래로 굴리면 다른 작품으로 넘어간다 */
export default function FlayOneView() {
  const all = useRef<string[]>([]);
  /** 아직 보이지 않은 품번. 다 보이면 처음부터 다시 고른다 */
  const rest = useRef<string[]>([]);
  const [opus, setOpus] = useState<string | null>(null);
  const { data, loading } = useFullyFlay(opus, true);
  const { open: playing } = useLayer();

  const showRandom = () => {
    if (all.current.length === 0) return;
    if (rest.current.length === 0) rest.current = [...all.current];
    setOpus(rest.current.splice(randomInt(0, rest.current.length), 1)[0]);
  };

  const onWheel = useEffectEvent((e: WheelEvent) => {
    if (loading || playing || e.ctrlKey || e.deltaY <= 0) return;
    if (e.target instanceof Element && e.target.closest("[data-nowheel]")) return;
    showRandom();
  });
  useEffect(() => {
    const listener = (e: WheelEvent) => onWheel(e);
    window.addEventListener("wheel", listener, { passive: true });
    return () => window.removeEventListener("wheel", listener);
  }, []);

  return (
    <main className="fixed inset-0 grid grid-rows-[minmax(4rem,auto)_1fr]">
      <header className="overflow-hidden">
        <Condition
          onFetch={(opusList) => {
            all.current = opusList;
            rest.current = [];
            showRandom();
          }}
        />
      </header>
      <section className="flay-one overflow-hidden">
        {data && <FlayArticle flay={data.flay} />}
      </section>
    </main>
  );
}
