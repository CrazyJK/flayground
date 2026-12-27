"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FLAY_WEB } from "../../_components/api";
import { translateTitle } from "../../(flay)/(menu)/crawl/api";

const FLAY_API = `${FLAY_WEB}/api/v1`;
const URL_DONDETH = "http://www.dondetch.com/dvd/database2.cgi?index=";
const URL_MINNANO =
  "https://www.minnano-av.com/search_result.php?search_scope=actress&search=+Go+&search_word=";
const URL_TRANSLATE_DEEPL = "https://www.deepl.com/translator#ja/ko/";
const URL_NONOJAV_PAGE = "https://www.nanojav.com/jav/?order=new&page=1";
const URL_NONOJAV_SEARCH = "https://www.nanojav.com/jav/search/?q=";
const URL_IJAV_SEARCH = "https://ijavtorrent.com/?searchTerm=";
/** DeepL 창에서 제목과 설명을 눈으로 구분하는 구분선 */
const DEEPL_SEPARATOR = " ■■■■■■■■■■■■■■■■■■■■■■■ ";
const LAST_SEARCH_OPUS_KEY = "flay.search.lastSearchOpus";
const POPUP_BLOCKED =
  "브라우저가 새 창을 막았습니다 — 주소 표시줄의 팝업 차단 아이콘에서 이 사이트의 팝업을 항상 허용으로 바꾸세요";

const RELEASE_PATTERN = /^(19|20)\d{2}.(0[1-9]|1[012]).(0[1-9]|[12][0-9]|3[0-1])$/;
const BIRTH_PATTERN = /^(19[0-9][0-9]|20\d{2})年(0[0-9]|1[0-2])月(0[1-9]|[1-2][0-9]|3[0-1])日$/;
const BODY_PATTERN =
  /^(7[0-9]|8[0-9]|9[0-9]|1\d{2})[A-J]? - (5[0-9]|6[0-9]) - (7[0-9]|8[0-9]|9[0-9]|1\d{2})$/;
const HEIGHT_PATTERN = /^(1[4-7][0-9])$/;

/** flay-web 영상(보유·보관 공통) — 이 화면이 쓰는 필드만 */
type Flay = {
  studio: string;
  opus: string;
  title: string;
  actressList: string[];
  release: string;
  archive: boolean;
};

/** flay-web 배우 정보 — 이 화면이 쓰는 필드만 */
type Actress = {
  favorite: boolean;
  name: string;
  localName: string;
  birth: string;
  body: string;
  height: number;
  debut: number;
};

/** 화면의 입력 값 전체 */
type Form = {
  // 기초 데이터(포스트에서 받거나 직접 입력)
  inOpus: string;
  inTitle: string;
  inActress: string;
  inDesc: string;
  // 번역 결과 · 임시 메모
  translated: string;
  temp: string;
  // 파일 이름 구성 요소
  studio: string;
  opus: string;
  title: string;
  actress: string;
  release: string;
  // 배우 정보
  favorite: boolean;
  name: string;
  localName: string;
  birth: string;
  body: string;
  height: string;
  debut: string;
  rowData: string;
};

const EMPTY_FORM: Form = {
  inOpus: "",
  inTitle: "",
  inActress: "",
  inDesc: "",
  translated: "",
  temp: "",
  studio: "",
  opus: "",
  title: "",
  actress: "",
  release: "",
  favorite: false,
  name: "",
  localName: "",
  birth: "",
  body: "",
  height: "",
  debut: "",
  rowData: "",
};

/** 배우 원문에서 뽑은 값이 형식에 맞지 않는지 */
type Invalid = { birth: boolean; body: boolean; height: boolean };
const NO_INVALID: Invalid = { birth: false, body: false, height: false };

const INPUT =
  "min-w-0 rounded-full border border-border bg-background px-3 py-1.5 font-mono text-sm outline-none focus:border-primary";
const TEXTAREA =
  "w-full rounded-[18px] border border-border bg-background px-3 py-2 font-mono text-sm outline-none focus:border-primary";
const BUTTON =
  "shrink-0 rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform";
const GROUP = "flex flex-col gap-2 rounded-[18px] border border-border bg-card p-3";
const INVALID = "border-destructive bg-destructive/10";

/**
 * flay-web API 호출.
 * @param path `/api/v1` 아래 경로
 * @param method HTTP 메서드(기본 GET)
 * @param body JSON 으로 보낼 본문(선택)
 * @returns 파싱된 JSON. 없는 대상(404)이거나 본문 없는 응답(204)이면 null
 */
async function flayApi<T>(path: string, method = "GET", body?: unknown): Promise<T | null> {
  const r = await fetch(`${FLAY_API}${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (r.status === 404 || r.status === 204) return null;
  if (!r.ok) throw new Error(`flay-web [${method}] ${path} - HTTP ${r.status}`);
  return (await r.json()) as T;
}

/**
 * 화면 가운데에 새 창을 연다. 같은 이름의 창이 있으면 그 창을 다시 쓴다.
 * @param url 열 주소
 * @param name 창 이름
 * @param width 창 너비
 * @param height 창 높이
 * @returns 창이 열렸는지(브라우저가 팝업을 차단하면 false)
 */
function popup(url: string, name: string, width: number, height: number): boolean {
  const scr = window.screen as Screen & { availTop?: number; availLeft?: number };
  const top = (scr.availTop ?? 0) + (scr.availHeight - height) / 2;
  const left = (scr.availLeft ?? 0) + (scr.availWidth - width) / 2;
  return window.open(url, name, `width=${width},height=${height},top=${top},left=${left}`) !== null;
}

/**
 * 출시일의 숫자 8자리(yyyyMMdd)를 파일 이름 형식(yyyy.MM.dd)으로 바꾼다.
 * @param value 입력 값
 * @returns 바꾼 값(8자리 숫자가 없으면 그대로)
 */
function formatRelease(value: string): string {
  return value.replace(/(\d{4})(\d{2})(\d{2})/g, "$1.$2.$3");
}

/**
 * 배우 프로필 원문에서 생일·신체 치수·키를 뽑는다.
 * @param text 붙여 넣은 원문(예: `1999年12月01日 （現在 21歳)` / `T163 / B92(Hカップ) / W62 / H89`)
 * @returns 찾은 값만 담은 객체
 */
function parseActressRowData(text: string): { birth?: string; body?: string; height?: string } {
  const out: { birth?: string; body?: string; height?: string } = {};
  for (const line of text.split("\n")) {
    if (/[0-9]年/.test(line)) {
      // 1987年09月07日 （現在 34歳）おとめ座
      out.birth = line.split(" ")[0];
    } else if (line.includes("T")) {
      // T161 / B83(Eカップ) / W58 / H82 / S
      const part = line.split(" / ");
      out.height = (part[0] ?? "").substring(1);
      out.body = `${part[1]} / ${part[2]} / ${part[3]}`
        .trim()
        .replace(/^[A-Z]|\(|カップ\)/gi, "")
        .replace(/\/ [A-Z]/gi, "- ");
    }
  }
  return out;
}

/**
 * /crawl/register — 영상 등록 창(flay-web 의 영상 등록 폼과 같은 기능).
 *
 * 크롤링 화면의 포스트에서 품번·제목·제목 번역·배우(일본어, 공백 구분)·출시일(yyyyMMdd)을 주소의 `#` 뒤로 받아 입력란을 채우고 바로 검색한다.
 * 창이 떠 있는 동안 다른 포스트에서 다시 열면 주소의 `#` 뒤만 바뀌므로 창은 그대로 두고 입력란만 새로 채운다.
 *
 * 검색(입력란에서 Enter)이 하는 일:
 *   품번 — 보유·보관 영상 조회, 제작사 조회, 품번 정보 창
 *   배우 — 일본어 이름으로 배우 조회(한 명으로 좁혀지면 정보 채움, 아니면 배우 검색 창)
 *   제목·설명 — DeepL 창 + 로컬 번역 LLM 으로 번역(포스트에서 넘어온 값은 함께 온 번역을 그대로 쓰고 다시 요청하지 않는다)
 */
export default function CrawlRegisterPage() {
  const [form, setForm] = useState<Form>(EMPTY_FORM);
  const [invalid, setInvalid] = useState<Invalid>(NO_INVALID);
  const [found, setFound] = useState<Flay | null>(null);
  const [translating, setTranslating] = useState(false);
  const [studios, setStudios] = useState<string[]>([]);
  const [lastSearchOpus, setLastSearchOpus] = useState("");
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  // 검색 순번 — 다음 검색이 시작된 뒤에 도착한 앞선 검색의 응답을 버린다
  const searchSeq = useRef(0);

  const set = useCallback((patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch })), []);

  /** 요청 실패를 알림 줄에 표시한다. */
  const fail = useCallback(
    (e: unknown) => setNotice({ text: e instanceof Error ? e.message : String(e), error: true }),
    []
  );

  /**
   * 기초 데이터로 검색한다 — 품번·배우 조회, 품번 정보·번역 창 열기, 번역.
   * @param v 검색할 기초 데이터(상태 반영을 기다리지 않도록 값으로 받는다)
   * @param translate 로컬 번역 LLM 에 번역을 요청할지(포스트에서 넘어온 값은 번역이 함께 오므로 false)
   */
  const search = useCallback(
    (v: Pick<Form, "inOpus" | "inTitle" | "inActress" | "inDesc">, translate: boolean) => {
      const seq = ++searchSeq.current;
      const alive = () => seq === searchSeq.current;
      const opus = v.inOpus.trim().toUpperCase();
      const title = v.inTitle.trim();
      const desc = v.inDesc.trim();
      const localNames = v.inActress.trim().split(/\s+/).filter(Boolean);
      setNotice(null);
      setTranslating(false);
      // 포스트에서 넘어온 값으로 검색할 때는 이 창에 사용자 입력이 없어, 팝업 허용이 꺼져 있으면 브라우저가 새 창을 막는다
      const open = (...args: Parameters<typeof popup>) => {
        if (!popup(...args)) setNotice({ text: POPUP_BLOCKED, error: true });
      };

      // 품번 — 품번 정보 창, 보유·보관 영상, 제작사
      if (opus) {
        open(URL_DONDETH + encodeURIComponent(opus), "dondethSearch", 1500, 1000);
        setFound(null);
        set({ opus });
        const path = encodeURIComponent(opus);
        flayApi<Flay>(`/flays/${path}`)
          .then((flay) => flay ?? flayApi<Flay>(`/archives/${path}`))
          .then((flay) => alive() && setFound(flay))
          .catch(fail);
        flayApi<{ name: string }>(`/info/studios?opus=${path}`)
          .then((studio) => alive() && studio && set({ studio: studio.name }))
          .catch(fail);
      }

      // 번역 — DeepL 창 + (요청할 때만) 로컬 번역 LLM
      if (title || desc) {
        const parts = [title, desc].filter(Boolean);
        open(
          URL_TRANSLATE_DEEPL + encodeURIComponent(parts.join(DEEPL_SEPARATOR)),
          "translateByDeepL",
          1000,
          500
        );
        if (translate) {
          setTranslating(true);
          translateTitle(parts.join(" ■ "))
            .then(
              (text) => alive() && set({ translated: text }),
              (e) => alive() && set({ translated: `Error: ${e instanceof Error ? e.message : e}` })
            )
            .finally(() => alive() && setTranslating(false));
        }
      }

      // 배우 — 일본어 이름마다 조회. 한 명으로 좁혀지면 정보를 채우고, 아니면 배우 검색 창을 연다
      if (localNames.length > 0) {
        Promise.all(
          localNames.map((localName) =>
            flayApi<Actress[]>(`/info/actresses?localname=${encodeURIComponent(localName)}`)
          )
        )
          .then((lists) => {
            if (!alive()) return;
            const patch: Partial<Form> = {};
            const matched: string[] = [];
            lists.forEach((list, i) => {
              const one = list?.length === 1 ? list[0] : null;
              if (one) {
                matched.push(one.name);
                Object.assign(patch, {
                  favorite: one.favorite,
                  name: one.name,
                  localName: one.localName,
                  birth: one.birth,
                  body: one.body,
                  height: String(one.height),
                  debut: String(one.debut),
                });
              } else {
                patch.localName = localNames[i];
                open(URL_MINNANO + encodeURIComponent(localNames[i]), "MINNANO", 1200, 950);
              }
            });
            if (matched.length > 0) patch.actress = matched.join(",");
            set(patch);
          })
          .catch(fail);
      }
    },
    [set, fail]
  );

  // 포스트에서 넘어온 값(주소의 # 뒤)으로 입력란을 새로 채우고 검색한다 — 처음 열릴 때와 같은 창에 다시 보낼 때
  useEffect(() => {
    const apply = () => {
      const q = new URLSearchParams(window.location.hash.slice(1));
      const v = {
        inOpus: (q.get("opus") ?? "").trim().toUpperCase(),
        inTitle: q.get("title") ?? "",
        inActress: q.get("actress") ?? "",
        inDesc: "",
      };
      if (!v.inOpus && !v.inTitle && !v.inActress) return;
      setForm({
        ...EMPTY_FORM,
        ...v,
        translated: q.get("titleKo") ?? "",
        release: formatRelease(q.get("release") ?? ""),
      });
      setInvalid(NO_INVALID);
      setFound(null);
      search(v, false);
    };
    apply();
    window.addEventListener("hashchange", apply);
    return () => window.removeEventListener("hashchange", apply);
  }, [search]);

  // 마지막 검색 품번(브라우저에 저장), 제작사 목록
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLastSearchOpus(localStorage.getItem(LAST_SEARCH_OPUS_KEY) ?? "");
    flayApi<string[]>("/flays/search?groupBy=studio", "POST", { sort: "STUDIO" })
      .then((list) => setStudios(list ?? []))
      .catch(fail);
  }, [fail]);

  const fullname = `[${form.studio}][${form.opus}][${form.title}][${form.actress}][${form.release}]`;
  const releaseInvalid = form.release !== "" && !RELEASE_PATTERN.test(form.release);
  const searchOpus = encodeURIComponent(form.inOpus);

  /** 입력란에서 Enter 를 누르면 검색한다(한글·일본어 조합 중의 Enter 는 제외). */
  const onSearchKey = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    search(form, true);
  };

  /** 마지막 검색 품번만 남기고 모두 비운다. */
  const empty = () => {
    searchSeq.current++;
    setForm(EMPTY_FORM);
    setInvalid(NO_INVALID);
    setFound(null);
    setTranslating(false);
    setNotice(null);
  };

  /** 파일 이름을 클립보드에 복사하고, 원문 제목·설명을 영상 정보에 저장한다. */
  const copyFullname = async () => {
    try {
      await navigator.clipboard.writeText(fullname);
      await flayApi("/info/videos", "PUT", {
        opus: form.opus,
        title: form.inTitle,
        desc: form.inDesc,
      });
      setNotice({ text: "파일 이름을 복사하고 영상 정보를 저장했습니다", error: false });
    } catch (e) {
      fail(e);
    }
  };

  /** 배우 정보를 저장한다. */
  const saveActress = async () => {
    try {
      await flayApi("/info/actresses", "PUT", {
        favorite: form.favorite,
        name: form.name,
        localName: form.localName,
        birth: form.birth,
        body: form.body,
        height: parseInt(form.height),
        debut: parseInt(form.debut),
      });
      setNotice({ text: `배우 정보를 저장했습니다: ${form.name}`, error: false });
    } catch (e) {
      fail(e);
    }
  };

  /**
   * 배우 프로필 원문을 받아 생일·신체 치수·키 입력란을 채우고 형식을 검사한다.
   * @param text 붙여 넣은 원문
   */
  const onRowData = (text: string) => {
    const parsed = parseActressRowData(text);
    set({ rowData: text, ...parsed });
    setInvalid((prev) => ({
      birth: parsed.birth === undefined ? prev.birth : !BIRTH_PATTERN.test(parsed.birth),
      body: parsed.body === undefined ? prev.body : !BODY_PATTERN.test(parsed.body),
      height: parsed.height === undefined ? prev.height : !HEIGHT_PATTERN.test(parsed.height),
    }));
  };

  return (
    <main className="flex-1 min-h-0 overflow-y-auto p-3">
      <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-3">
        {/* 기초 데이터 — Enter 로 검색 */}
        <div className={GROUP}>
          <div className="flex gap-2">
            <input
              type="search"
              value={form.inOpus}
              onChange={(e) => set({ inOpus: e.target.value.trim().toUpperCase() })}
              onKeyDown={onSearchKey}
              placeholder="Opus"
              spellCheck={false}
              className={`${INPUT} w-32 shrink-0`}
            />
            <input
              type="search"
              value={form.inTitle}
              onChange={(e) => set({ inTitle: e.target.value })}
              onKeyDown={onSearchKey}
              placeholder="Title"
              spellCheck={false}
              className={`${INPUT} flex-1`}
            />
            <input
              type="search"
              value={form.inActress}
              onChange={(e) => set({ inActress: e.target.value })}
              onKeyDown={onSearchKey}
              placeholder="Actress"
              spellCheck={false}
              className={`${INPUT} w-44 shrink-0`}
            />
            <button type="button" onClick={empty} title="입력란 비우기" className={BUTTON}>
              비우기
            </button>
          </div>
          <textarea
            value={form.inDesc}
            onChange={(e) => set({ inDesc: e.target.value })}
            onKeyDown={onSearchKey}
            placeholder="description"
            spellCheck={false}
            className={`${TEXTAREA} h-16`}
          />
        </div>

        {/* 번역 결과 · 파일 이름 */}
        <div className={GROUP}>
          <textarea
            value={translating ? "번역 중…" : form.translated}
            onChange={(e) => set({ translated: e.target.value })}
            readOnly={translating}
            placeholder="Translation result"
            spellCheck={false}
            className={`${TEXTAREA} h-16 ${translating ? "animate-pulse text-muted-foreground" : ""}`}
          />
          <input
            value={form.temp}
            onChange={(e) => set({ temp: e.target.value })}
            spellCheck={false}
            className={INPUT}
          />
          <div className="flex gap-2">
            <input
              value={form.studio}
              onChange={(e) => set({ studio: e.target.value })}
              placeholder="Studio"
              list="studio-list"
              autoComplete="off"
              spellCheck={false}
              className={`${INPUT} w-28 shrink-0`}
            />
            <datalist id="studio-list">
              {studios.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <input
              value={form.opus}
              onChange={(e) => set({ opus: e.target.value })}
              placeholder="Opus"
              spellCheck={false}
              className={`${INPUT} w-28 shrink-0`}
            />
            <input
              value={form.title}
              onChange={(e) =>
                // 파일 이름에 쓸 수 없는 글자는 전각 문자로 바꾼다
                set({
                  title: e.target.value
                    .replace(/\\/g, "＼")
                    .replace(/\//g, "／")
                    .replace(/:/g, "：")
                    .replace(/\*/g, "＊")
                    .replace(/\?/g, "？")
                    .replace(/"/g, "＂")
                    .replace(/</g, "＜")
                    .replace(/>/g, "＞")
                    .replace(/\|/g, "｜"),
                })
              }
              placeholder="Title"
              spellCheck={false}
              className={`${INPUT} flex-1`}
            />
            <input
              value={form.actress}
              onChange={(e) => set({ actress: e.target.value, name: e.target.value.trim() })}
              placeholder="Actress"
              spellCheck={false}
              className={`${INPUT} w-44 shrink-0`}
            />
            <input
              value={form.release}
              onChange={(e) => set({ release: formatRelease(e.target.value) })}
              placeholder="Release"
              spellCheck={false}
              className={`${INPUT} w-28 shrink-0 ${releaseInvalid ? INVALID : ""}`}
            />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void copyFullname()}
              title="파일 이름 복사 + 원문 제목·설명 저장"
              className={BUTTON}
            >
              복사
            </button>
            <input
              value={fullname}
              readOnly
              placeholder="flay fullname"
              spellCheck={false}
              className={`${INPUT} flex-1`}
            />
          </div>
        </div>

        {/* 배우 정보 */}
        <div className={GROUP}>
          <div className="flex items-center gap-2">
            <label
              title="즐겨찾기"
              className={`shrink-0 cursor-pointer px-1 text-lg ${form.favorite ? "text-warning" : "text-muted-foreground/50"}`}
            >
              <input
                type="checkbox"
                checked={form.favorite}
                onChange={(e) => set({ favorite: e.target.checked })}
                className="sr-only"
              />
              ♥
            </label>
            <input
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
              placeholder="name"
              spellCheck={false}
              className={`${INPUT} flex-1`}
            />
            <input
              value={form.localName}
              onChange={(e) => set({ localName: e.target.value })}
              placeholder="localName"
              spellCheck={false}
              className={`${INPUT} flex-1`}
            />
            <input
              value={form.birth}
              onChange={(e) => set({ birth: e.target.value })}
              placeholder="birth"
              spellCheck={false}
              className={`${INPUT} flex-1 ${invalid.birth ? INVALID : ""}`}
            />
            <input
              value={form.body}
              onChange={(e) => set({ body: e.target.value })}
              placeholder="body"
              spellCheck={false}
              className={`${INPUT} flex-1 ${invalid.body ? INVALID : ""}`}
            />
            <input
              type="number"
              value={form.height}
              onChange={(e) => set({ height: e.target.value })}
              placeholder="height"
              className={`${INPUT} flex-1 ${invalid.height ? INVALID : ""}`}
            />
            <input
              type="number"
              value={form.debut}
              onChange={(e) => set({ debut: e.target.value })}
              placeholder="debut"
              className={`${INPUT} flex-1`}
            />
            <button
              type="button"
              onClick={() => void saveActress()}
              title="배우 정보 저장"
              className={BUTTON}
            >
              저장
            </button>
          </div>
          <textarea
            value={form.rowData}
            onChange={(e) => onRowData(e.target.value)}
            placeholder={
              "input: 1999年12月01日 （現在 21歳) いて座\n\nサイズ\nT163 / B92(Hカップ) / W62 / H89"
            }
            spellCheck={false}
            className={`${TEXTAREA} h-[84px]`}
          />
        </div>

        {/* 토렌트 검색 */}
        <div className={GROUP}>
          <div className="flex gap-2">
            <button type="button" onClick={() => window.open(URL_NONOJAV_PAGE)} className={BUTTON}>
              List Open
            </button>
            <input
              value={lastSearchOpus}
              onChange={(e) => {
                setLastSearchOpus(e.target.value);
                localStorage.setItem(LAST_SEARCH_OPUS_KEY, e.target.value);
              }}
              title="마지막 검색 품번(브라우저에 저장)"
              spellCheck={false}
              className={`${INPUT} flex-1`}
            />
            <button
              type="button"
              onClick={() => popup(URL_NONOJAV_SEARCH + searchOpus, "nonojavSearch", 1000, 1600)}
              className={BUTTON}
            >
              Nonojav Dn
            </button>
            <button
              type="button"
              onClick={() => popup(URL_IJAV_SEARCH + searchOpus, "ijavSearch", 1000, 1600)}
              className={BUTTON}
            >
              Ijav Dn
            </button>
          </div>
        </div>

        {/* 이미 있는 영상 — 보유는 주황, 보관은 빨강 */}
        {found && (
          <div
            className={`${GROUP} flex-row flex-wrap gap-x-4 text-sm ${found.archive ? "text-destructive" : "text-warning"}`}
          >
            <span>{found.studio}</span>
            <button
              type="button"
              title="누르면 flay-web 에서 열기"
              className="cursor-pointer font-mono hover:underline"
              onClick={() =>
                popup(
                  `${FLAY_WEB}/dist/popup.flay.html?opus=${encodeURIComponent(found.opus)}`,
                  `flay.${found.opus}`,
                  900,
                  1400
                )
              }
            >
              {found.opus}
            </button>
            <span>{found.title}</span>
            <span>{found.actressList.join(",")}</span>
            <span>{found.release}</span>
          </div>
        )}

        {notice && (
          <div className={`text-sm ${notice.error ? "text-destructive" : "text-muted-foreground"}`}>
            {notice.error ? `오류: ${notice.text}` : notice.text}
          </div>
        )}
      </div>
    </main>
  );
}
