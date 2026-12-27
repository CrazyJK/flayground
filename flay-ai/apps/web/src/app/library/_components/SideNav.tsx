"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import ThemeToggle from "../../_components/ThemeToggle";
import { readStored, writeStored } from "../_lib/storage";
import { MENU } from "./menu";
import SideNavTools from "./SideNavTools";
import styles from "./SideNav.module.css";

const PIN_KEY = "SideNavBar.pin";

/**
 * 라이브러리 왼쪽 메뉴. 화면 왼쪽 위 구석에 마우스를 올리면 나오고, 빈 곳을 누르면 고정된다.
 * 항목 옆의 ↗ 는 그 화면을 새 창으로 연다.
 */
export default function SideNav() {
  const pathname = usePathname();
  const [pinned, setPinned] = useState(() => readStored(PIN_KEY, false));

  const togglePin = (e: React.MouseEvent) => {
    if ((e.target as Element).closest("a, button, label, input, canvas")) return;
    setPinned(!pinned);
    writeStored(PIN_KEY, !pinned);
  };

  return (
    <>
      <div className={styles.opener} />
      <nav
        data-nowheel
        className={styles.nav}
        data-pinned={pinned || undefined}
        title={pinned ? undefined : "빈 곳을 누르면 고정"}
        onClick={togglePin}
      >
        <header>
          <Link href="/library">flay ground</Link>
        </header>
        <ul>
          {MENU.map((item, i) =>
            item ? (
              <li key={item.href} data-active={pathname === item.href || undefined}>
                <Link href={item.href}>{item.label}</Link>
                <button
                  type="button"
                  title="새 창으로 열기"
                  onClick={() => window.open(item.href, item.label, "width=800,height=1000")}
                >
                  ↗
                </button>
              </li>
            ) : (
              <li key={i} className={styles.gap} />
            )
          )}
        </ul>
        <footer>
          <SideNavTools />
          <ThemeToggle />
        </footer>
      </nav>
    </>
  );
}
