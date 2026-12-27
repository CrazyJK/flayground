"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import * as action from "../../_lib/action";
import { useTitle } from "../../_lib/hooks";
import { getArchiveListByStudio, getFlayListByStudio, getStudio } from "../../_lib/query";
import { CheckList, FlayListPanel } from "../_components/FlayListPanel";
import {
  hasAnyTag,
  inPeriod,
  mergeFlays,
  summarizeRank,
  tagsOf,
  useFlayList,
  useInfo,
  useVersion,
} from "../_components/flayList";
import styles from "../_components/flay-list.module.css";

/** 제작사 정보를 고치고 그 작품을 등급 → 배우 → 태그 순으로 좁혀 보는 창 */
export default function StudioPopup() {
  const params = useSearchParams();
  const name = params.get("name") ?? "";
  const [start, end] = [params.get("s"), params.get("e")];
  useTitle(name);

  const version = useVersion((event) => event.type === "STUDIO" && event.data.name === name);
  const studio = useInfo(() => getStudio(name), version);
  const { flays, sync } = useFlayList(async () =>
    mergeFlays(...(await Promise.all([getFlayListByStudio(name), getArchiveListByStudio(name)])))
  );
  const [rank, setRank] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const [tagIds, setTagIds] = useState<number[]>([]);

  // 보관 작품은 수에만 넣고 카드로는 보이지 않는다
  const cards = flays.filter((flay) => !flay.archive && inPeriod(flay, start, end));
  const ranked = cards.filter((flay) => rank === "" || flay.video.rank === Number(rank));
  const acted = ranked.filter(
    (flay) => names.length === 0 || flay.actressList.some((actress) => names.includes(actress))
  );
  const shown = acted.filter((flay) => hasAnyTag(flay, tagIds));
  const actresses = [...new Set(ranked.flatMap((flay) => flay.actressList))].sort((a, b) =>
    a.localeCompare(b)
  );
  const { byRank, total, average } = summarizeRank(flays);

  const save = (e: React.MouseEvent<HTMLButtonElement>) => {
    const form = new FormData(e.currentTarget.form!);
    const get = (key: string) => String(form.get(key));
    action.run(
      action.patchStudio({
        name: get("name"),
        company: get("company"),
        homepage: get("homepage"),
      })
    );
  };

  return (
    <main>
      <header className={styles.header}>
        <form key={JSON.stringify(studio)} className={styles.row}>
          <input type="text" name="name" placeholder="name..." defaultValue={studio?.name} />
          <input
            type="text"
            name="company"
            placeholder="company..."
            defaultValue={studio?.company}
          />
          <input
            type="text"
            name="homepage"
            placeholder="homepage..."
            defaultValue={studio?.homepage}
          />
          <select
            title="등급"
            value={rank}
            onChange={(e) => {
              sync();
              setRank(e.target.value);
              setNames([]);
              setTagIds([]);
            }}
          >
            <option value="">
              Rank {average} : {total.instance} 🆚 {total.archive}
            </option>
            {byRank.map(({ rank, instance, archive }) => (
              <option key={rank} value={rank}>
                Rank {rank} : {instance}
                {archive > 0 && ` 🆚 ${archive}`}
              </option>
            ))}
          </select>
          <input
            type="text"
            readOnly
            title="모든 작품 수"
            style={{ flex: "0 0 5rem" }}
            value={`${flays.length} F`}
          />
          <button type="button" onClick={save}>
            Save
          </button>
        </form>
        <CheckList
          className={styles.box}
          items={actresses.map((value) => ({ value, label: value }))}
          checked={names}
          onChange={(checked) => {
            sync();
            setNames(checked);
            setTagIds([]);
          }}
        />
        <CheckList
          className={styles.box}
          items={tagsOf(acted).map((tag) => ({
            value: tag.id,
            label: tag.name,
            title: tag.description,
          }))}
          checked={tagIds}
          onChange={(checked) => {
            sync();
            setTagIds(checked);
          }}
        />
      </header>
      <FlayListPanel flays={cards} shown={shown} exclude={["studio"]} />
    </main>
  );
}
