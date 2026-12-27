"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FavoriteIcon, NoFavoriteIcon } from "../../_components/icons";
import { getJson } from "../../_lib/client";
import { formatDate } from "../../_lib/format";
import { notify } from "../../_lib/notify";
import { popupActress, popupActressJson, popupFlay, popupVideoJson } from "../../_lib/popup";
import type { Actress, Flay, FlayHistory, Video } from "../../_lib/types";
import styles from "./finder.module.css";

const byReleaseDesc = (a: Flay, b: Flay) => b.release.localeCompare(a.release);

/** 한 줄로 자른 글. 마우스를 올리면 전체를 보인다 */
function Text({ kind, children }: { kind: string; children: string }) {
  return (
    <span data-kind={kind} title={children}>
      {children}
    </span>
  );
}

/** 누르면 작품 창이 열리는 품번 */
function Opus({ opus }: { opus: string }) {
  return (
    <button type="button" data-kind="opus" onClick={() => popupFlay(opus)}>
      {opus}
    </button>
  );
}

const flayRow = (flay: Flay) => (
  <>
    <Text kind="studio">{flay.studio}</Text>
    <Opus opus={flay.opus} />
    <Text kind="title">{flay.title}</Text>
    <Text kind="actress">{flay.actressList.join(", ")}</Text>
    <Text kind="release">{flay.release}</Text>
  </>
);

const actressRow = ({ name, ...actress }: Actress) => (
  <>
    {actress.favorite ? <FavoriteIcon data-on /> : <NoFavoriteIcon />}
    <button type="button" onClick={() => popupActress(name)}>
      {name}
    </button>
    <button type="button" onClick={() => popupActressJson(name)}>
      {actress.localName}
    </button>
    <span>{actress.birth}</span>
    <span>{actress.body}</span>
    <span>{actress.height}</span>
    <span>{actress.debut}</span>
    <Text kind="comment">{actress.comment ?? ""}</Text>
  </>
);

const videoRow = (video: Video) => {
  const { opus, likes } = video;
  const values: [string, number | string, number | undefined][] = [
    ["Rank", video.rank, video.lastModified],
    ["Play", video.play, video.lastPlay],
    ["Shot", likes.length || "", likes.at(-1)],
  ];
  return (
    <>
      <Opus opus={opus} />
      {values.map(([label, value, time]) => (
        <button key={label} type="button" onClick={() => popupVideoJson(opus)}>
          {label}: {value} <small>{time !== undefined && formatDate(time, "yy/MM/dd")}</small>
        </button>
      ))}
      <Text kind="tags">{video.tags.map((tag) => tag.name).join(", ")}</Text>
    </>
  );
};

const historyRow = (history: FlayHistory) => (
  <>
    <Opus opus={history.opus} />
    <Text kind="date">{history.date}</Text>
    <Text kind="action">{history.action}</Text>
    <Text kind="desc">{history.desc}</Text>
  </>
);

/**
 * 한 종류의 검색 결과. 새 결과가 올 때까지 앞선 결과를 그대로 둔다.
 * @param path 검색어를 뒤에 붙일 조회 경로
 * @param row 한 줄에 넣을 내용
 * @param compare 정렬 기준(없으면 받은 순서)
 */
function Results<T>({
  title,
  path,
  keyword,
  row,
  compare,
}: {
  title: string;
  path: string;
  keyword: string;
  row: (item: T) => React.ReactNode;
  compare?: (a: T, b: T) => number;
}) {
  const [found, setFound] = useState<{ keyword: string; list: T[] } | null>(null);

  useEffect(() => {
    if (!keyword) return;
    const abort = new AbortController();
    getJson<T[]>(path + encodeURIComponent(keyword), abort.signal)
      .then((reply) => {
        const list = reply ?? [];
        if (!abort.signal.aborted) setFound({ keyword, list: compare ? list.sort(compare) : list });
      })
      .catch((error) => {
        if (abort.signal.aborted) return;
        console.error(error);
        notify(`${title} 검색에 실패했습니다`, true);
      });
    return () => abort.abort();
  }, [title, path, keyword, compare]);

  const rows = useMemo(
    () => found?.list.map((item, i) => <li key={i}>{row(item)}</li>),
    [found, row]
  );

  return (
    <section>
      <h2>{title}</h2>
      {keyword && found && (
        <ol>{found.list.length > 0 ? rows : <li data-none>찾지 못함: {found.keyword}</li>}</ol>
      )}
    </section>
  );
}

/** 작품·보관 작품·배우·영상 정보·이력을 한 번에 찾는 탭 */
export default function FinderPanel() {
  const [keyword, setKeyword] = useState("");
  // 글자마다가 아니라 Enter 나 칸을 떠날 때 한 번만 찾도록 DOM 의 change 를 듣는다
  const onSearchChange = useCallback((input: HTMLInputElement) => {
    const apply = () => setKeyword(input.value.trim());
    input.addEventListener("change", apply);
    return () => input.removeEventListener("change", apply);
  }, []);

  return (
    <div className={styles.finder}>
      <header>
        <input
          type="search"
          placeholder="Search"
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="none"
          ref={onSearchChange}
        />
      </header>
      <Results
        title="Instance"
        path="/flays?search="
        keyword={keyword}
        row={flayRow}
        compare={byReleaseDesc}
      />
      <Results
        title="Archive"
        path="/archives?search="
        keyword={keyword}
        row={flayRow}
        compare={byReleaseDesc}
      />
      <Results title="Actress" path="/info/actresses?search=" keyword={keyword} row={actressRow} />
      <Results title="Info" path="/info/videos?search=" keyword={keyword} row={videoRow} />
      <Results title="History" path="/info/histories?search=" keyword={keyword} row={historyRow} />
    </div>
  );
}
