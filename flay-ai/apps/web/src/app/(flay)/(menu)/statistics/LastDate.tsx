import { memo, useMemo, useState } from "react";
import FlayMarker from "../../_components/FlayMarker";
import { formatDate } from "../../_lib/format";
import type { Flay } from "../../_lib/types";

const MODES: { label: string; dateOf: (flay: Flay) => number }[] = [
  { label: "Shot", dateOf: ({ video }) => video.likes[0] ?? 0 },
  { label: "Play", dateOf: ({ video }) => video.lastPlay },
  { label: "Access", dateOf: ({ video }) => video.lastAccess },
  { label: "Modified(V)", dateOf: ({ video }) => video.lastModified },
  { label: "Modified(F)", dateOf: ({ lastModified }) => lastModified },
];
const MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
const UNKNOWN = "unknown";

/** 작품들을 담은 테두리 상자 */
function Box({ legend, list = [] }: { legend: string; list?: Flay[] }) {
  return (
    <fieldset className="mx-0.5 min-w-0 border border-border px-1 pb-1">
      <legend className="px-2">{legend}</legend>
      <div className="flex flex-wrap content-start">
        {list.map((flay) => (
          <FlayMarker key={flay.opus} flay={flay} />
        ))}
      </div>
    </fieldset>
  );
}

/** 고른 날짜(좋아요·재생·접근·수정)의 해와 달로 랭크가 있는 작품을 나누어 보인다 */
export default memo(function LastDate({ list }: { list: Flay[] }) {
  const [mode, setMode] = useState(-1);
  const years = useMemo(() => {
    if (mode < 0) return [];
    const dated = list
      .filter((flay) => flay.video.rank > 0)
      .map((flay) => ({ flay, time: MODES[mode].dateOf(flay) }))
      .sort((a, b) => b.time - a.time);
    // 해(yyyy) → 달(MM) → 작품들. 날짜가 없으면 한데 모은다
    const byYear = new Map<string, Map<string, Flay[]>>();
    for (const { flay, time } of dated) {
      const [year, month] = formatDate(time, "yyyy-MM").split("-");
      const [y, m] = ["0000", "1970"].includes(year) ? [UNKNOWN, UNKNOWN] : [year, month];
      const months = byYear.get(y) ?? new Map<string, Flay[]>();
      byYear.set(y, months.set(m, [...(months.get(m) ?? []), flay]));
    }
    return [...byYear];
  }, [list, mode]);

  return (
    <>
      <div className="flex justify-center gap-4">
        {MODES.map(({ label }, i) => (
          <button
            key={label}
            type="button"
            aria-pressed={i === mode}
            className="aria-pressed:text-[var(--flay-active)]"
            onClick={() => setMode(i)}
          >
            {label}
          </button>
        ))}
      </div>
      {years.map(([year, months]) => (
        <section key={year} className="mb-4">
          <h3 className="px-2 text-sm font-bold">{year}</h3>
          {year === UNKNOWN ? (
            <Box legend={UNKNOWN} list={months.get(UNKNOWN)} />
          ) : (
            <div className="grid grid-cols-12">
              {MONTHS.map((month) => (
                <Box key={month} legend={month} list={months.get(month)} />
              ))}
            </div>
          )}
        </section>
      ))}
    </>
  );
});
