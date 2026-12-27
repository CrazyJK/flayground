import { memo } from "react";
import type { Flay } from "../../_lib/types";
import styles from "./statistics.module.css";

const HEIGHT = 500;
const RANKS = [-1, 0, 1, 2, 3, 4, 5];

/**
 * 값의 분포를 막대로 보인다. 막대에 마우스를 올리면 개수와 비율이 나온다.
 * @param values 작품마다의 값
 * @param bins 작품이 없어도 보일 값
 * @param label 값을 적는 방법
 */
function Histogram({
  title,
  values,
  bins = [],
  label,
}: {
  title: string;
  values: number[];
  bins?: number[];
  label: (value: number) => string;
}) {
  const total = values.length;
  if (total === 0) return null;
  const mean = values.reduce((sum, v) => sum + v, 0) / total;
  const deviation = Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / total);
  const sorted = values.toSorted((a, b) => a - b);
  const median = (sorted[Math.floor((total - 1) / 2)] + sorted[Math.floor(total / 2)]) / 2;

  const counts = new Map(bins.map((value) => [value, 0]));
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const max = Math.max(...counts.values());

  return (
    <section className={styles.histogram}>
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      <p className="mt-2 mb-5 text-sm text-muted-foreground">
        총 {total}개 | 평균: {mean.toFixed(2)} | 중앙값: {median.toFixed(2)} | 표준편차:{" "}
        {deviation.toFixed(2)}
      </p>
      <ol style={{ height: HEIGHT }}>
        {[...counts]
          .sort(([a], [b]) => a - b)
          .map(([value, count]) => (
            <li key={value}>
              <div
                data-zero={count === 0 || undefined}
                style={{ height: (count / max) * (HEIGHT - 50) + 4 }}
              >
                <span>
                  {count}개 ({parseFloat(((count / total) * 100).toFixed(1))}%)
                </span>
              </div>
              {label(value)}
            </li>
          ))}
      </ol>
    </section>
  );
}

/** 보유 작품 전체의 재생 횟수와 랭크 분포. 위쪽의 기간·보관 조건은 따르지 않는다 */
export default memo(function Histograms({ list }: { list: Flay[] }) {
  return (
    <>
      <Histogram
        title="재생 횟수 분포"
        values={list.map(({ video }) => video.play)}
        label={(play) => `${play}회`}
      />
      <Histogram
        title="랭크 분포"
        values={list.map(({ video }) => video.rank)}
        bins={RANKS}
        label={(rank) => `랭크 ${rank}`}
      />
    </>
  );
});
