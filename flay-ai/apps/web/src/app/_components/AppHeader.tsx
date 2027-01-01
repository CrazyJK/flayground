"use client";

import Link from "next/link";
import ThemeToggle from "./ThemeToggle";

// 전 페이지 공용 네비게이션 항목 (검색 헤더 기준) — 작품 화면(Flay), 컬렉션 검색 기능, 영상·이미지 도구, 관리자 순.
// 일기·대화는 컬렉션 도구가 아니라 사적 공간이라 NAV 에서 빼고 구분선 뒤에 따로 그린다(PRIVATE_NAV).
const NAV = [
  { key: "flay", href: "/", label: "Flay" },
  { key: "search", href: "/ai", label: "검색" },
  { key: "image", href: "/ai/image", label: "이미지" },
  { key: "face", href: "/ai/face", label: "얼굴" },
  { key: "labels", href: "/ai/labels", label: "라벨링" },
  { key: "subtitle", href: "/ai/subtitle", label: "자막" },
  { key: "agent", href: "/ai/agent", label: "에이전트" },
  { key: "video", href: "/ai/studio/video", label: "영상 편집" },
  { key: "photo", href: "/ai/studio/photo", label: "사진 편집" },
  { key: "edit", href: "/ai/studio/edit", label: "지시 편집" },
  { key: "merge", href: "/ai/studio/merge", label: "사진 합성" },
  { key: "motion", href: "/ai/studio/motion", label: "사진 → 영상" },
  { key: "portrait", href: "/ai/studio/portrait", label: "인물 뽑기" },
  { key: "refine", href: "/ai/studio/portrait/refine", label: "얼굴 개선" },
  { key: "ico", href: "/ai/studio/ico", label: "ICO 만들기" },
  { key: "admin", href: "/ai/admin", label: "관리자" },
] as const;

// 사적 공간 링크 — icon 은 24x24 stroke 아이콘의 path(일기 = 책, 대화 = 말풍선)
const PRIVATE_NAV = [
  {
    key: "diary",
    href: "/ai/diary",
    label: "일기",
    icon: "M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20",
  },
  {
    key: "talk",
    href: "/ai/talk",
    label: "대화",
    icon: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  },
] as const;

export type NavKey = (typeof NAV)[number]["key"] | (typeof PRIVATE_NAV)[number]["key"];

/**
 * 모든 페이지 공통 상단 헤더.
 * 창 너비를 다 쓰고 상단에 고정(shrink-0)한다. 이름 중간에서는 줄을 바꾸지 않고, 창이 좁으면 항목 단위로 다음 줄에 넘긴다.
 * actions: 제목과 네비게이션 사이에 들어가는 페이지별 추가 버튼(예: 일기의 태그 버튼).
 */
export default function AppHeader({
  active,
  actions,
}: {
  active: NavKey;
  actions?: React.ReactNode;
}) {
  return (
    <header className="shrink-0 w-full px-4 py-4 border-b border-border flex items-baseline gap-2 font-sans whitespace-nowrap">
      <h1 className="text-lg font-semibold">flayAI</h1>
      {actions}
      <nav className="ml-auto flex flex-wrap items-center justify-end gap-2 text-xs">
        {NAV.map((n) => (
          <Link
            key={n.key}
            href={n.href}
            aria-current={n.key === active ? "page" : undefined}
            className={
              n.key === active
                ? "text-primary font-semibold"
                : "text-muted-foreground hover:text-foreground"
            }
          >
            {n.label}
          </Link>
        ))}
        <span aria-hidden className="h-3 w-px bg-border" />
        {PRIVATE_NAV.map((n) => (
          <Link
            key={n.key}
            href={n.href}
            aria-current={n.key === active ? "page" : undefined}
            className={`flex items-center gap-1 ${
              n.key === active ? "text-warning font-semibold" : "text-warning/70 hover:text-warning"
            }`}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d={n.icon} />
            </svg>
            {n.label}
          </Link>
        ))}
        <ThemeToggle />
      </nav>
    </header>
  );
}
