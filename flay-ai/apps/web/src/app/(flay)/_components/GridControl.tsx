"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import { readStored, writeStored } from "../_lib/storage";
import styles from "./GridControl.module.css";

/**
 * 격자의 열 수를 화면마다 기억한다.
 * @param max 고를 수 있는 가장 많은 열 수(처음 값)
 * @returns `column` 과 고르는 슬라이더에 줄 값
 */
export function useGridColumn(max = 7) {
  const key = `grid-control${usePathname().replaceAll("/", "_")}`;
  const [column, setStored] = useState(() => Math.min(readStored(key, max), max));
  const setColumn = (value: number) => {
    setStored(value);
    writeStored(key, value);
  };
  return { column, setColumn, max };
}

/** 격자 열 수 슬라이더. `useGridColumn` 의 결과를 그대로 받는다 */
export function GridControl({ column, setColumn, max }: ReturnType<typeof useGridColumn>) {
  return (
    <label className={styles.control} title="열 수">
      <input
        type="range"
        min={1}
        max={max}
        value={column}
        onChange={(e) => setColumn(Number(e.target.value))}
      />
      {column}
    </label>
  );
}

/** 작품 카드를 늘어놓는 격자. 한 칸은 340px 를 넘지 않는다 */
export function Grid({
  column,
  className = "",
  ...props
}: { column: number } & React.ComponentProps<"div">) {
  return (
    <div
      className={`${styles.grid} ${className}`}
      style={{
        gridTemplateColumns: `repeat(auto-fill, minmax(calc((100% - ${column} * 0.75rem) / ${column}), 340px))`,
      }}
      {...props}
    />
  );
}
