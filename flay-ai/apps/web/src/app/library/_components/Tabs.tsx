"use client";

import { useState } from "react";
import styles from "./Tabs.module.css";

export interface TabItem {
  key: string;
  label: string;
  panel: React.ReactNode;
}

/**
 * 탭으로 나눈 화면. 한 번 연 탭은 다른 탭으로 가도 그대로 남는다.
 * @param items 탭 목록(첫 번째가 처음에 열린다)
 */
export default function Tabs({ items }: { items: TabItem[] }) {
  const [active, setActive] = useState(items[0].key);
  const [visited, setVisited] = useState<string[]>([active]);
  const open = (key: string) => {
    setActive(key);
    if (!visited.includes(key)) setVisited([...visited, key]);
  };
  return (
    <div className={styles.tabs}>
      <div role="tablist" className={styles.list}>
        {items.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={key === active}
            onClick={() => open(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {items
        .filter(({ key }) => visited.includes(key))
        .map(({ key, panel }) => (
          <div key={key} role="tabpanel" hidden={key !== active} className={styles.panel}>
            {panel}
          </div>
        ))}
    </div>
  );
}
