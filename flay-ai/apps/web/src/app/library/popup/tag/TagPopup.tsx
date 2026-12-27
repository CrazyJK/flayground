"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import * as action from "../../_lib/action";
import { useTitle } from "../../_lib/hooks";
import { showConfirm } from "../../_lib/notify";
import { getFlayListByTagId, getTag } from "../../_lib/query";
import { FlayListPanel } from "../_components/FlayListPanel";
import { summarizeRank, useFlayList, useInfo, useVersion } from "../_components/flayList";
import styles from "../_components/flay-list.module.css";

/** 태그를 고치거나 지우고, 태그가 달렸거나 어울리는 작품을 등급별로 보는 창 */
export default function TagPopup() {
  const id = Number(useSearchParams().get("id"));
  const version = useVersion((event) => event.type === "TAG" && event.data.id === id);
  const tag = useInfo(() => getTag(id), version);
  const { flays, sync } = useFlayList(() => getFlayListByTagId(id), version);
  const [rank, setRank] = useState("");
  useTitle(tag && `${tag.group ?? ""}: ${tag.name} tag`);

  const shown = flays.filter((flay) => rank === "" || flay.video.rank === Number(rank));
  const { byRank, rated, average } = summarizeRank(flays);

  /** 입력 칸에 적힌 태그 */
  const read = (button: HTMLButtonElement) => {
    const form = new FormData(button.form!);
    const get = (key: string) => String(form.get(key));
    return { id, group: get("group"), name: get("name"), description: get("description") };
  };
  const remove = async (button: HTMLButtonElement) => {
    const { name, description } = read(button);
    const message = `"${name}" 태그를 지웁니까? 모든 작품에서 떼어지고 되돌릴 수 없습니다.`;
    if (await showConfirm(message, "태그 지우기", "지우기")) {
      action.run(action.deleteTag({ id, name, description }));
    }
  };

  return (
    <main>
      <header className={styles.header}>
        <form key={JSON.stringify(tag)} className={styles.row}>
          <span className="px-2 pt-1 text-xl font-semibold">{tag?.id}</span>
          <input type="text" name="group" title="그룹" defaultValue={tag?.group ?? ""} />
          <input type="text" name="name" title="이름" defaultValue={tag?.name} />
          <input
            type="text"
            name="description"
            title="설명"
            style={{ flexGrow: 2 }}
            defaultValue={tag?.description}
          />
          <select
            title="등급"
            value={rank}
            onChange={(e) => {
              sync();
              setRank(e.target.value);
            }}
          >
            <option value="">
              Rank {average} : {rated} F
            </option>
            {byRank
              .filter(({ rank }) => rank >= 0)
              .map(({ rank, instance, archive }) => (
                <option key={rank} value={rank}>
                  Rank {rank} : {instance + archive}
                </option>
              ))}
          </select>
          <button
            type="button"
            disabled={!tag}
            onClick={(e) => action.run(action.putTag(read(e.currentTarget)))}
          >
            Save
          </button>
          <button type="button" disabled={!tag} onClick={(e) => void remove(e.currentTarget)}>
            Del
          </button>
        </form>
      </header>
      <FlayListPanel flays={flays} shown={shown} />
    </main>
  );
}
