"use client";

import { useEffect, useMemo, useState } from "react";
import EChart from "../../_components/EChart";
import { useWindowSize } from "../../_lib/hooks";
import { notify } from "../../_lib/notify";
import { popupActress, popupFlay, popupStudio, popupTag } from "../../_lib/popup";
import { getFlayAll, getFlayListByScore } from "../../_lib/query";
import { bubbleOption, buildBubbles, circleCover, type Bubble, type MapTab } from "./bubbles";
import styles from "./flay-map.module.css";

const TABS: { key: MapTab; label: string; unit: string }[] = [
  { key: "studio", label: "Studio", unit: "스튜디오" },
  { key: "actress", label: "Actress", unit: "배우" },
  { key: "tag", label: "Tag", unit: "태그" },
  { key: "flay", label: "Flay", unit: "" },
];
const NO_KEYWORD: Record<MapTab, string> = { studio: "", actress: "", tag: "", flay: "" };
const SEARCH_DELAY_MS = 200;

/** 원을 눌렀을 때 그 이름의 창을 연다 */
function openBubble(tab: MapTab, { name, tagId, flays }: Bubble) {
  if (tab === "studio") popupStudio(name);
  else if (tab === "actress") popupActress(name);
  else if (tab === "tag") popupTag(tagId!);
  else popupFlay(flays[0].opus);
}

/**
 * 한 탭의 원들. 화면 전체에 깔리고 보는 탭만 나타난다.
 * @param keyword 이름에 이 글이 든 원만 보인다(소문자)
 * @param covers 품번 → 동그란 커버(작품 탭에만)
 */
function BubbleMap({
  tab,
  bubbles,
  keyword,
  covers,
  active,
}: {
  tab: MapTab;
  bubbles: Bubble[];
  keyword: string;
  covers: Map<string, string> | null;
  active: boolean;
}) {
  const size = useWindowSize();
  const option = useMemo(() => {
    const found = bubbles.filter(({ name }) => name.toLowerCase().includes(keyword));
    return bubbleOption(found, covers, size);
  }, [bubbles, keyword, covers, size]);
  return (
    <div className={styles.map} data-active={active || undefined}>
      <EChart
        option={option}
        onClick={({ data }) => openBubble(tab, (data as unknown as { bubble: Bubble }).bubble)}
        className="h-full w-full"
      />
    </div>
  );
}

/** 제작사·배우·태그별 작품 수와 점수가 높은 작품을 원의 크기로 견주는 지도 */
export default function FlayMapView() {
  const [bubbles, setBubbles] = useState<Record<MapTab, Bubble[]> | null>(null);
  const [covers, setCovers] = useState(() => new Map<string, string>());
  const [tab, setTab] = useState<MapTab>("studio");
  const [typed, setTyped] = useState(NO_KEYWORD);
  const [applied, setApplied] = useState(NO_KEYWORD);

  useEffect(() => {
    let live = true;
    const load = async () => {
      const loaded = buildBubbles(
        ...(await Promise.all([getFlayAll(), getFlayListByScore("desc")]))
      );
      if (!live) return;
      setBubbles(loaded);
      const opusList = loaded.flay.map(({ flays }) => flays[0].opus);
      const images = await Promise.all(
        opusList.map(async (opus) => [opus, await circleCover(opus)] as const)
      );
      if (live) setCovers(new Map(images.filter((entry): entry is [string, string] => !!entry[1])));
    };
    load().catch((error) => {
      console.error(error);
      if (live) notify("작품을 불러오지 못했습니다", true);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setApplied(typed), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  const count = bubbles?.[tab].length ?? 0;
  const unit = TABS.find(({ key }) => key === tab)!.unit;
  return (
    <main className="fixed inset-0 overflow-hidden">
      {bubbles &&
        TABS.map(({ key }) => (
          <BubbleMap
            key={key}
            tab={key}
            bubbles={bubbles[key]}
            keyword={applied[key].trim().toLowerCase()}
            covers={key === "flay" ? covers : null}
            active={key === tab}
          />
        ))}
      <div className={styles.controls}>
        <div role="tablist">
          {TABS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={key === tab}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          type="search"
          autoComplete="off"
          aria-label="이름으로 찾기"
          placeholder={
            bubbles ? (tab === "flay" ? `상위 ${count}개 검색...` : `${count} ${unit} 검색...`) : ""
          }
          value={typed[tab]}
          onChange={(e) => setTyped({ ...typed, [tab]: e.target.value })}
        />
      </div>
    </main>
  );
}
