"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { FavoriteIcon } from "../../_components/icons";
import * as action from "../../_lib/action";
import { isBlank } from "../../_lib/format";
import { useTitle } from "../../_lib/hooks";
import { search } from "../../_lib/popup";
import { getActress, getArchiveListByActress, getFlayListByActress } from "../../_lib/query";
import type { Actress, Flay } from "../../_lib/types";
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
import shared from "../_components/flay-list.module.css";
import styles from "./actress-popup.module.css";

/** 배우의 작품. 다른 이름으로 나온 것까지 모은다 */
async function loadFlays(name: string): Promise<Flay[]> {
  const names = [name, ...((await getActress(name))?.otherNames ?? [])];
  const [instance, archive] = await Promise.all([
    Promise.all(names.map(getFlayListByActress)),
    Promise.all(names.map(getArchiveListByActress)),
  ]);
  return mergeFlays(instance.flat(), archive.flat());
}

/** 배우 정보를 고치는 칸 */
function ActressForm({ actress }: { actress: Actress | null }) {
  const birth = actress?.birth ?? "";
  const age = isBlank(birth)
    ? ""
    : `${new Date().getFullYear() - parseInt(birth.slice(0, 4)) + 1}y`;

  const read = (e: React.MouseEvent<HTMLButtonElement>) => {
    const form = new FormData(e.currentTarget.form!);
    return (key: string) => String(form.get(key) ?? "").trim();
  };
  const save = (e: React.MouseEvent<HTMLButtonElement>) => {
    const get = read(e);
    action.run(
      action.putActress({
        favorite: get("favorite") !== "",
        name: get("name"),
        localName: get("localName"),
        otherNames: get("otherNames")
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean),
        debut: Number(get("debut")),
        birth: get("birth"),
        body: get("body"),
        height: Number(get("height")),
        comment: get("comment"),
      })
    );
  };

  return (
    <form className={styles.form}>
      <div className={shared.row}>
        <input
          type="checkbox"
          id="favorite"
          name="favorite"
          defaultChecked={actress?.favorite ?? false}
        />
        <label htmlFor="favorite" title="즐겨찾기" className={styles.favorite}>
          <FavoriteIcon />
        </label>
        <input type="text" name="name" placeholder="name..." defaultValue={actress?.name} />
        <input
          type="text"
          name="localName"
          placeholder="localName..."
          defaultValue={actress?.localName}
        />
        <button type="button" onClick={save}>
          Save
        </button>
      </div>
      <div className={shared.row}>
        <input type="text" name="birth" placeholder="birth..." defaultValue={birth} />
        <input type="text" title="나이" readOnly value={age} className={styles.age} />
        <input type="text" name="body" placeholder="body..." defaultValue={actress?.body} />
        <input
          type="number"
          name="height"
          placeholder="height..."
          defaultValue={actress?.height}
          className={styles.number}
        />
        <input
          type="number"
          name="debut"
          placeholder="debut"
          defaultValue={actress?.debut}
          className={styles.number}
        />
        <button
          type="button"
          title="www.avdbs.com 에서 찾기"
          onClick={(e) => search.avdbs(read(e)("localName"))}
        >
          Avdbs
        </button>
        <button
          type="button"
          title="www.minnano-av.com 에서 찾기"
          onClick={(e) => search.minnano(read(e)("localName"))}
        >
          Minnano
        </button>
      </div>
      <div className={shared.row}>
        <input
          type="text"
          name="otherNames"
          placeholder="other names..."
          defaultValue={actress?.otherNames?.join(", ")}
        />
      </div>
      <textarea name="comment" title="메모" defaultValue={actress?.comment} />
    </form>
  );
}

/** 배우 정보를 고치고 작품을 등급·shot·보관·태그로 거르는 창. 좁은 창에서는 정보만 보인다 */
export default function ActressPopup() {
  const params = useSearchParams();
  const name = params.get("name") ?? "";
  const [start, end] = [params.get("s"), params.get("e")];
  useTitle(name);

  const version = useVersion((event) => event.type === "ACTRESS" && event.data.name === name);
  const actress = useInfo(() => getActress(name), version);
  const { flays, sync } = useFlayList(() => loadFlays(name));
  const [ranks, setRanks] = useState<number[]>([]);
  const [shots, setShots] = useState<string[]>([]);
  const [tagIds, setTagIds] = useState<number[]>([]);
  const [withArchive, setWithArchive] = useState(false);
  const [byShot, setByShot] = useState(false);

  const cards = flays.filter((flay) => inPeriod(flay, start, end));
  const ranked = cards.filter((flay) => ranks.length === 0 || ranks.includes(flay.video.rank));
  const shotCount = ranked.filter((flay) => flay.video.likes.length > 0).length;
  // 둘 다 고르거나 둘 다 안 고르면 거르지 않는다
  const matched = ranked.filter(
    (flay) => shots.length !== 1 || (shots[0] === "shot") === flay.video.likes.length > 0
  );
  const open = matched.filter((flay) => withArchive || !flay.archive);
  const shown = open.filter((flay) => hasAnyTag(flay, tagIds));
  const archiveCount = matched.filter((flay) => flay.archive && hasAnyTag(flay, tagIds)).length;
  const { byRank, total, average } = summarizeRank(flays);

  /** 태그보다 앞선 조건을 바꾼다. 고른 태그는 풀린다 */
  const narrow = (change: () => void) => {
    sync();
    setTagIds([]);
    change();
  };

  return (
    <main>
      <header className={shared.header}>
        <div className={styles.columns}>
          <div className={`${shared.box} ${styles.side} ${styles.filters}`}>
            <div className={styles.summary} title="평균 등급(0 제외) : 보유 🆚 보관">
              Rank {average} : {total.instance} 🆚 {total.archive}
            </div>
            <CheckList
              items={byRank.map(({ rank, instance, archive }) => ({
                value: rank,
                label: `${rank} : ${instance}${archive > 0 ? ` 🆚 ${archive}` : ""}`,
              }))}
              checked={ranks}
              onChange={(checked) => narrow(() => setRanks(checked))}
            />
            <CheckList
              items={[
                { value: "shot", label: `Shot ${shotCount}`, title: "shot 이 있는 것만" },
                {
                  value: "none",
                  label: `No shot ${ranked.length - shotCount}`,
                  title: "shot 이 없는 것만",
                },
              ]}
              checked={shots}
              onChange={(checked) => narrow(() => setShots(checked))}
            />
            <div className={shared.checks}>
              <CheckList
                items={[
                  {
                    value: "shot",
                    label: "Shot 많은순",
                    title: "shot 이 많은 순으로 정렬. 끄면 최근 발매 순",
                  },
                ]}
                checked={byShot ? ["shot"] : []}
                onChange={(checked) => {
                  sync();
                  setByShot(checked.length > 0);
                }}
              />
              <button
                type="button"
                title="보관 작품도 보기"
                aria-pressed={withArchive}
                onClick={() => narrow(() => setWithArchive(!withArchive))}
              >
                {archiveCount} F
              </button>
            </div>
          </div>
          <ActressForm key={JSON.stringify(actress)} actress={actress} />
          <CheckList
            className={`${shared.box} ${styles.side} ${styles.tags}`}
            items={tagsOf(open).map((tag) => ({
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
        </div>
      </header>
      <FlayListPanel flays={cards} shown={shown} exclude={["actress"]} byShot={byShot} />
    </main>
  );
}
