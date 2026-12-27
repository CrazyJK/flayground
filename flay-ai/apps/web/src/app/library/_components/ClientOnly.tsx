"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * 브라우저에서만 그린다. 라이브러리 화면은 저장된 설정과 창 크기로 처음 모양을 정하므로 미리 그려 둘 수 없다.
 */
export default function ClientOnly({ children }: { children: React.ReactNode }) {
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false
  );
  return ready ? children : null;
}
