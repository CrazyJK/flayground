/** 나중에 볼 작품을 담아 두는 바구니. 브라우저에 품번만 저장하고 모든 창이 함께 쓴다. */
import { useSyncExternalStore } from "react";
import { notify } from "./notify";

const KEY = "flay-basket";
const listeners = new Set<() => void>();
let cache: { raw: string; list: string[] } = { raw: "", list: [] };

/** 담긴 품번 목록(담은 순서). 바뀌지 않으면 같은 배열을 돌려준다 */
export function getBasket(): string[] {
  const raw = localStorage.getItem(KEY) ?? "";
  if (raw !== cache.raw) cache = { raw, list: raw.split(",").filter(Boolean) };
  return cache.list;
}

function save(list: string[], message: string) {
  localStorage.setItem(KEY, list.join(","));
  listeners.forEach((listener) => listener());
  notify(message);
}

/** 담기. 이미 있으면 맨 뒤로 옮긴다 */
export function addToBasket(opus: string): void {
  const list = [...getBasket().filter((o) => o !== opus), opus];
  save(list, `바구니에 담음: ${opus} (${list.length}편)`);
}

/** 빼기. 담겨 있지 않으면 아무 일도 하지 않는다 */
export function removeFromBasket(opus: string): void {
  if (!getBasket().includes(opus)) return;
  const list = getBasket().filter((o) => o !== opus);
  save(list, `바구니에서 뺌: ${opus} (${list.length}편)`);
}

/** 비우기 */
export const clearBasket = (): void => save([], "바구니를 비웠습니다");

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** 담긴 품번 목록. 다른 창에서 바꿔도 따라 바뀐다 */
export const useBasket = (): string[] => useSyncExternalStore(subscribe, getBasket);
