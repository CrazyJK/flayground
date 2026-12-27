/** 화면 위에 겹쳐 재생하는 영상 창. 그리는 일은 `_components/VideoLayer.tsx` 가 한다. */
import { useSyncExternalStore } from "react";

interface LayerState {
  /** 재생할 품번 */
  opus: string | null;
  open: boolean;
}

let state: LayerState = { opus: null, open: false };
const listeners = new Set<() => void>();

function update(next: LayerState) {
  state = next;
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 작품을 화면 위에 겹쳐 재생한다. 같은 작품이면 멈춘 자리부터 이어진다 */
export const playInLayer = (opus: string): void => update({ opus, open: true });

/** 겹친 영상을 감추고 멈춘다 */
export const closeLayer = (): void => update({ ...state, open: false });

/** 겹친 영상의 상태 */
export const useLayer = (): LayerState => useSyncExternalStore(subscribe, () => state);
