"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import AppHeader from "../_components/AppHeader";
import {
  api,
  FLAY_WEB,
  translatedTitles,
  translateTitle,
  runCrawl,
  type CrawlPost,
  type CrawlPostPage,
  type CrawlStatus,
} from "./api";

const BATCH_SIZE = 60;
/** 가장 오래된 안 본 포스트보다 과거 쪽에 붙여 보여 줄 '본 것' 건수 */
const SEEN_CONTEXT = 10;
/** 커버·제목 번역을 미리 준비할 포스트 수(최근 쪽). 과거 쪽은 1건 */
const PRELOAD_AHEAD = 3;
const QUICK_PROMPT = "새 포스트를 가져와서 건수를 알려줘.";
const PHASE_LABEL = { started: "시작", completed: "완료", failed: "실패" } as const;
/** 커버를 받지 못했을 때 다시 요청하기까지 기다리는 시간(ms) */
const COVER_RETRY_MS = 1000;
/** 한 번의 휠 제스처(관성 스크롤 포함)를 한 번의 이동으로 묶는 대기 시간(ms) */
const WHEEL_IDLE_MS = 150;

/** 본 기록 상태별 카드 안쪽 띠 — 본 것은 초록, 본 뒤에 다시 게시된 것은 빨강(flay-web 크롤링 화면과 같은 표시) */
const RECORD_GLOW = {
  viewed: "shadow-[inset_0_2px_16px_4px_var(--success)]",
  updated: "shadow-[inset_0_2px_16px_4px_var(--destructive)]",
  none: "",
} as const;

/**
 * 밀리초 시각을 현지 시각 문자열로 바꾼다.
 * @param ms epoch 밀리초
 * @param withTime true 면 yyyy-MM-dd HH:mm, 아니면 yyyy-MM-dd
 */
function formatDate(ms: number, withTime: boolean): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return withTime ? `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}` : date;
}

/** 일본어 글자(가나·한자)가 들어 있는지 — 번역 대상 제목 판별 */
const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/;

/** 진행 패널의 도구 이벤트 한 줄 */
type ToolLine = { phase: keyof typeof PHASE_LABEL; name: string; preview?: string };

/**
 * flay-web 의 페이지를 새 창으로 연다.
 * @param page `dist/` 아래 페이지와 쿼리(예: `popup.flay.html?opus=...`)
 * @param name 창 이름(같은 이름이면 창 재사용)
 * @param width 창 너비
 * @param height 창 높이
 */
function openFlayPopup(page: string, name: string, width: number, height: number) {
  window.open(
    `${FLAY_WEB}/dist/${page}`,
    name,
    `width=${width},height=${height},resizable=yes,scrollbars=yes`,
  );
}

/**
 * 영상 등록 창을 열고 포스트의 품번·제목·제목 번역·배우(일본어 이름만, 공백 구분)·출시일(yyyyMMdd)을 넘긴다.
 * 값은 주소의 `#` 뒤에 실어 보낸다 — 창이 이미 떠 있으면 페이지를 다시 불러오지 않고 입력란만 새로 채운다.
 * @param post 등록할 포스트
 * @param titleKo 이 화면이 이미 번역해 둔 제목(없으면 빈 문자열) — 등록 창이 다시 번역하지 않게 함께 넘긴다
 */
function openRegister(post: CrawlPost, titleKo: string) {
  const data = new URLSearchParams({
    opus: post.opus,
    title: post.title,
    titleKo,
    actress: post.actressList
      .map((a) => a.jap)
      .filter(Boolean)
      .join(" "),
    release: post.release.replace(/-/g, ""),
    // 같은 포스트를 다시 눌러도 주소가 달라지게 해 등록 창이 다시 검색하게 한다
    t: String(Date.now()),
  });
  window
    .open(
      `/crawl/register#${data}`,
      "flay.register",
      "width=1000,height=800,resizable=yes,scrollbars=yes"
    )
    ?.focus();
}

/**
 * 상태 점 + 라벨 표시.
 * @param label 항목 이름
 * @param up 연결 여부
 * @param extra 라벨 뒤에 붙일 부가 문구(선택)
 */
function StatusDot({ label, up, extra }: { label: string; up: boolean | null; extra?: string }) {
  return (
    <span className="flex items-center gap-1.5 text-sm">
      <span
        aria-hidden
        className={`h-2 w-2 rounded-full ${up ? "bg-primary" : "bg-muted-foreground/40"}`}
      />
      <span className="font-semibold">{label}</span>
      <span className="text-muted-foreground">{up === null ? "확인 중" : up ? "켜짐" : "꺼짐"}</span>
      {extra && <span className="font-mono text-xs text-muted-foreground">{extra}</span>}
    </span>
  );
}

/**
 * 누르면 글자를 클립보드에 복사하는 텍스트.
 * @param text 표시하고 복사할 글자
 * @param className 글자 스타일
 */
function CopyText({ text, className }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title="누르면 복사"
      className={`cursor-pointer active:scale-95 transition-transform ${className ?? ""}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        } catch {
          // 클립보드 접근 실패는 무시 — 앱은 HTTPS 라 정상 동작
        }
      }}
    >
      {text}
      {copied && <span className="ml-2 font-sans text-xs font-normal text-primary">복사됨</span>}
    </button>
  );
}

/**
 * 포스트 한 건을 크게 보여 준다(가운데 정렬) — 커버(세로 화면에서는 가로폭 가득, 받는 동안 스켈레톤, 받지 못하면 한 번 다시 요청), 품번·제목(누르면 복사),
 * 제목의 한국어 번역(로컬 번역 LLM, 받는 동안 스켈레톤), 배우(영문명은 배우 팝업,
 * 일본어명은 복사), 태그, 다운로드 링크(새 창), 출시·게시일. 영상 등록 버튼은 카드 왼쪽 아래, 원본 페이지 링크는 오른쪽 아래에 고정.
 * 상태 표시(flay-web 크롤링 화면과 같다): 컬렉션에 있으면 주황 테두리 + 영상 정보 줄(누르면 영상 팝업),
 * 이전부터 본 것은 안쪽 초록 띠 + 본 시각, 본 뒤에 다시 게시된 것은 안쪽 빨강 띠.
 * @param post 포스트 데이터
 * @param seenBefore 이번에 띄우기 전부터 본 포스트인지(과거 쪽 '본 것')
 * @param onWheel 휠 이동 핸들러
 */
function PostView({
  post,
  seenBefore,
  onWheel,
}: {
  post: CrawlPost;
  seenBefore: boolean;
  onWheel: (e: React.WheelEvent) => void;
}) {
  const [cover, setCover] = useState<"loading" | "loaded" | "failed">(
    post.cover ? "loading" : "failed",
  );
  // 커버 요청 횟수 — 바뀌면 img 를 새로 만들어 같은 주소를 다시 받는다
  const [coverTry, setCoverTry] = useState(0);
  // 제목 번역 — 이미 번역한 제목은 바로 쓰고, 아니면 요청(null = 번역 중, "" = 실패)
  const needsKo = JAPANESE.test(post.title);
  const [titleKo, setTitleKo] = useState<string | null>(
    () => translatedTitles.get(post.title) ?? null,
  );
  useEffect(() => {
    if (!needsKo || titleKo !== null) return;
    let alive = true;
    translateTitle(post.title).then(
      (text) => alive && setTitleKo(text),
      () => alive && setTitleKo(""),
    );
    return () => {
      alive = false;
    };
  }, [needsKo, titleKo, post.title]);
  // 본 시각이 게시일보다 뒤면 본 것, 아니면 본 뒤에 다시 게시된 것
  const viewDate = seenBefore && post.seenAt ? formatDate(post.seenAt, true) : "";
  const record = !viewDate ? "none" : post.posted < viewDate ? "viewed" : "updated";
  return (
    <div
      className={`relative border-4 ${post.video ? "border-warning" : "border-border"} ${RECORD_GLOW[record]} bg-card rounded-[18px] p-5 flex flex-col items-center gap-3 text-center`}
      onWheel={onWheel}
    >
      {/* 커버 — 받기 전부터 자리(사이트 커버 비율 800x538)를 잡아 두고, 받는 동안은 스켈레톤을 보여 준다 */}
      <div className="relative aspect-[400/269] w-[min(100%,800px,calc(60vh*400/269))] portrait:w-full overflow-hidden rounded-lg bg-muted shadow-[3px_5px_30px_rgba(0,0,0,0.22)]">
        {cover === "failed" ? (
          <div className="absolute inset-0 flex items-center justify-center text-muted-foreground text-2xl">
            ▦
          </div>
        ) : (
          <>
            {cover === "loading" && <div className="absolute inset-0 animate-pulse bg-foreground/10" />}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              key={coverTry}
              src={post.cover}
              alt={post.title}
              referrerPolicy="no-referrer"
              className={`h-full w-full object-contain transition-opacity duration-200 ${cover === "loaded" ? "opacity-100" : "opacity-0"}`}
              onLoad={() => setCover("loaded")}
              onError={() => {
                // 첫 실패는 잠시 뒤 한 번만 다시 요청하고, 그래도 실패하면 빈 커버를 보여 준다
                if (coverTry === 0) setTimeout(() => setCoverTry(1), COVER_RETRY_MS);
                else setCover("failed");
              }}
            />
          </>
        )}
      </div>

      <div className="mt-2 flex items-baseline justify-center gap-3">
        <CopyText
          text={post.opus}
          className="font-mono text-2xl font-semibold tracking-tight text-primary"
        />
      </div>

      {post.video && (
        <button
          type="button"
          title="컬렉션에 있는 품번 — 누르면 flay-web 에서 열기"
          className="flex justify-center gap-4 text-warning cursor-pointer active:scale-95 transition-transform"
          onClick={() =>
            openFlayPopup(
              `popup.flay.html?opus=${encodeURIComponent(post.opus)}`,
              `flay.${post.opus}`,
              900,
              1400,
            )
          }
        >
          <span>
            {post.video.rank}
            <sub className="ml-0.5">rank</sub>
          </span>
          <span>
            {post.video.play}
            <sub className="ml-0.5">play</sub>
          </span>
          {post.video.lastModified && (
            <span>
              {formatDate(post.video.lastModified, false)}
              <sub className="ml-0.5">modi.</sub>
            </span>
          )}
        </button>
      )}

      <div className="mt-3 flex w-full flex-col items-center gap-2">
        <CopyText text={post.title} className="text-2xl leading-snug" />
        {needsKo &&
          (titleKo === null ? (
            <div className="h-[33px] w-2/3 animate-pulse rounded-lg bg-foreground/10" />
          ) : (
            <div className="min-h-[33px] text-2xl leading-snug text-muted-foreground">
              {titleKo || "번역하지 못했습니다"}
            </div>
          ))}
      </div>

      {post.actressList.length > 0 && (
        <div className="mt-3 flex flex-wrap justify-center gap-x-5 gap-y-1.5 text-2xl">
          {post.actressList.map((a) => (
            <span key={a.text} className="flex items-baseline gap-2">
              {a.favorite && <span aria-label="즐겨찾기">💛</span>}
              {a.eng && (
                <button
                  type="button"
                  title="누르면 배우 페이지 열기"
                  className="font-semibold text-primary cursor-pointer hover:underline"
                  onClick={() =>
                    openFlayPopup(
                      `popup.actress.html?name=${encodeURIComponent(a.eng)}&s=&e=`,
                      `actress.${a.eng}`,
                      1080,
                      1200,
                    )
                  }
                >
                  {a.eng}
                </button>
              )}
              {a.jap && <CopyText text={a.jap} className="text-muted-foreground" />}
            </span>
          ))}
        </div>
      )}

      {post.tagList.length > 0 && (
        <div className="flex flex-wrap justify-center gap-2">
          {post.tagList.map((t) => (
            <span
              key={t.text}
              className="text-2xl px-2.5 py-0.5 rounded-lg bg-muted text-muted-foreground"
            >
              {t.text}
            </span>
          ))}
        </div>
      )}

      {post.downloadList.length > 0 && (
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          {/* 새 창에서 연다 — 링크가 만료됐으면 사이트가 파일 대신 포스트 화면으로 보내므로, 이 창에서 열면 화면이 넘어간다 */}
          {post.downloadList.map((d) => (
            <a
              key={d.href}
              href={d.href}
              target="_blank"
              rel="noreferrer"
              title="다운로드 링크 열기"
              className="rounded-lg border border-border px-3 py-1.5 text-sm font-mono hover:bg-accent/40 active:scale-95 transition-transform"
            >
              {d.type && <span className="mr-1.5 text-primary">{d.type}</span>}
              {d.text}
            </a>
          ))}
        </div>
      )}

      <div className="flex justify-center gap-4 font-mono text-sm text-muted-foreground">
        <span>출시 {post.release || "-"}</span>
        <a href={post.postedHref} target="_blank" rel="noreferrer" className="hover:underline">
          게시 {post.posted || "-"}
        </a>
        {viewDate && <span>봄 {viewDate}</span>}
      </div>

      <button
        type="button"
        onClick={() => openRegister(post, titleKo ?? "")}
        title="영상 등록 창에 이 포스트의 품번·제목·번역·배우·출시일 넘기기"
        className="absolute bottom-4 left-5 rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform"
      >
        영상 등록
      </button>
      <a
        href={post.opusHref}
        target="_blank"
        rel="noreferrer"
        className="absolute bottom-5 right-5 text-xs text-muted-foreground hover:underline"
      >
        원본 페이지
      </a>
    </div>
  );
}

/**
 * /crawl — 에이전트(Hermes)에 수집 지시를 보내고, 안 본 포스트를 가장 오래된 것부터 한 건씩 본다.
 * 화면에 띄운 포스트는 본 것으로 기록한다.
 *
 * 이동 방향: (최근 · 1페이지 첫 포스트) … (가장 오래된 안 본 포스트 = 시작 위치) … (과거 · 본 것 몇 건).
 * ← · 휠 위 = 최근 쪽, → · 휠 아래 = 과거 쪽.
 */
export default function CrawlPage() {
  const [status, setStatus] = useState<CrawlStatus | null>(null);
  const [prompt, setPrompt] = useState("");
  const [running, setRunning] = useState(false);
  const [tools, setTools] = useState<ToolLine[]>([]);
  const [answer, setAnswer] = useState("");
  const [runError, setRunError] = useState("");
  // 불러온 안 본 포스트(오래된 순). 본 뒤에도 남겨 두어 되돌아갈 수 있다
  const [queue, setQueue] = useState<CrawlPost[]>([]);
  // 시작 위치보다 과거인 본 포스트(가까운 것부터)
  const [older, setOlder] = useState<CrawlPost[]>([]);
  // 현재 위치: 0 이상이면 queue[pos](클수록 최근), 음수면 older[-pos - 1](작을수록 과거)
  const [pos, setPos] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [listError, setListError] = useState("");
  // 목록 조회와 '봤음' 기록을 한 줄로 세워 보낸다 — 둘이 겹치면 조회 응답이 방금 본 것을 반영했는지 알 수 없어
  // 남은 건수가 어긋나고, 다음 묶음에 이미 본 포스트가 섞인다
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const marking = useRef(new Set<string>());
  const loadingMore = useRef(false);
  const preloading = useRef(new Map<string, HTMLImageElement>());
  const wheelLocked = useRef(false);
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const current: CrawlPost | undefined = pos >= 0 ? queue[pos] : older[-pos - 1];

  /** 연결 상태를 조회한다. 실패하면 상태 없음(확인 불가)으로 둔다. */
  const loadStatus = useCallback(async () => {
    try {
      setStatus(await api<CrawlStatus>("/api/crawl/status"));
    } catch {
      setStatus(null);
    }
  }, []);

  /**
   * 요청을 앞선 요청이 끝난 뒤에 보낸다.
   * @param job 보낼 요청
   * @returns 그 요청의 결과
   */
  const enqueue = useCallback(<T,>(job: () => Promise<T>): Promise<T> => {
    const result = chain.current.then(job);
    chain.current = result.catch(() => undefined);
    return result;
  }, []);

  /**
   * 안 본 포스트를 오래된 것부터 한 묶음 불러온다. 과거 쪽 본 포스트도 함께 받는다.
   * @returns 안 본 포스트 전체 건수, 첫 묶음, 과거 쪽 본 포스트
   */
  const fetchBatch = useCallback(
    () =>
      enqueue(() =>
        api<CrawlPostPage>(
          `/api/crawl/posts?unseen=true&oldest=true&limit=${BATCH_SIZE}&offset=0&context=${SEEN_CONTEXT}`,
        ),
      ),
    [enqueue],
  );

  /** 남은 건수를 새로 고치고, 불러온 포스트가 없으면 첫 묶음과 과거 쪽 본 포스트로 채운다. */
  const syncList = useCallback(async () => {
    try {
      const res = await fetchBatch();
      setListError("");
      setRemaining(res.total);
      setQueue((prev) => (prev.length === 0 ? res.items : prev));
      // 과거 쪽은 처음 한 번만 채운다(이후 응답에는 이 화면에서 방금 본 것이 섞인다)
      setOlder((prev) => (prev.length === 0 ? (res.context ?? []) : prev));
    } catch (e) {
      setListError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoaded(true);
    }
  }, [fetchBatch]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadStatus();
    void syncList();
  }, [loadStatus, syncList]);

  // 화면에 띄운 포스트를 본 것으로 기록
  useEffect(() => {
    if (!current || current.seenAt || marking.current.has(current.opus)) return;
    const opus = current.opus;
    marking.current.add(opus);
    enqueue(() =>
      api<{ opus: string; date: number }>(`/api/crawl/seen/${encodeURIComponent(opus)}`, "PUT"),
    )
      .then((res) => {
        setQueue((prev) => prev.map((x) => (x.opus === opus ? { ...x, seenAt: res.date } : x)));
        setRemaining((r) => Math.max(0, r - 1));
      })
      .catch((e) => {
        marking.current.delete(opus);
        setListError(e instanceof Error ? e.message : String(e));
      });
  }, [current, enqueue]);

  /** 과거 쪽(더 오래된) 포스트로. 시작 위치를 지나면 본 포스트가 나온다. */
  const toPast = useCallback(
    () => setPos((p) => Math.max(-older.length, p - 1)),
    [older.length],
  );

  /** 최근 쪽 포스트로. 불러온 끝이면 다음 묶음을 불러와 이어 붙인다. */
  const toRecent = useCallback(async () => {
    if (pos < queue.length - 1) {
      setPos(pos + 1);
      return;
    }
    if (loadingMore.current) return;
    loadingMore.current = true;
    try {
      const res = await fetchBatch();
      const have = new Set(queue.map((x) => x.opus));
      const fresh = res.items.filter((x) => !have.has(x.opus));
      setListError("");
      setRemaining(res.total);
      if (fresh.length > 0) {
        setQueue([...queue, ...fresh]);
        setPos(queue.length);
      }
    } catch (e) {
      setListError(e instanceof Error ? e.message : String(e));
    } finally {
      loadingMore.current = false;
    }
  }, [pos, queue, fetchBatch]);

  // 다음에 볼 포스트의 커버를 미리 받고 제목도 미리 번역해 둔다(최근 쪽 PRELOAD_AHEAD 건 + 과거 쪽 1건)
  // — 이동하자마자 커버와 번역이 보이게.
  // 받는 동안 Image 를 붙잡아 둬야 요청이 중간에 취소되지 않는다
  useEffect(() => {
    for (let i = pos - 1; i <= pos + PRELOAD_AHEAD; i++) {
      const next = i === pos ? undefined : i >= 0 ? queue[i] : older[-i - 1];
      if (!next) continue;
      if (JAPANESE.test(next.title)) translateTitle(next.title).catch(() => {});
      const url = next.cover;
      if (!url || preloading.current.has(url)) continue;
      const img = new Image();
      img.referrerPolicy = "no-referrer";
      img.onload = img.onerror = () => preloading.current.delete(url);
      preloading.current.set(url, img);
      img.src = url;
    }
  }, [pos, queue, older]);

  // 방향키 이동(입력 중에는 무시) — ← 최근, → 과거
  useEffect(() => {
    const onKeyUp = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      if (e.code === "ArrowLeft") void toRecent();
      else if (e.code === "ArrowRight") toPast();
    };
    window.addEventListener("keyup", onKeyUp);
    return () => window.removeEventListener("keyup", onKeyUp);
  }, [toRecent, toPast]);

  /**
   * 휠 이동(위 = 최근, 아래 = 과거). 관성·트랙패드 스크롤은 한 제스처에 이벤트가 수십 개 나오므로, 이벤트가 멎을 때까지 한 번만 이동한다.
   * @param e 휠 이벤트
   */
  const onWheel = (e: React.WheelEvent) => {
    if (wheelTimer.current) clearTimeout(wheelTimer.current);
    wheelTimer.current = setTimeout(() => {
      wheelLocked.current = false;
    }, WHEEL_IDLE_MS);
    if (wheelLocked.current) return;
    wheelLocked.current = true;
    if (e.deltaY < 0) void toRecent();
    else toPast();
  };

  /**
   * 지시를 보내 실행하고 진행 이벤트를 화면에 반영한다. 종료 시 상태 재조회, done 이면 남은 건수 새로고침.
   * @param text 보낼 지시문
   */
  const run = useCallback(
    async (text: string) => {
      const p = text.trim();
      if (!p || running) return;
      setRunning(true);
      setTools([]);
      setAnswer("");
      setRunError("");
      let finished = false;
      try {
        await runCrawl(p, (ev) => {
          if (ev.type === "tool") {
            setTools((list) => [...list, { phase: ev.phase, name: ev.name, preview: ev.preview }]);
          } else if (ev.type === "token") {
            setAnswer((a) => a + ev.text);
          } else if (ev.type === "done") {
            finished = true;
            setAnswer(ev.text);
          } else if (ev.type === "error") {
            setRunError(ev.message);
          }
        });
      } catch (e) {
        setRunError(e instanceof Error ? e.message : String(e));
      } finally {
        setRunning(false);
        void loadStatus();
        if (finished) void syncList();
      }
    },
    [running, loadStatus, syncList],
  );

  const collect = status?.collect;
  const canRecent = pos < queue.length - 1 || remaining > 0;
  const canPast = pos > -older.length;

  return (
    <main className="flex-1 flex flex-col w-full min-h-0">
      <AppHeader active="crawl" />
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
        <div className="mx-auto w-full max-w-[1100px] portrait:max-w-none flex flex-col gap-3">
          {/* 상태 */}
          <div className="flex items-center gap-4 flex-wrap">
            <StatusDot
              label="Hermes"
              up={status ? status.hermes.up : null}
              extra={status?.hermes.model ?? undefined}
            />
            <StatusDot label="flay-web" up={status ? status.flayWeb.up : null} />
            {collect && collect.status !== "idle" && (
              <span className="text-xs text-muted-foreground font-mono">
                마지막 수집 {collect.status} · {collect.page}쪽 읽음 · 신규 {collect.newCount}/
                {collect.collected}
              </span>
            )}
          </div>

          {/* 지시 입력 */}
          <form
            className="flex items-center gap-2 flex-wrap"
            onSubmit={(e) => {
              e.preventDefault();
              void run(prompt);
            }}
          >
            <input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              disabled={running}
              placeholder="에이전트에 지시할 내용을 입력하세요"
              className="flex-1 min-w-[240px] rounded-full border border-border bg-background px-4 py-2 text-sm outline-none focus:border-primary disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={running || !prompt.trim()}
              className="rounded-full bg-primary text-primary-foreground px-[22px] py-[11px] text-sm cursor-pointer active:scale-95 transition-transform disabled:opacity-50 disabled:cursor-default"
            >
              전송
            </button>
            <button
              type="button"
              disabled={running}
              onClick={() => void run(QUICK_PROMPT)}
              className="rounded-lg border border-border px-3 py-2 text-sm cursor-pointer active:scale-95 transition-transform disabled:opacity-50 disabled:cursor-default"
            >
              새 포스트 가져오기
            </button>
          </form>

          {/* 진행 패널 */}
          {(running || tools.length > 0 || answer || runError) && (
            <div className="border border-border bg-card rounded-[18px] p-4 flex flex-col gap-2 text-sm">
              {tools.map((t, i) => (
                <div key={i} className="flex items-baseline gap-2 min-w-0">
                  <span
                    className={`text-xs shrink-0 ${t.phase === "failed" ? "text-destructive" : "text-muted-foreground"}`}
                  >
                    {PHASE_LABEL[t.phase]}
                  </span>
                  <span className="font-mono shrink-0">{t.name}</span>
                  {t.preview && (
                    <span className="text-xs text-muted-foreground truncate">{t.preview}</span>
                  )}
                </div>
              ))}
              {running && !answer && <div className="text-muted-foreground">진행 중…</div>}
              {answer && <div className="whitespace-pre-wrap">{answer}</div>}
              {runError && <div className="text-destructive">오류: {runError}</div>}
            </div>
          )}

          {/* 안 본 포스트 — 오래된 것부터 한 건씩 */}
          <div className="flex items-center gap-3 pt-1">
            <h2 className="font-semibold tracking-tight">안 본 포스트</h2>
            <span className="text-xs font-mono text-muted-foreground">
              {remaining.toLocaleString("ko-KR")}건 남음
            </span>
            <div className="ml-auto flex items-center gap-2">
              <button
                type="button"
                disabled={!canRecent}
                onClick={() => void toRecent()}
                title="최근 쪽 포스트 — ← · 휠 위"
                className="rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform disabled:opacity-40 disabled:cursor-default"
              >
                ← 최근
              </button>
              <button
                type="button"
                disabled={!canPast}
                onClick={toPast}
                title="과거 쪽 포스트 — → · 휠 아래"
                className="rounded-lg border border-border px-3 py-1.5 text-sm cursor-pointer active:scale-95 transition-transform disabled:opacity-40 disabled:cursor-default"
              >
                과거 →
              </button>
            </div>
          </div>
          {listError && <div className="text-sm text-destructive">{listError}</div>}
          {current ? (
            <PostView key={current.opus} post={current} seenBefore={pos < 0} onWheel={onWheel} />
          ) : (
            loaded &&
            !listError && (
              <div className="text-sm text-muted-foreground py-6 text-center">
                안 본 포스트가 없습니다.
              </div>
            )
          )}
        </div>
      </div>
    </main>
  );
}
