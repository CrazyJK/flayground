"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FavoriteIcon, NoFavoriteIcon } from "../../_components/icons";
import { notify } from "../../_lib/notify";
import { popupActress, popupActressJson } from "../../_lib/popup";
import { getActressAll } from "../../_lib/query";
import type { Actress } from "../../_lib/types";
import styles from "./actress.module.css";

const SEARCH_DELAY_MS = 300;

/** 배우 한 명 — 이름을 누르면 배우 창, 원어 이름을 누르면 원본 데이터 창 */
function ActressRow({ actress }: { actress: Actress }) {
  const { name, localName, birth, body, height, debut } = actress;
  return (
    <li>
      <span>{actress.favorite ? <FavoriteIcon data-on /> : <NoFavoriteIcon />}</span>
      <button type="button" title={actress.comment ?? ""} onClick={() => popupActress(name)}>
        {name}
      </button>
      <button type="button" onClick={() => popupActressJson(name)}>
        {localName}
      </button>
      <span>{birth}</span>
      <span>{body.replaceAll(" ", "")}</span>
      <span>{height > 0 && height}</span>
      <span>{debut > 0 && debut}</span>
    </li>
  );
}

/** 배우 찾기 — 검색어가 어느 항목에든 들어 있는 배우를 이름 순으로 보인다 */
export default function ActressView() {
  const [list, setList] = useState<{ actress: Actress; text: string }[] | null>(null);
  const [keyword, setKeyword] = useState("");
  const timer = useRef<number>(undefined);

  useEffect(() => {
    let live = true;
    getActressAll()
      .then((all) => {
        if (!live) return;
        const sorted = all.sort((a, b) => a.name.localeCompare(b.name));
        setList(
          sorted.map((actress) => ({
            actress,
            text: Object.values(actress).join(" ").toLowerCase(),
          }))
        );
      })
      .catch((error) => {
        console.error(error);
        if (live) notify("배우 목록을 불러오지 못했습니다", true);
      });
    return () => {
      live = false;
      clearTimeout(timer.current);
    };
  }, []);

  const found = useMemo(
    () => (keyword && list ? list.filter(({ text }) => text.includes(keyword)) : null),
    [list, keyword]
  );

  const onSearch = (value: string) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setKeyword(value.trim().toLowerCase());
      window.scrollTo({ top: 0, behavior: "smooth" });
    }, SEARCH_DELAY_MS);
  };

  return (
    <main className={styles.main}>
      <header>
        <input
          type="search"
          placeholder={`${list ? `배우 ${list.length}명` : "모든 배우"} — 검색어를 입력하세요`}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => onSearch(e.target.value)}
        />
      </header>
      {found?.length === 0 && <p>찾는 배우가 없습니다</p>}
      <ul>
        {found?.map(({ actress }) => (
          <ActressRow key={actress.name} actress={actress} />
        ))}
      </ul>
    </main>
  );
}
