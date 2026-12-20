"use client";

import { useEffect, useSyncExternalStore } from "react";

type Theme = "system" | "light" | "dark";
const STORAGE_KEY = "flayai-theme";
// 클릭 순회 순서: 시스템 → 라이트 → 다크 → 시스템 …
const ORDER: Theme[] = ["system", "light", "dark"];

// 선택 테마를 실제 <html>.dark / color-scheme 에 반영
function applyTheme(t: Theme) {
  const dark =
    t === "dark" || (t === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const el = document.documentElement;
  el.classList.toggle("dark", dark);
  el.style.colorScheme = dark ? "dark" : "light";
}

// localStorage 기반 초소형 외부 스토어 — 탭 간(storage 이벤트) + 같은 탭(수동 통지) 동기화
const listeners = new Set<() => void>();
function subscribe(cb: () => void) {
  listeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}
function getSnapshot(): Theme {
  const t = window.localStorage.getItem(STORAGE_KEY) as Theme | null;
  return t && ORDER.includes(t) ? t : "system";
}
function getServerSnapshot(): Theme {
  return "system";
}
function setStoredTheme(t: Theme) {
  window.localStorage.setItem(STORAGE_KEY, t);
  applyTheme(t);
  listeners.forEach((l) => l());
}

/**
 * 다른 창에서 바꾼 테마를 이 창에 바로 적용한다 — 루트 레이아웃에 두어 테마 버튼이 없는 화면(팝업)까지 모두 따른다.
 * 테마가 "시스템"이면 OS 의 다크/라이트 변경도 따른다.
 * @returns 그리는 것 없음
 */
export function ThemeSync() {
  useEffect(() => {
    const apply = () => applyTheme(getSnapshot());
    // storage 이벤트는 같은 사이트의 다른 창이 localStorage 를 바꿨을 때만 온다
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY || e.key === null) apply();
    };
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    window.addEventListener("storage", onStorage);
    mq.addEventListener("change", apply);
    return () => {
      window.removeEventListener("storage", onStorage);
      mq.removeEventListener("change", apply);
    };
  }, []);
  return null;
}

const LABEL: Record<Theme, string> = { system: "시스템", light: "라이트", dark: "다크" };

function ThemeIcon({ theme }: { theme: Theme }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  if (theme === "light") {
    // 해
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
      </svg>
    );
  }
  if (theme === "dark") {
    // 달
    return (
      <svg {...common}>
        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
      </svg>
    );
  }
  // 모니터 (시스템)
  return (
    <svg {...common}>
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </svg>
  );
}

/** 헤더용 테마 순회 버튼 — 시스템/라이트/다크를 한 번 클릭마다 순환 선택. */
export default function ThemeToggle() {
  // 다른 창의 변경·OS 의 다크/라이트 변경을 색에 반영하는 일은 루트 레이아웃의 ThemeSync 가 한다
  const theme = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const cycle = () => {
    setStoredTheme(ORDER[(ORDER.indexOf(theme) + 1) % ORDER.length]);
  };

  return (
    <button
      type="button"
      onClick={cycle}
      title={`테마: ${LABEL[theme]} (클릭하여 전환)`}
      aria-label={`테마: ${LABEL[theme]}`}
      className="flex items-center text-muted-foreground hover:text-foreground"
    >
      <ThemeIcon theme={theme} />
    </button>
  );
}
