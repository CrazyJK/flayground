/** 라이브러리 화면이 함께 쓰는 훅 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useLibraryEvent, type LibraryEvent } from "./events";
import { randomInt } from "./format";
import { getFullyFlay, getTagGroups, getTags } from "./query";
import type { FullyFlay, Tag, TagGroup } from "./types";

/** 이 알림이 화면에 보이는 작품을 바꾸는지 */
function touches(event: LibraryEvent, shown: FullyFlay | null, opus: string): boolean {
  switch (event.type) {
    case "FLAY":
    case "VIDEO":
      return event.data.opus === opus;
    case "STUDIO":
      return shown?.flay.studio === event.data.name;
    case "ACTRESS":
      return shown?.flay.actressList.includes(event.data.name) ?? false;
    case "TAG":
      return true;
    default:
      return false;
  }
}

/**
 * 작품과 배우 정보를 불러오고, 바뀌었다는 알림이 오면 다시 불러온다.
 * 새 작품을 불러오는 동안에는 앞서 보이던 작품을 그대로 돌려준다.
 * @param opus 품번(없으면 불러오지 않는다)
 * @param transition 작품이 바뀔 때 화면을 부드럽게 넘길지
 * @returns `data` 보일 작품(없는 작품이면 null), `loading` 다른 작품을 불러오는 중인지, `missing` 없는 작품인지
 */
export function useFullyFlay(opus: string | null | undefined, transition = false) {
  const [shown, setShown] = useState<{ opus: string; data: FullyFlay | null } | null>(null);
  const [version, setVersion] = useState(0);
  const shownOpus = useRef<string | null>(null);

  useEffect(() => {
    if (!opus) return;
    const abort = new AbortController();
    const show = (data: FullyFlay | null) => {
      const changed = shownOpus.current !== opus;
      shownOpus.current = opus;
      if (transition && changed && !document.hidden && document.startViewTransition) {
        const { ready } = document.startViewTransition(() =>
          flushSync(() => setShown({ opus, data }))
        );
        // 빨리 넘겨 앞 효과가 취소되면 거부된다. 화면은 이미 바뀌었으므로 넘어간다
        ready.catch(() => {});
      } else {
        setShown({ opus, data });
      }
    };
    getFullyFlay(opus, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted) show(data);
      })
      .catch((error) => {
        if (abort.signal.aborted) return;
        console.error(error);
        show(null);
      });
    return () => abort.abort();
  }, [opus, transition, version]);

  useLibraryEvent((event) => {
    if (opus && touches(event, shown?.data ?? null, opus)) setVersion((v) => v + 1);
  });

  return {
    data: opus ? (shown?.data ?? null) : null,
    loading: !!opus && shown?.opus !== opus,
    missing: !!opus && shown?.opus === opus && shown.data === null,
  };
}

/** 태그 그룹과 이름 순 태그 목록. 태그가 바뀌면 다시 불러온다 */
export function useTags(): { groups: TagGroup[]; tags: Tag[] } {
  const [value, setValue] = useState<{ groups: TagGroup[]; tags: Tag[] }>({ groups: [], tags: [] });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    Promise.all([getTagGroups(), getTags()])
      .then(([groups, tags]) => {
        if (live) setValue({ groups, tags });
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, [version]);
  useLibraryEvent((event) => {
    if (event.type === "TAG") setVersion((v) => v + 1);
  });
  return value;
}

let windowSize = { width: 0, height: 0 };
function readWindowSize() {
  const { innerWidth: width, innerHeight: height } = window;
  if (width !== windowSize.width || height !== windowSize.height) windowSize = { width, height };
  return windowSize;
}
function subscribeResize(listener: () => void) {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

/** 창 안쪽 크기 */
export const useWindowSize = (): { width: number; height: number } =>
  useSyncExternalStore(subscribeResize, readWindowSize);

/** 창 제목 바꾸기. 빈 값이면 그대로 둔다 */
export function useTitle(title: string | null | undefined): void {
  useEffect(() => {
    if (!title) return;
    const apply = () => {
      if (document.title !== title) document.title = title;
    };
    apply();
    // Next 가 페이지의 metadata 제목을 나중에 넣으므로, 바뀔 때마다 다시 맞춘다
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [title]);
}

interface NavigatorState {
  list: string[];
  index: number;
  /** 지나온 자리. 무작위로 고를 때 다시 고르지 않는다 */
  history: number[];
}

/** 품번 목록에서 앞뒤·무작위로 옮겨 다니는 도구 */
export interface OpusNavigator extends NavigatorState {
  /** 보고 있는 품번. 목록이 비면 null */
  opus: string | null;
  /** 목록을 바꾼다. 보던 작품이 새 목록에 있으면 그대로, 없으면 아무거나 고른다 */
  load: (list: string[]) => void;
  /** 정한 자리로 옮긴다(범위를 넘으면 양 끝) */
  go: (index: number) => void;
  /** 지금 자리에서 `step` 만큼 옮긴다 */
  move: (step: number) => void;
  /** 아직 안 본 것 중 아무거나로 옮긴다 */
  random: () => void;
  /** 바로 전에 본 것으로 돌아간다 */
  back: () => void;
  /** 자리를 옮기지 않고 아직 안 본 것 중 아무거나 고른다 */
  pick: () => string | null;
}

/** 아직 안 본 자리 중 아무거나. 목록이 비면 -1. 다 봤으면 처음부터 다시 고른다 */
function unseen(base: NavigatorState): number {
  const seen = new Set(base.history.length >= base.list.length ? [] : base.history);
  const rest = base.list.map((_, i) => i).filter((i) => !seen.has(i));
  return rest.length > 0 ? rest[randomInt(0, rest.length)] : -1;
}

/** 품번 목록을 넘겨 보는 상태 */
export function useOpusNavigator(): OpusNavigator {
  const [state, setState] = useState<NavigatorState>({ list: [], index: -1, history: [] });
  const latest = useRef(state);

  const commit = useCallback((next: NavigatorState) => {
    latest.current = next;
    setState(next);
  }, []);
  const visit = useCallback(
    (base: NavigatorState, index: number) => {
      const seen = base.history.length >= base.list.length ? [] : base.history;
      commit({ ...base, index, history: seen.includes(index) ? seen : [...seen, index] });
    },
    [commit]
  );

  const go = useCallback(
    (index: number) => {
      const base = latest.current;
      if (base.list.length > 0) {
        visit(base, Math.min(Math.max(index, 0), base.list.length - 1));
      }
    },
    [visit]
  );
  const move = useCallback((step: number) => go(latest.current.index + step), [go]);
  const random = useCallback(() => visit(latest.current, unseen(latest.current)), [visit]);
  const load = useCallback(
    (list: string[]) => {
      const { list: prev, index } = latest.current;
      const base = { list, index: -1, history: [] };
      if (list.length === 0) return commit(base);
      const kept = list.indexOf(prev[index]);
      visit(base, kept >= 0 ? kept : unseen(base));
    },
    [commit, visit]
  );
  const back = useCallback(() => {
    const { history, ...base } = latest.current;
    if (history.length < 2) return;
    // 돌아간 자리만 지워, 다시 누르면 그보다 앞에 본 것으로 간다
    const target = history[history.length - 2];
    const rest = [...history.slice(0, -2), history[history.length - 1]];
    commit({ ...base, index: target, history: rest });
  }, [commit]);
  const pick = useCallback(() => {
    const base = latest.current;
    const index = unseen(base);
    if (index < 0) return null;
    const { index: stay } = base;
    visit(base, index);
    commit({ ...latest.current, index: stay });
    return base.list[index];
  }, [commit, visit]);

  return { ...state, opus: state.list[state.index] ?? null, load, go, move, random, back, pick };
}
