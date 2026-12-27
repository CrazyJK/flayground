"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Grid, GridControl, useGridColumn } from "../../_components/GridControl";
import { TrashIcon } from "../../_components/icons";
import { clearBasket, removeFromBasket, useBasket } from "../../_lib/basket";
import { coverUrl } from "../../_lib/client";
import { isBlank, randomInt } from "../../_lib/format";
import { showConfirm } from "../../_lib/notify";
import { popupActress, popupFlay, popupTag } from "../../_lib/popup";
import { getFlayList } from "../../_lib/query";
import type { Flay } from "../../_lib/types";
import styles from "./basket.module.css";

/** 등급처럼 작품마다 붙어 보일 필요가 없는 태그 */
const HIDDEN_TAGS = [50, 63, 64, 65, 66];

const APPEAR_GAP_MS = 30;
const APPEAR: Keyframe[] = [
  { transform: "scale(0.9)", opacity: 0.5 },
  { transform: "scale(1.1)", opacity: 0.3 },
  { transform: "scale(1)", opacity: 1 },
];
/** 작품 창을 열 때 — 커지며 사라진다 */
const OPEN: Keyframe[] = [
  { transform: "scale(1)", opacity: 1 },
  { transform: "scale(1.3)", opacity: 0.9 },
  { transform: "scale(1.8)", opacity: 0.7 },
  { transform: "scale(2.5)", opacity: 0.3 },
  { transform: "scale(3)", opacity: 0 },
];
/** 바구니에서 뺄 때 — 작아지며 사라진다 */
const REMOVE: Keyframe[] = [
  { transform: "scale(1)", opacity: 1 },
  { transform: "scale(0.8)", opacity: 0.2 },
  { transform: "scale(0)", opacity: 0 },
];

/** 바구니에 담긴 작품을 나중에 담은 것부터 불러온다. 없는 작품은 바구니에서 뺀다 */
function useBasketFlays(): Flay[] {
  const basket = useBasket();
  const [found, setFound] = useState<Map<string, Flay>>(new Map());
  useEffect(() => {
    // 빈 목록을 보내면 서버가 모든 작품을 돌려준다
    if (basket.length === 0) return;
    let live = true;
    getFlayList(basket)
      .then((list) => {
        if (!live) return;
        const next = new Map(list.map((flay) => [flay.opus, flay]));
        setFound(next);
        basket.filter((opus) => !next.has(opus)).forEach(removeFromBasket);
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, [basket]);
  return useMemo(
    () => basket.toReversed().flatMap((opus) => found.get(opus) ?? []),
    [basket, found]
  );
}

/** 사라지는 효과를 보인 뒤 바구니에서 뺀다 */
async function takeOut(
  item: HTMLElement,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions
) {
  item.style.zIndex = "2";
  await item.animate(keyframes, { ...options, fill: "forwards" }).finished;
  removeFromBasket(item.dataset.opus!);
}

/** 바구니에서 빼면서 작품 창을 연다 */
async function openItem(item: HTMLElement) {
  await takeOut(item, OPEN, { duration: 600, easing: "ease-in-out" });
  popupFlay(item.dataset.opus!);
}

const itemOf = (element: Element) => element.closest<HTMLElement>("[data-opus]")!;

/** 바구니에 담긴 작품 한 칸 */
function BasketItem({ flay, hidden }: { flay: Flay; hidden: boolean }) {
  const { opus, title, actressList, video } = flay;
  return (
    <article className={styles.item} data-opus={opus} hidden={hidden}>
      <div className={styles.cover} style={{ backgroundImage: `url("${coverUrl(opus)}")` }}>
        {!isBlank(video.comment) && <p>{video.comment}</p>}
      </div>
      <button
        type="button"
        className={styles.title}
        title={title}
        onClick={(e) => void openItem(itemOf(e.currentTarget))}
      >
        {title}
      </button>
      <div className={styles.info}>
        <div>
          {actressList.length === 0 && "No actress"}
          {actressList.map((name) => (
            <button key={name} type="button" title="배우 창" onClick={() => popupActress(name)}>
              {name}
            </button>
          ))}
        </div>
        <div>
          {video.tags
            .filter((tag) => !HIDDEN_TAGS.includes(tag.id))
            .map((tag) => (
              <button key={tag.id} type="button" title="태그 창" onClick={() => popupTag(tag.id)}>
                {tag.name}
              </button>
            ))}
        </div>
      </div>
      <button
        type="button"
        title="바구니에서 빼기"
        className={styles.remove}
        onClick={(e) =>
          void takeOut(itemOf(e.currentTarget), REMOVE, { duration: 800, easing: "ease-out" })
        }
      >
        <TrashIcon />
      </button>
    </article>
  );
}

/** 바구니에 담아 둔 작품을 모아 보는 화면. 작품 창을 열면 바구니에서 빠진다 */
export default function BasketView() {
  const id = useId();
  const flays = useBasketFlays();
  const grid = useGridColumn();
  const listRef = useRef<HTMLDivElement>(null);
  const appeared = useRef(new WeakSet<Element>());
  const [showNames, setShowNames] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);

  const counts = new Map<string, number>();
  for (const name of flays.flatMap((flay) => flay.actressList)) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  // 고른 배우의 작품이 모두 빠지면 그 배우로는 거르지 않는다
  const active = checked.filter((name) => counts.has(name));
  const isShown = (flay: Flay) =>
    active.length === 0 || flay.actressList.some((name) => active.includes(name));

  // 새로 들어온 칸을 차례로 화면에 불러 보인다
  useEffect(() => {
    const fresh = [...listRef.current!.children].filter((item) => !appeared.current.has(item));
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      const item = fresh.shift();
      if (!item) return;
      appeared.current.add(item);
      item.scrollIntoView(false);
      item.animate(APPEAR, { duration: 600, easing: "ease" });
      timer = setTimeout(next, APPEAR_GAP_MS);
    };
    next();
    return () => clearTimeout(timer);
  }, [flays]);

  const openRandom = () => {
    const items = [...listRef.current!.querySelectorAll<HTMLElement>("[data-opus]:not([hidden])")];
    if (items.length > 0) void openItem(items[randomInt(0, items.length)]);
  };
  const empty = async () => {
    if (await showConfirm("바구니를 비웁니까?")) clearBasket();
  };

  return (
    <main className={styles.main}>
      <div className={styles.body}>
        {showNames && (
          <div className={styles.names}>
            {[...counts].map(([name, count]) => (
              <span key={name}>
                <input
                  type="checkbox"
                  id={`${id}${name}`}
                  checked={checked.includes(name)}
                  onChange={(e) =>
                    setChecked(
                      e.target.checked ? [...active, name] : active.filter((n) => n !== name)
                    )
                  }
                />
                <label htmlFor={`${id}${name}`}>
                  {name} <small style={{ fontSize: `calc(0.875rem + ${count}px)` }}>{count}</small>
                </label>
              </span>
            ))}
          </div>
        )}
        <Grid ref={listRef} column={grid.column} className={styles.list}>
          {flays.map((flay) => (
            <BasketItem key={flay.opus} flay={flay} hidden={!isShown(flay)} />
          ))}
        </Grid>
      </div>
      <footer className={styles.control}>
        <GridControl {...grid} />
        <button type="button" title="아무거나 하나 열기" onClick={openRandom}>
          {flays.filter(isShown).length} Flay
        </button>
        <button
          type="button"
          title="배우 이름으로 거르기"
          aria-expanded={showNames}
          onClick={() => setShowNames(!showNames)}
        >
          {counts.size} Actress
        </button>
        <button type="button" title="모두 비우기" onClick={() => void empty()}>
          <TrashIcon />
        </button>
      </footer>
    </main>
  );
}
