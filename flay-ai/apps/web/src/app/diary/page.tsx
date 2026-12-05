"use client";

import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import AppHeader from "../_components/AppHeader";
import MediaPane from "./MediaPane";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "https://ai.kamoru.jk:8000";
const MAX_IMAGES = 8;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB (config.upload_max_bytes 와 일치)
const MAX_VIDEO_BYTES = 100 * 1024 * 1024; // 100MB (config.upload_video_max_bytes 와 일치)
const MAX_VIDEOS = 4; // 한 메시지당 동영상 상한(백엔드 MAX_VIDEOS 와 일치)
const HIST_PAGE = 5; // 이전 일기 한 번에 불러올 세션 수(화면 채울 만큼)
const PIN_TOP = 44; // 보낸 글 상단 정렬 위치(sticky 날짜 헤더 높이만큼 내려 가리지 않게)

// 회상된 과거 세션(그때 일기 원문 전체)
// 일기 태그 — source: llm(자동) | manual(직접 추가). person 은 사람 사전에 있는 이름.
type TagItem = { tag: string; source: string; person: boolean };
type RecallMessage = {
  id?: number;
  role: string;
  content: string;
  raw_html?: string | null;
  created_at: string;
  tags?: TagItem[];
};
type RecallSession = {
  session_id: number;
  date: string;
  title?: string | null;
  weather?: string | null;
  score?: number;
  messages: RecallMessage[];
};

type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  images?: string[]; // 사용자 첨부 이미지(미리보기 dataURL)
  videos?: string[]; // 사용자 첨부 동영상(업로드된 asset URL)
  recall?: RecallSession[];
  messageId?: number; // 서버 user 행 id(태그 편집용, tags 이벤트로 수신)
  tags?: TagItem[];
  // 회상 질문으로 판정됐지만 못 찾은 경우(not_found 이벤트): 원문과 그 사용자 메시지 id.
  // 질문은 저장되지 않으므로, 오판이면 '일기로 저장' 버튼으로 되살린다.
  notFound?: { query: string; userId: string };
  status: "streaming" | "done" | "error" | "aborted";
  error?: string;
};

// 전송 대기 첨부 — 이미지는 dataURL(기존 계약), 동영상은 즉시 업로드된 asset URL + 로컬 미리보기
type PendingItem =
  { kind: "image"; data: string } | { kind: "video"; url: string; preview: string };

// 레거시 일기 HTML 의 이미지 src(/static/diary-assets/..)를 API 절대경로로 치환
function withImageHost(html: string): string {
  return html.replaceAll('src="/static/diary-assets/', `src="${API_BASE}/static/diary-assets/`);
}

// 메시지 id(`u-<ts>`/`a-<ts>`)에서 작성 시각을 복원해 "오후 9:24" 형태로
function msgTime(id: string): string {
  const ts = Number(id.replace(/^[ua]-/, ""));
  if (!Number.isFinite(ts)) return "";
  return new Date(ts).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
}

// 오늘 날짜 구분선 라벨 — "2026년 6월 20일 · 오늘"
function todayLabel(): string {
  const d = new Date();
  const date = d.toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" });
  return `${date} · 오늘`;
}

// ISO created_at → "오후 9:24" (이전 일기 메시지 시각)
function timeLabel(created?: string | null): string {
  if (!created) return "";
  const d = new Date(created);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
}

// "YYYY-MM-DD" → "2025년 3월 21일" (이전 일기 날짜 구분선)
/**
 * 맞장구·요약을 한 문장씩 줄바꿈 — 문장 끝(.!?) 뒤 공백을 줄바꿈으로 바꾼다.
 * 글자 뒤의 문장부호만 끊는다(숫자 뒤 마침표 '3. 5', 말줄임표 '...' 는 그대로).
 * @param text 한 덩어리로 온 글
 * @returns 문장마다 줄을 나눈 글(표시 쪽에서 whitespace-pre-wrap 로 보여준다)
 */
function breakSentences(text: string): string {
  return text.replace(/([가-힣ㄱ-ㅎㅏ-ㅣ)"'’”](?:\.|[!?]+))[ \t]+/g, "$1\n");
}

function dateLabel(date?: string | null): string {
  if (!date) return "";
  const d = new Date(date + "T00:00:00");
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" });
}

/* ---------- 라인 아이콘(stroke 1.6, currentColor) ---------- */
function Ico({
  size = 16,
  sw = 1.6,
  children,
}: {
  size?: number;
  sw?: number;
  children: ReactNode;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={sw}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}
const SunIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M5 5l1.4 1.4M17.6 17.6L19 19M2 12h2M20 12h2M5 19l1.4-1.4M17.6 6.4L19 5" />
  </Ico>
);
const CloudIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <path d="M17.5 19a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.6 1.5A4 4 0 0 0 6.5 19h11Z" />
  </Ico>
);
const RainIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <path d="M17.5 16a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.6 1.5A4 4 0 0 0 6.5 16" />
    <path d="M8 19l-1 2M12 19l-1 2M16 19l-1 2" />
  </Ico>
);
const SnowIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <path d="M17.5 16a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.6 1.5A4 4 0 0 0 6.5 16" />
    <path d="M8 19h.01M12 21h.01M16 19h.01" />
  </Ico>
);
const BookmarkIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
  </Ico>
);
const ImageIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <circle cx="9" cy="9" r="1.8" />
    <path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
  </Ico>
);
const SendIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <polyline points="9 10 4 15 9 20" />
    <path d="M20 4v7a4 4 0 0 1-4 4H4" />
  </Ico>
);
const ClockIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Ico>
);

// 날씨 → 라인 아이콘(이모지 대체). 미지의 값은 원문 텍스트로 폴백.
const WEATHER_MAP: Record<string, ({ size }: { size?: number }) => ReactNode> = {
  sunny: SunIco,
  cloudy: CloudIco,
  rainy: RainIco,
  snowy: SnowIco,
};
function WeatherIcon({ weather, size = 15 }: { weather?: string | null; size?: number }) {
  if (!weather) return null;
  const C = WEATHER_MAP[weather];
  return C ? <C size={size} /> : <span className="font-sans text-xs">{weather}</span>;
}

// 날짜 구분선 — 양쪽 hairline + 가운데 대문자 라벨.
// sticky: 그 날짜 구간을 스크롤하는 동안 상단에 책갈피처럼 고정(다음 날짜가 밀어올림).
// 배경(반투명+blur)으로 아래 글이 비치지 않게 마스킹, -mx-6 px-6 로 내부 폭 전체를 덮는다.
function DateDivider({ label }: { label: string }) {
  return (
    <div className="sticky top-0 z-10 -mx-6 px-6 py-2.5 bg-background/95 backdrop-blur-sm">
      <div className="flex items-center gap-3">
        <div className="flex-1 h-px bg-border" />
        <span className="font-sans inline-flex items-center rounded-full bg-[var(--diary-accent-soft)] px-3.5 py-1 text-[13px] font-semibold tracking-[0.02em] text-[var(--diary-accent)] ring-1 ring-[var(--diary-accent)]/25">
          {label}
        </span>
        <div className="flex-1 h-px bg-border" />
      </div>
    </div>
  );
}

// AI 응답 = 동행 노트 — 좌측 거터에 강조점 + 강조색 바탕 말풍선(본문과 구분되면서 또렷하게)
// 미디어 확대 보기 — 일기 안의 사진/영상을 클릭하면 화면에 맞게 최대화(영상은 바로 재생).
// 열기 함수는 컨텍스트로 내려보내 raw_html(innerHTML) 안의 <img>/<video> 도 위임 클릭으로 잡는다.
type MediaViewer = { kind: "image" | "video"; src: string };
const ViewerContext = createContext<(v: MediaViewer) => void>(() => {});

/** diary-html(innerHTML) 컨테이너용 클릭 위임 — IMG/VIDEO 를 누르면 뷰어로 */
function useMediaClick() {
  const open = useContext(ViewerContext);
  return useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const el = e.target as HTMLElement;
      if (el instanceof HTMLImageElement && el.src) {
        e.preventDefault();
        open({ kind: "image", src: el.src });
      } else if (el instanceof HTMLVideoElement && el.currentSrc) {
        e.preventDefault();
        el.pause();
        open({ kind: "video", src: el.currentSrc || el.src });
      }
    },
    [open]
  );
}

function Lightbox({ viewer, onClose }: { viewer: MediaViewer | null; onClose: () => void }) {
  useEffect(() => {
    if (!viewer) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewer, onClose]);
  if (!viewer) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
      onClick={onClose}
    >
      <button
        type="button"
        aria-label="닫기"
        onClick={onClose}
        className="absolute top-4 right-5 text-white/80 hover:text-white text-2xl leading-none"
      >
        ×
      </button>
      <div className="max-h-full max-w-full" onClick={(e) => e.stopPropagation()}>
        {viewer.kind === "image" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={viewer.src}
            alt=""
            className="max-h-[92vh] max-w-[94vw] rounded-lg object-contain"
          />
        ) : (
          <video
            src={viewer.src}
            controls
            autoPlay
            playsInline
            className="max-h-[92vh] max-w-[94vw] rounded-lg"
          />
        )}
      </div>
    </div>
  );
}

function Companion({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-3.5 pl-1 pr-0.5 py-0.5">
      <div className="shrink-0 w-[22px] flex justify-center pt-[26px]">
        <span className="w-1.5 h-1.5 rounded-full bg-[var(--diary-accent)]" />
      </div>
      <div className="rounded-[18px] bg-[var(--diary-accent-soft)] px-4 py-3 text-[20px] leading-[1.75] text-foreground whitespace-pre-wrap max-w-[560px]">
        {children}
      </div>
    </div>
  );
}

// 나타날 때 보이는 위치로 스크롤하는 래퍼 — 맞장구·요약 결과가 하단 컴포저 뒤에 숨지 않게.
// minH 면 글이 오기 전에도 100px 자리를 잡아 두고(레이아웃 점프 방지), 글이 오면 그 자리에 채워진다.
function Reveal({ children, minH }: { children: ReactNode; minH?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, []);
  return (
    <div ref={ref} className={minH ? "min-h-[100px]" : undefined}>
      {children}
    </div>
  );
}

// 타이핑 인디케이터(점 3개 + 경과초) — 동행 노트와 같은 거터/강조색
function TypingDots() {
  const [sec, setSec] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const id = setInterval(() => setSec(Math.floor((performance.now() - start) / 1000)), 200);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="flex gap-3.5 pl-1 pr-0.5 py-0.5 items-center">
      <div className="shrink-0 w-[22px] flex justify-center">
        <span className="w-1.5 h-1.5 rounded-full bg-[var(--diary-accent)] opacity-80" />
      </div>
      <div className="inline-flex items-center gap-2">
        <span className="inline-flex items-center gap-1">
          {[0, 0.15, 0.3].map((d) => (
            <span
              key={d}
              className="h-1.5 w-1.5 rounded-full bg-[var(--diary-accent)] opacity-60 animate-bounce"
              style={{ animationDelay: `${d}s` }}
            />
          ))}
        </span>
        {sec >= 1 && (
          <span className="font-sans text-xs tabular-nums text-muted-foreground">{sec}s</span>
        )}
      </div>
    </div>
  );
}

// 회상 = '그때의 기억' 타임라인 노드 + 종이 카드. memo — 스트리밍 토큰마다 리렌더되어
// 흔들리지 않게(부모 text 변경과 무관, s 참조 고정).
const RecallCard = memo(function RecallCard({ s, last }: { s: RecallSession; last?: boolean }) {
  const onMedia = useMediaClick();
  return (
    <div className="flex gap-4">
      {/* 타임라인 레일 — 속 빈 강조 노드 + 세로 룰 */}
      <div className="shrink-0 w-3.5 flex flex-col items-center">
        <span className="w-[11px] h-[11px] rounded-full bg-background border-2 border-[var(--diary-accent)] mt-[18px]" />
        {!last && <span className="flex-1 w-0.5 bg-border mt-1" />}
      </div>
      {/* 기억 카드 — 종이 + 상단 강조 룰 + 부드러운 그림자 */}
      <div className="relative flex-1 mb-[18px] overflow-hidden rounded-2xl border border-border bg-card px-[18px] pt-4 pb-[18px] shadow-[0_8px_24px_rgba(0,0,0,0.05)]">
        <div className="absolute top-0 inset-x-0 h-[3px] bg-[var(--diary-accent)] opacity-50" />
        <div className="flex items-center gap-2.5 mb-3">
          <span className="font-mono text-[11.5px] text-[var(--diary-accent)] bg-[var(--diary-accent-soft)] px-2.5 py-[3px] rounded-full tracking-[0.02em]">
            {s.date}
          </span>
          {s.weather && (
            <span className="text-[var(--diary-accent)]">
              <WeatherIcon weather={s.weather} size={15} />
            </span>
          )}
          {s.title && <span className="text-[15px] font-semibold text-foreground">{s.title}</span>}
        </div>
        <div className="flex flex-col gap-1">
          {s.messages.map((m, i) =>
            m.raw_html ? (
              <div
                key={i}
                className="diary-html text-[15px] leading-[1.7] text-foreground [&_img]:max-w-full [&_img]:rounded-lg [&_img]:my-2 [&_video]:max-w-full [&_video]:rounded-lg [&_video]:my-2 [&_h3]:font-semibold [&_p]:my-1"
                onClick={onMedia}
                dangerouslySetInnerHTML={{ __html: withImageHost(m.raw_html) }}
              />
            ) : m.role === "user" ? (
              <p
                key={i}
                className="m-0 text-[15px] leading-[1.7] text-foreground whitespace-pre-wrap"
              >
                {m.content}
              </p>
            ) : (
              <p
                key={i}
                className="m-0 pl-3 border-l-2 border-[var(--diary-accent-soft)] text-[13.5px] leading-[1.65] text-muted-foreground italic whitespace-pre-wrap"
              >
                {m.content}
              </p>
            )
          )}
        </div>
      </div>
    </div>
  );
});

function AssistantBlock({
  msg,
  onSaveEntry,
}: {
  msg: Message;
  onSaveEntry?: (msg: Message) => void;
}) {
  return (
    <div className="space-y-3">
      {/* AI 응답(동행 노트) */}
      {msg.text && <Companion>{msg.text}</Companion>}
      {/* 회상 질문으로 봤지만 못 찾음 — 사실은 일기였다면 저장할 수 있게 */}
      {msg.notFound && msg.status === "done" && onSaveEntry && (
        <div className="flex items-center justify-end gap-3 font-sans text-xs text-muted-foreground">
          <span>질문으로 봐서 저장하지 않았어요.</span>
          <button
            type="button"
            onClick={() => onSaveEntry(msg)}
            className="rounded-lg border border-border px-2.5 py-1 text-foreground hover:border-[var(--diary-accent)] hover:text-[var(--diary-accent)] active:scale-95"
          >
            일기로 저장
          </button>
        </div>
      )}
      {msg.status === "streaming" && !msg.text && <TypingDots />}
      {/* 회상 타임라인 — 노트 아래에 '그때의 기억'을 펼침 */}
      {msg.recall && msg.recall.length > 0 && (
        <div className="mt-1">
          <div className="font-sans flex items-center gap-1.5 mb-3.5 text-[12.5px] tracking-[0.04em] text-muted-foreground">
            <span className="text-[var(--diary-accent)]">
              <BookmarkIco size={14} />
            </span>
            그때의 기억 · {msg.recall.length}
          </div>
          {msg.recall.map((s, i) => (
            <RecallCard key={s.session_id} s={s} last={i === msg.recall!.length - 1} />
          ))}
        </div>
      )}
      {msg.status === "error" && (
        <div className="font-sans text-xs text-destructive">⚠ {msg.error}</div>
      )}
    </div>
  );
}

// SSE 본문 읽기 — data: 줄마다 JSON 1건을 onEvent 로 전달(반응 스트림용; 일기 전송은 send 안의 인라인 파서)
async function readSse(
  body: ReadableStream<Uint8Array>,
  onEvent: (ev: { type?: string; [k: string]: unknown }) => void
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const parts = buf.split(/\r?\n\r?\n/);
    buf = parts.pop() ?? "";
    for (const block of parts) {
      const payload = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n")
        .trim();
      if (!payload) continue;
      try {
        onEvent(JSON.parse(payload));
      } catch {
        /* 깨진 조각은 무시 */
      }
    }
  }
}

// 일기 한 편의 #태그 칩 — 클릭 = 그 태그로 이전 일기 필터, × = 삭제(LLM 태그는 '거부'로 기억되어
// 앞으로 덜 뽑힘), + = 직접 추가. 사람 이름은 강조색.
function TagChips({
  messageId,
  tags,
  onChange,
}: {
  messageId: number;
  tags: TagItem[];
  onChange: (tags: TagItem[]) => void;
}) {
  // editing: "" = 새 태그 입력 중, 태그 문자열 = 그 태그를 고치는 중, null = 입력 없음
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const api = async (path: string, init?: RequestInit) => {
    const r = await fetch(`${API_BASE}/api/diary/messages/${messageId}/tags${path}`, init);
    if (r.ok) onChange(((await r.json()).tags ?? []) as TagItem[]);
  };
  const remove = (tag: string) => api(`/${encodeURIComponent(tag)}`, { method: "DELETE" });
  const add = (tag: string) =>
    api("", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tag }),
    });

  // 입력 확정: 새 태그면 추가, 기존 태그를 고친 것이면 rename(거부 아님 — 사람 이름이면 사전 등록 +
  // 모든 일기에 적용, 그 외는 이 일기만. 다른 일기의 칩은 다시 불러올 때 반영)
  const commit = async () => {
    const tag = draft.trim().replace(/^#/, "");
    const prev = editing;
    setEditing(null);
    setDraft("");
    if (!tag || prev === null || tag === prev) return;
    setBusy(true);
    try {
      if (prev)
        await api(`/${encodeURIComponent(prev)}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tag }),
        });
      else await add(tag);
    } finally {
      setBusy(false);
    }
  };
  const input = (
    <input
      autoFocus
      value={draft}
      disabled={busy}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void commit();
        } else if (e.key === "Escape") {
          setEditing(null);
          setDraft("");
        }
      }}
      placeholder="태그"
      className="w-24 border-b border-border bg-transparent px-1 py-[2px] text-[12.5px] outline-none focus:border-[var(--diary-accent)]"
    />
  );

  return (
    <div className="font-sans flex flex-wrap items-center gap-x-1.5 gap-y-1 mt-3 text-[12.5px]">
      {tags.map((t) =>
        editing === t.tag ? (
          <span key={t.tag}>{input}</span>
        ) : (
          <span
            key={t.tag}
            className={
              "group inline-flex items-center gap-0.5 leading-[18px] " +
              (t.person ? "text-[var(--diary-accent)]" : "text-muted-foreground")
            }
          >
            <button
              type="button"
              title="태그 수정"
              disabled={busy}
              onClick={() => {
                setEditing(t.tag);
                setDraft(t.tag);
              }}
              className="cursor-text hover:underline"
            >
              #{t.tag}
            </button>
            <button
              type="button"
              title="태그 삭제"
              disabled={busy}
              onClick={() => void remove(t.tag)}
              className="ml-0.5 px-1 text-[14px] leading-none cursor-pointer opacity-35 transition-opacity hover:opacity-100 hover:text-destructive"
            >
              ×
            </button>
          </span>
        )
      )}
      {editing === "" ? (
        input
      ) : (
        <button
          type="button"
          title="태그 추가"
          onClick={() => {
            setEditing("");
            setDraft("");
          }}
          className="px-1 leading-[18px] text-muted-foreground opacity-50 hover:opacity-100"
        >
          +
        </button>
      )}
    </div>
  );
}

// 맞장구 — 처음엔 버튼만 있다가 누르면 패널로 펼쳐진다(자동 생성 없음, 비저장).
// 받은 맞장구가 없으면 생성하고 있으면 보여 주기만 한다. 패널 왼쪽 위 '맞장구' = 하나 더
// (앞의 것은 그대로 두고 아래에 쌓인다), 오른쪽 아래 '닫기' = 접기.
function ReactButton({
  sessionId,
  below,
  extra,
}: {
  sessionId: number;
  below?: ReactNode; // 노트 아래, 액션 줄 위에 끼울 내용(이전 일기의 요약 블록)
  extra?: ReactNode; // 액션 줄에 함께 둘 버튼(요약)
}) {
  const [streaming, setStreaming] = useState(false);
  // 이 화면에서 받은 맞장구(휘발성, 받은 순서) — '더' 를 누르면 최근 것을 서버로 보내 다른 대목을 짚게 한다
  const [notes, setNotes] = useState<string[]>([]);
  const [live, setLive] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false); // 기본은 접힘 — 버튼으로 펼치고 '닫기' 로 접는다
  const [runId, setRunId] = useState(0); // 요청마다 증가 → Reveal 이 다시 마운트되어 새 글 위치로 스크롤

  const run = async () => {
    setRunId((n) => n + 1);
    setOpen(true);
    setStreaming(true);
    setLive("");
    setErr(null);
    let text = "";
    try {
      const r = await fetch(`${API_BASE}/api/diary/sessions/${sessionId}/react`, {
        method: "POST",
        headers: { accept: "text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ previous: notes.slice(-3) }),
      });
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      await readSse(r.body, (ev) => {
        if (ev.type === "token") {
          text += String(ev.text ?? "");
          setLive(text);
        } else if (ev.type === "done") {
          text = String(ev.message ?? text);
        } else if (ev.type === "error") {
          setErr(String(ev.message ?? "unknown error"));
        }
      });
      if (text) setNotes((p) => [...p, text]);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setStreaming(false);
      setLive("");
    }
  };

  // 패널의 '맞장구'·'닫기' 와 접힌 버튼 공통 모양(모서리만 자리마다 다르게)
  const tabCls =
    "font-sans inline-flex cursor-pointer items-center px-3.5 py-1.5 text-xs font-semibold text-[var(--diary-accent)] bg-[var(--diary-accent)]/15 hover:bg-[var(--diary-accent)]/25 disabled:cursor-default disabled:opacity-60";
  // 맞장구 한 건 — TypingDots 와 같은 거터(강조점) + 일기 본문과 같은 크기의 글
  const row = (text: string, key?: number) => (
    <div key={key} className="flex gap-3.5 pl-1 pr-0.5 py-0.5">
      <div className="shrink-0 w-[22px] flex justify-center pt-[12px]">
        <span className="w-1.5 h-1.5 rounded-full bg-[var(--diary-accent)]" />
      </div>
      <div className="whitespace-pre-wrap text-[20px] leading-[1.5] text-foreground">
        {breakSentences(text)}
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-3">
      {open && (
        <Reveal>
          <div className="overflow-hidden rounded-[18px] bg-[var(--diary-accent-soft)]">
            <button
              type="button"
              onClick={() => void run()}
              disabled={streaming}
              title="맞장구 하나 더"
              className={tabCls + " rounded-br-[10px]"}
            >
              {streaming ? "맞장구 치는 중…" : "맞장구"}
            </button>
            <div className="flex flex-col gap-3 px-3 pt-2 pb-1">
              {notes.map((n, i) => row(n, i))}
              {streaming && (
                // 새 글 자리(보이는 위치로 스크롤) — 첫 글자가 오기 전엔 점 3개
                <Reveal key={runId}>{live ? row(live) : <TypingDots />}</Reveal>
              )}
              {err && <div className="font-sans px-2 text-xs text-destructive">⚠ {err}</div>}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setOpen(false)}
                disabled={streaming}
                title="맞장구 닫기"
                className={tabCls + " rounded-tl-[10px]"}
              >
                닫기
              </button>
            </div>
          </div>
        </Reveal>
      )}
      {below}
      {/* 접혀 있을 땐 왼쪽에 맞장구 버튼, 오른쪽엔 나머지 액션(요약 …) */}
      <div className="flex items-center justify-between gap-4">
        {open ? (
          <span />
        ) : (
          <button
            type="button"
            onClick={() => {
              if (notes.length)
                setOpen(true); // 받은 맞장구가 있으면 보여 주기만
              else void run(); // 없으면 생성
            }}
            className={tabCls + " rounded-lg"}
          >
            맞장구
          </button>
        )}
        <div className="flex items-center gap-4">{extra}</div>
      </div>
    </div>
  );
}

// 태그 관리 패널 — 전체 태그(건수순) 클릭 = 필터, 합치기(alias → canonical) 로 표기 통일
function TagPanel({ onFilter, onClose }: { onFilter: (tag: string) => void; onClose: () => void }) {
  const [items, setItems] = useState<{ tag: string; count: number; person: boolean }[]>([]);
  const [q, setQ] = useState("");
  const [alias, setAlias] = useState("");
  const [canonical, setCanonical] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`${API_BASE}/api/diary/tags`);
    if (r.ok) setItems(((await r.json()).items ?? []) as typeof items);
  }, []);
  useEffect(() => {
    // 패널이 열릴 때 목록 로드(데이터 로딩 패턴)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const merge = async () => {
    if (!alias.trim() || !canonical.trim()) return;
    const r = await fetch(`${API_BASE}/api/diary/tags/merge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ alias: alias.trim(), canonical: canonical.trim() }),
    });
    if (!r.ok) {
      setMsg("합치기 실패");
      return;
    }
    const j = await r.json();
    setItems((j.items ?? []) as typeof items);
    setMsg(`${alias} → ${canonical} (${j.changed}편 변경)`);
    setAlias("");
    setCanonical("");
  };

  const shown = q ? items.filter((t) => t.tag.includes(q)) : items;
  return (
    <div className="font-sans absolute right-4 top-14 z-40 w-[360px] max-h-[70vh] overflow-y-auto rounded-[18px] border border-border bg-card p-4 flex flex-col gap-3 text-sm">
      <div className="flex items-center gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="태그 찾기"
          className="flex-1 border-b border-border bg-transparent px-1 py-1 outline-none focus:border-[var(--diary-accent)]"
        />
        <button
          type="button"
          onClick={onClose}
          className="text-muted-foreground hover:text-foreground"
        >
          닫기
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {shown.map((t) => (
          <span
            key={t.tag}
            className={
              "inline-flex items-center gap-1 mr-2 text-[12.5px] " +
              (t.person ? "text-[var(--diary-accent)]" : "text-muted-foreground")
            }
          >
            <button type="button" onClick={() => onFilter(t.tag)} className="hover:underline">
              #{t.tag}
            </button>
            <span className="opacity-60">{t.count}</span>
            <button
              type="button"
              title="이 태그를 다른 태그로 합치기"
              onClick={() => setAlias(t.tag)}
              className="opacity-50 hover:opacity-100"
            >
              →
            </button>
          </span>
        ))}
        {shown.length === 0 && <span className="text-muted-foreground">태그 없음</span>}
      </div>
      <div className="flex items-center gap-1.5 border-t border-border pt-3">
        <input
          value={alias}
          onChange={(e) => setAlias(e.target.value)}
          placeholder="없앨 표기"
          className="w-28 border-b border-border bg-transparent px-1 py-1 outline-none focus:border-[var(--diary-accent)]"
        />
        <span className="text-muted-foreground">→</span>
        <input
          value={canonical}
          onChange={(e) => setCanonical(e.target.value)}
          placeholder="남길 표기"
          className="w-28 border-b border-border bg-transparent px-1 py-1 outline-none focus:border-[var(--diary-accent)]"
        />
        <button
          type="button"
          onClick={() => void merge()}
          disabled={!alias.trim() || !canonical.trim()}
          className="rounded-lg border border-border px-2.5 py-1 active:scale-95 disabled:opacity-40"
        >
          합치기
        </button>
      </div>
      {msg && <div className="text-xs text-muted-foreground">{msg}</div>}
    </div>
  );
}

// 이전 일기 한 메시지 — 사용자 = 세리프 본문(또는 raw_html) + 태그 칩
function PastMessage({ m }: { m: RecallMessage }) {
  const onMedia = useMediaClick();
  const [tags, setTags] = useState<TagItem[]>(m.tags ?? []);
  if (m.role !== "user") return null;
  return (
    <article className="px-0.5 pt-1 pb-2">
      {timeLabel(m.created_at) && (
        <div className="font-sans flex items-center gap-2 mb-3 text-[12.5px] tracking-[0.02em] text-muted-foreground">
          <span>{timeLabel(m.created_at)}</span>
        </div>
      )}
      {m.raw_html ? (
        <div
          className="diary-html text-[20px] leading-[1.75] text-foreground [&_img]:max-w-[360px] [&_img]:rounded-[10px] [&_img]:my-2 [&_video]:max-w-[360px] [&_video]:rounded-[10px] [&_video]:my-2 [&_h3]:font-semibold [&_p]:my-1"
          onClick={onMedia}
          dangerouslySetInnerHTML={{ __html: withImageHost(m.raw_html) }}
        />
      ) : (
        <div
          className="whitespace-pre-wrap text-[20px] leading-[1.75] text-foreground"
          style={{ letterSpacing: "0.005em" }}
        >
          {m.content}
        </div>
      )}
      {m.id != null && <TagChips messageId={m.id} tags={tags} onChange={setTags} />}
    </article>
  );
}

// 이전 일기 한 세션 — 날짜 구분선 + 요약·반응 버튼 + 그날의 글(태그 포함) + 노트 1개.
// 요약은 온디맨드 생성(저장 안 함 — 품질 확인 단계), 받은 결과는 컴포넌트 상태에 캐시.
// 노트(LLM 반응)는 저장된 것이 있으면 보여주고, '반응' 버튼으로 새로 받으면 교체(서버도 교체 저장).
// 일기 한 편의 액션 묶음 — 맞장구(ReactButton) + 요약(온디맨드, 컴포넌트 상태에 캐시).
// 이전 일기와 오늘 일기가 같이 쓴다. 오늘 일기는 글이 늘면 key 를 바꿔 다시 마운트(요약 캐시 초기화).
function SessionActions({ sessionId }: { sessionId: number }) {
  const [sumText, setSumText] = useState<string | null>(null);
  const [sumOpen, setSumOpen] = useState(false);
  const [sumLoading, setSumLoading] = useState(false);
  const [sumNote, setSumNote] = useState<string | null>(null);

  const toggleSummary = useCallback(async () => {
    if (sumOpen) {
      setSumOpen(false);
      return;
    }
    if (sumText != null) {
      setSumOpen(true);
      return;
    }
    setSumLoading(true);
    setSumNote(null);
    try {
      const r = await fetch(`${API_BASE}/api/diary/sessions/${sessionId}/summary`, {
        method: "POST",
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (j.too_short) {
        setSumNote("요약이 필요할 만큼 길지 않아요.");
        return;
      }
      setSumText(String(j.summary ?? ""));
      setSumOpen(true);
    } catch {
      setSumNote("요약 생성에 실패했어요. 잠시 후 다시 시도해 주세요.");
    } finally {
      setSumLoading(false);
    }
  }, [sumOpen, sumText, sessionId]);

  return (
    <ReactButton
      sessionId={sessionId}
      below={
        sumLoading ? (
          <Reveal minH>
            <TypingDots />
          </Reveal>
        ) : sumOpen && sumText ? (
          <Reveal key={sumText}>
            <div className="flex gap-3.5 pl-1 pr-0.5 py-0.5">
              <div className="shrink-0 w-[22px] flex justify-center pt-[10px]">
                <span className="font-sans text-[10px] tracking-[0.06em] text-[var(--diary-accent)]">
                  요약
                </span>
              </div>
              <div className="text-[20px] leading-[1.75] text-foreground/90 whitespace-pre-wrap max-w-[560px]">
                {breakSentences(sumText)}
              </div>
            </div>
          </Reveal>
        ) : null
      }
      extra={
        <>
          {sumNote && (
            <span className="font-sans text-xs text-muted-foreground opacity-80">{sumNote}</span>
          )}
          <button
            type="button"
            onClick={() => void toggleSummary()}
            disabled={sumLoading}
            className="font-sans inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-[var(--diary-accent)] disabled:cursor-default disabled:opacity-50"
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 6h16M4 12h10M4 18h6" />
            </svg>
            {sumLoading ? "요약 중…" : sumOpen ? "요약 닫기" : "요약"}
          </button>
        </>
      }
    />
  );
}

// 이전 일기 한 세션 — 날짜 구분선 + 글(태그 포함) + 액션(맞장구·요약, 둘 다 요청 때만 생성·비저장)
function PastSession({ s }: { s: RecallSession }) {
  return (
    <div data-session={s.session_id} className="flex flex-col gap-[18px]">
      <DateDivider label={dateLabel(s.date)} />
      {s.messages.map((m, i) => (
        <PastMessage key={i} m={m} />
      ))}
      <SessionActions sessionId={s.session_id} />
    </div>
  );
}

export default function DiaryPage() {
  // 일기/미디어 뷰 전환 — 두 패널을 모두 마운트한 채 visibility 로만 전환해
  // 각 화면의 스크롤·로드 상태·입력이 서로 오갈 때 그대로 유지된다.
  const [view, setView] = useState<"diary" | "media">("diary");
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<PendingItem[]>([]); // 전송 대기 첨부(이미지/동영상)
  const [uploading, setUploading] = useState(0); // 진행 중 동영상 업로드 수(전송 잠금)
  const [busy, setBusy] = useState(false);
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [viewer, setViewer] = useState<MediaViewer | null>(null); // 사진/영상 확대 보기
  const [tagFilter, setTagFilter] = useState<string | null>(null); // 이전 일기 태그 필터
  const [tagPanel, setTagPanel] = useState(false); // 태그 관리 패널 표시
  const [dragOver, setDragOver] = useState(false); // 이미지 드래그 오버 표시
  const dragDepth = useRef(0); // 자식 위를 지날 때 dragleave 오작동 방지(깊이 카운트)
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pendingTopRef = useRef<string | null>(null); // 상단 정렬 대기 중인 질문 id
  const pinDeadlineRef = useRef(0); // 이 시각까지만 상단 정렬 시도(회상 도착 대기)
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  // 이전 일기 열람(위로 무한 스크롤) — 과거→최신 순으로 보관
  const [history, setHistory] = useState<RecallSession[]>([]);
  const [histOffset, setHistOffset] = useState(0);
  const [histHasMore, setHistHasMore] = useState(true);
  const [histLoading, setHistLoading] = useState(false);
  const [histLoaded, setHistLoaded] = useState(false); // 한 번이라도 불러왔는지
  const seenSessions = useRef<Set<number>>(new Set()); // 중복 세션 방지
  const anchorIdRef = useRef<number | null>(null); // prepend 위치 보존 기준(현재 맨 위 세션) id
  const anchorTopRef = useRef(0); // 그 세션의 뷰포트 상단 기준 오프셋(이 위치로 복원)
  const histToBottomRef = useRef(false); // 첫 로드 후 초기 위치 결정
  const initialPinRef = useRef(false); // 첫 로드 초기 배치 중(이미지 로드마다 재정렬) 여부

  const readAsDataUrl = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(file);
    });

  // 동영상 1개를 multipart 로 즉시 업로드 → asset URL (100MB 급이라 base64 JSON 부적합)
  const uploadVideo = useCallback(async (f: File): Promise<string | null> => {
    const fd = new FormData();
    fd.append("file", f);
    setUploading((n) => n + 1);
    try {
      const r = await fetch(`${API_BASE}/api/diary/upload`, { method: "POST", body: fd });
      if (!r.ok) {
        const detail = await r
          .json()
          .then((j) => j.detail)
          .catch(() => `HTTP ${r.status}`);
        alert(`${f.name || "동영상"} 업로드 실패: ${detail}`);
        return null;
      }
      const j = await r.json();
      return typeof j.url === "string" ? j.url : null;
    } catch (e) {
      alert(`${f.name || "동영상"} 업로드 실패: ${(e as Error).message}`);
      return null;
    } finally {
      setUploading((n) => n - 1);
    }
  }, []);

  const addFiles = useCallback(
    async (files: FileList | File[] | null) => {
      if (!files) return;
      const items: PendingItem[] = [];
      for (const f of Array.from(files)) {
        if (f.type.startsWith("image/")) {
          if (f.size > MAX_IMAGE_BYTES) {
            alert(`${f.name || "이미지"} 은(는) 10MB 를 넘어 건너뜁니다.`);
            continue;
          }
          items.push({ kind: "image", data: await readAsDataUrl(f) });
        } else if (f.type.startsWith("video/")) {
          if (f.size > MAX_VIDEO_BYTES) {
            alert(`${f.name || "동영상"} 은(는) 100MB 를 넘어 건너뜁니다.`);
            continue;
          }
          const url = await uploadVideo(f);
          if (url) items.push({ kind: "video", url, preview: URL.createObjectURL(f) });
        }
      }
      if (items.length) {
        setPending((prev) => {
          const merged = [...prev, ...items].slice(0, MAX_IMAGES);
          // 동영상은 백엔드 상한(MAX_VIDEOS)에 맞춰 초과분 제거
          let v = 0;
          return merged.filter((p) => (p.kind !== "video" ? true : ++v <= MAX_VIDEOS));
        });
      }
    },
    [uploadVideo]
  );

  // 클립보드에서 이미지/동영상 붙여넣기 → 첨부
  const onPaste = useCallback(
    (e: React.ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.items ?? [])
        .filter(
          (it) =>
            it.kind === "file" && (it.type.startsWith("image/") || it.type.startsWith("video/"))
        )
        .map((it) => it.getAsFile())
        .filter((f): f is File => !!f);
      if (files.length) {
        e.preventDefault(); // 미디어일 때만 텍스트 입력 대신 첨부
        void addFiles(files);
      }
    },
    [addFiles]
  );

  useEffect(() => {
    // 보낸 질문을 화면 맨 위로 올린다. 회상/답변 내용이 아래에 채워져야 올릴 수 있으므로
    // (회상은 빠르게 도착) 상단에 닿을 때까지 렌더마다 시도하고, 닿으면(또는 시간 초과) 멈춘다.
    const id = pendingTopRef.current;
    const c = scrollRef.current;
    if (!id || !c) return;
    const el = c.querySelector(`[data-mid="${id}"]`) as HTMLElement | null;
    if (!el) return;
    const top = () => el.getBoundingClientRect().top - c.getBoundingClientRect().top;
    if (top() > PIN_TOP) c.scrollTop += top() - PIN_TOP; // 내용이 부족하면 자연 클램프(끝까지 못 올라감)
    if (top() <= PIN_TOP + 1 || performance.now() > pinDeadlineRef.current)
      pendingTopRef.current = null;
  }, [messages]);

  const updateAssistant = useCallback((id: string, patch: (m: Message) => Message) => {
    setMessages((prev) => prev.map((m) => (m.id === id ? patch(m) : m)));
  }, []);

  // 이전 일기 한 페이지 로드. 첫 호출은 버튼, 이후는 위로 스크롤 시 자동.
  // 서버는 최신순으로 주므로 페이지 내에서 뒤집어(과거→최신) 기존 위에 prepend.
  const loadHistory = useCallback(async () => {
    if (histLoading || !histHasMore) return;
    const first = !histLoaded;
    if (!first) {
      // 위치 보존: 현재 맨 위(가장 과거) 세션을 기준으로 잡아, prepend 후 그 세션이
      // 같은 화면 위치로 돌아오게 한다(scrollHeight 차이 방식은 브라우저 스크롤 앵커링과
      // 충돌하고 이미지 지연 로드로 어긋나므로 요소 기준으로 변경).
      const c = scrollRef.current;
      const top = history[0];
      if (c && top) {
        const el = c.querySelector<HTMLElement>(`[data-session="${top.session_id}"]`);
        if (el) {
          anchorIdRef.current = top.session_id;
          anchorTopRef.current = el.getBoundingClientRect().top - c.getBoundingClientRect().top;
        }
      }
    }
    setHistLoading(true);
    try {
      const tagQ = tagFilter ? `&tag=${encodeURIComponent(tagFilter)}` : "";
      const r = await fetch(
        `${API_BASE}/api/diary/history?limit=${HIST_PAGE}&offset=${histOffset}${tagQ}`
      );
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const items = (Array.isArray(j.items) ? j.items : []) as RecallSession[];
      if (sessionId != null) seenSessions.current.add(sessionId); // 진행 중 세션 중복 방지
      const fresh = items.filter((s) => !seenSessions.current.has(s.session_id));
      fresh.forEach((s) => seenSessions.current.add(s.session_id));
      const chrono = fresh.slice().reverse(); // 페이지 내 최신순 → 과거순(이 페이지 전체는 기존보다 과거)
      if (first) histToBottomRef.current = true;
      if (chrono.length) setHistory((prev) => [...chrono, ...prev]);
      setHistOffset((o) => o + HIST_PAGE);
      setHistHasMore(Boolean(j.has_more));
      setHistLoaded(true);
    } catch {
      setHistHasMore(false); // 실패 시 더 시도하지 않음
    } finally {
      setHistLoading(false);
    }
  }, [histLoading, histHasMore, histLoaded, histOffset, sessionId, history, tagFilter]);

  // prepend 후(그리고 새로 들어온 이미지 로드 시마다) 기준 세션을 원래 화면 위치로 복원
  const reAnchor = useCallback(() => {
    const c = scrollRef.current;
    const id = anchorIdRef.current;
    if (!c || id == null) return;
    const el = c.querySelector<HTMLElement>(`[data-session="${id}"]`);
    if (!el) return;
    const cur = el.getBoundingClientRect().top - c.getBoundingClientRect().top;
    const delta = cur - anchorTopRef.current;
    if (delta) c.scrollTop += delta;
  }, []);

  // 콘텐츠 높이가 뒤늦게 변하는 동안(이미지 로드·동영상 metadata·폰트 스왑) 잠깐
  // 위치를 계속 다시 잡는 공용 도우미 — img load 리스너만으론 동영상/폰트를 놓쳐
  // 마지막 일기가 화면 밖으로 밀리던 문제의 해법(ResizeObserver 가 전부 커버).
  const observeSettle = useCallback((c: HTMLDivElement, fn: () => void, ms = 2500) => {
    const inner = c.firstElementChild;
    if (!inner) return;
    const deadline = performance.now() + ms;
    const ro = new ResizeObserver(() => {
      if (performance.now() > deadline) {
        ro.disconnect();
        return;
      }
      fn();
    });
    ro.observe(inner);
    window.setTimeout(() => ro.disconnect(), ms + 100);
  }, []);

  // 이전 일기 prepend 후 스크롤 위치 보존 / 첫 로드 후 초기 위치 결정
  useLayoutEffect(() => {
    const c = scrollRef.current;
    if (!c) return;
    if (histToBottomRef.current) {
      histToBottomRef.current = false;
      // 직전(가장 최근) 일기 세션이 화면보다 길면 그 날짜(상단)를 맨 위에 맞추고,
      // 화면 안에 들어오면 맨 아래(최신이 컴포저 근처)에 둔다.
      const pin = () => {
        const sessions = c.querySelectorAll<HTMLElement>("[data-session]");
        const el = sessions.length ? sessions[sessions.length - 1] : null;
        if (el && el.offsetHeight > c.clientHeight) {
          c.scrollTop =
            el.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop;
        } else {
          c.scrollTop = c.scrollHeight;
        }
      };
      pin();
      initialPinRef.current = true;
      observeSettle(c, () => {
        if (initialPinRef.current) pin(); // 사용자가 위로 스크롤하면 중단(onThreadScroll)
      });
      return;
    }
    if (anchorIdRef.current != null) {
      // prepend 직후 기준 세션을 원래 위치로 복원하고, 옛 일기의 이미지·동영상이
      // 실리며 위가 늘어나는 동안에도 재복원해 현재 읽던 일기가 밀리지 않게 한다.
      reAnchor();
      observeSettle(c, reAnchor);
      window.setTimeout(() => {
        anchorIdRef.current = null; // 관찰 종료와 함께 보정도 종료
      }, 2600);
    }
  }, [history, reAnchor, observeSettle]);

  // 위로 스크롤 시 더 과거 로드(이미 한 번 불러온 뒤에만 자동)
  const onThreadScroll = useCallback(() => {
    const c = scrollRef.current;
    if (!c || !histLoaded || histLoading || !histHasMore) return;
    if (c.scrollTop < 80) {
      initialPinRef.current = false; // 사용자가 위로 스크롤하면 초기 자동 재정렬 중단
      void loadHistory();
    }
  }, [histLoaded, histLoading, histHasMore, loadHistory]);

  const resetHistory = useCallback(() => {
    setHistory([]);
    setHistOffset(0);
    setHistHasMore(true);
    setHistLoaded(false);
    seenSessions.current.clear();
  }, []);

  const newConversation = useCallback(() => {
    abortRef.current?.abort();
    setMessages([]);
    setSessionId(null);
    setTagFilter(null);
    setPending((prev) => {
      prev.forEach((p) => p.kind === "video" && URL.revokeObjectURL(p.preview));
      return [];
    });
    resetHistory();
  }, [resetHistory]);

  // 태그 필터: 이전 일기 목록을 그 태그가 붙은 일기로만 다시 불러온다(현재 쓰는 일기는 그대로).
  // loadHistory 가 tagFilter 를 읽으므로 상태 반영 뒤(다음 렌더) 자동 첫 로드.
  const applyTagFilter = useCallback(
    (tag: string | null) => {
      setTagPanel(false);
      setTagFilter(tag);
      resetHistory();
      pendingFilterLoad.current = true;
    },
    [resetHistory]
  );
  const pendingFilterLoad = useRef(false);
  useEffect(() => {
    if (!pendingFilterLoad.current || histLoaded || histLoading) return;
    pendingFilterLoad.current = false;
    void loadHistory();
  }, [tagFilter, histLoaded, histLoading, loadHistory]);

  const send = useCallback(
    async (query: string, images: string[] = [], videos: string[] = [], asEntry = false) => {
      if ((!query.trim() && images.length === 0 && videos.length === 0) || busy) return;
      const userMsg: Message = {
        id: `u-${Date.now()}`,
        role: "user",
        text: query,
        images: images.length ? images : undefined,
        videos: videos.length ? videos : undefined,
        status: "done",
      };
      pendingTopRef.current = userMsg.id; // 보낸 질문을 화면 상단으로(회상 도착까지 잠깐 재시도)
      pinDeadlineRef.current = performance.now() + 2000;
      const asstId = `a-${Date.now()}`;
      const asstMsg: Message = { id: asstId, role: "assistant", text: "", status: "streaming" };
      setMessages((prev) => [...prev, userMsg, asstMsg]);
      setBusy(true);

      const ac = new AbortController();
      abortRef.current = ac;
      try {
        const r = await fetch(`${API_BASE}/api/diary/chat`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream" },
          body: JSON.stringify({
            query,
            images: images.length ? images : undefined,
            videos: videos.length ? videos : undefined,
            as_entry: asEntry || undefined, // 회상 판정을 건너뛰고 일기로 저장
          }),
          signal: ac.signal,
        });
        if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
        const reader = r.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const parts = buf.split(/\r?\n\r?\n/);
          buf = parts.pop() ?? "";
          for (const evBlock of parts) {
            const dataLines = evBlock
              .split(/\r?\n/)
              .filter((l) => l.startsWith("data:"))
              .map((l) => l.slice(5).trimStart());
            if (dataLines.length === 0) continue;
            const payload = dataLines.join("\n").trim();
            if (!payload) continue;
            let ev: { type?: string; [k: string]: unknown };
            try {
              ev = JSON.parse(payload);
            } catch {
              continue;
            }
            switch (ev.type) {
              case "session": {
                // 세션(=일기 한 편)은 서버가 첫 작성부터 1시간 창으로 결정한다. 같은 일기를
                // 이어 쓰는 중이면 노트는 최종 하나만 남으므로(서버도 교체 저장) 이전 일반
                // 노트를 화면에서도 내린다 — 회상 카드(recall)는 조회 결과라 그대로 둔다.
                const sid = Number(ev.session_id);
                if (sid === sessionId)
                  setMessages((prev) =>
                    prev.filter(
                      (m) =>
                        m.id === asstId || m.role !== "assistant" || (m.recall?.length ?? 0) > 0
                    )
                  );
                setSessionId(sid);
                break;
              }
              case "recall":
                updateAssistant(asstId, (m) => ({
                  ...m,
                  recall: ev.sessions as RecallSession[],
                }));
                break;
              case "not_found":
                // 질문으로 판정됐지만 결과 없음 — 원문을 붙여 두고 '일기로 저장' 을 제안
                updateAssistant(asstId, (m) => ({ ...m, notFound: { query, userId: userMsg.id } }));
                break;
              case "token":
                updateAssistant(asstId, (m) => ({ ...m, text: m.text + String(ev.text ?? "") }));
                break;
              case "tags":
                // 일기 저장 후 서버가 뽑은 태그(이 일기 전체 기준) — 이어 쓴 경우 이전 글의 칩은 지우고
                // 방금 글 아래에만 보여준다(태그는 일기 한 편 단위).
                setMessages((prev) =>
                  prev.map((m) =>
                    m.role !== "user"
                      ? m
                      : m.id === userMsg.id
                        ? { ...m, messageId: Number(ev.message_id), tags: ev.tags as TagItem[] }
                        : { ...m, tags: undefined }
                  )
                );
                break;
              case "done":
                // 정리된 최종본으로 교체(스트리밍 중 섞인 노이즈를 done 에서 정정).
                // 일기 저장은 반응 없이 끝나므로(message 빈 문자열) 빈 노트 자리는 치운다.
                updateAssistant(asstId, (m) => ({
                  ...m,
                  text: String(ev.message ?? m.text),
                  status: "done",
                }));
                setMessages((prev) =>
                  prev.filter(
                    (m) => m.id !== asstId || m.text || (m.recall?.length ?? 0) > 0 || ev.message
                  )
                );
                break;
              case "error":
                updateAssistant(asstId, (m) => ({
                  ...m,
                  status: "error",
                  error: String(ev.message ?? "unknown error"),
                }));
                break;
            }
          }
        }
        updateAssistant(asstId, (m) => (m.status === "streaming" ? { ...m, status: "done" } : m));
      } catch (e) {
        const aborted = ac.signal.aborted;
        updateAssistant(asstId, (m) => ({
          ...m,
          status: aborted ? "aborted" : "error",
          error: aborted ? undefined : (e as Error).message,
        }));
      } finally {
        abortRef.current = null;
        setBusy(false);
      }
    },
    [busy, sessionId, updateAssistant]
  );

  const abort = useCallback(() => abortRef.current?.abort(), []);
  // '일기로 저장': 질문으로 오판된 글을 화면에서 걷어내고 같은 글을 일기로 다시 보낸다(as_entry)
  const saveAsEntry = useCallback(
    (msg: Message) => {
      const nf = msg.notFound;
      if (!nf) return;
      setMessages((prev) => prev.filter((m) => m.id !== msg.id && m.id !== nf.userId));
      void send(nf.query, [], [], true);
    },
    [send]
  );
  // 대화 또는 불러온 이전 일기가 있으면 스레드(스크롤) 뷰
  const showThread = messages.length > 0 || history.length > 0;

  // 화면 위로 이미지(파일) 드래그 → 첨부로 인식
  const hasFiles = (e: React.DragEvent) =>
    Array.from(e.dataTransfer?.types ?? []).includes("Files");

  // 컴포저(글 쓰는 면) — hero(빈 화면·중앙) / docked(작성 후·하단) 두 변형으로 크기만 분기.
  // 종이 면: rounded-[18px] + 상단 얇은 강조 룰 + 세리프 입력 + 강조색 포커스 링.
  const composer = (hero: boolean) => (
    <form
      className={
        hero ? "w-full max-w-[600px] mx-auto" : "shrink-0 w-full max-w-[720px] mx-auto px-4 py-3"
      }
      onSubmit={(e) => {
        e.preventDefault();
        if (uploading > 0) return; // 동영상 업로드 중엔 전송 대기
        const q = input;
        const imgs = pending.filter((p) => p.kind === "image").map((p) => p.data);
        const vids = pending.filter((p) => p.kind === "video").map((p) => p.url);
        pending.forEach((p) => p.kind === "video" && URL.revokeObjectURL(p.preview));
        setInput("");
        setPending([]);
        if (taRef.current) taRef.current.style.height = "auto";
        void send(q, imgs, vids);
      }}
    >
      <div
        className={
          "rounded-[18px] border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-[border-color,box-shadow] duration-200 focus-within:border-[var(--diary-accent)] focus-within:ring-4 focus-within:ring-[var(--diary-accent-soft)] " +
          (hero ? "px-5 pt-5 pb-3.5" : "px-[18px] pt-4 pb-3")
        }
      >
        {/* 첨부 미리보기(이미지/동영상) — 박스 안, 강조 룰 위에 배치 */}
        {(pending.length > 0 || uploading > 0) && (
          <div className="flex flex-wrap gap-2 mb-3">
            {pending.map((p, i) => (
              <div key={i} className="relative">
                {p.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={p.data}
                    alt="첨부 미리보기"
                    className="h-64 w-64 object-cover rounded-md border border-border"
                  />
                ) : (
                  <video
                    src={p.preview}
                    muted
                    playsInline
                    className="h-64 w-64 object-cover rounded-md border border-border"
                  />
                )}
                <button
                  type="button"
                  onClick={() =>
                    setPending((prev) =>
                      prev.filter((x, j) => {
                        if (j === i && x.kind === "video") URL.revokeObjectURL(x.preview);
                        return j !== i;
                      })
                    )
                  }
                  aria-label="첨부 제거"
                  className="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-black/70 text-white text-xs leading-none flex items-center justify-center hover:bg-black"
                >
                  ×
                </button>
              </div>
            ))}
            {uploading > 0 && (
              <div className="h-64 w-64 rounded-md border border-dashed border-border flex flex-col items-center justify-center gap-2 font-sans text-xs text-muted-foreground">
                <span className="h-5 w-5 rounded-full border-2 border-[var(--diary-accent)] border-t-transparent animate-spin" />
                동영상 업로드 중…
              </div>
            )}
          </div>
        )}
        {/* 상단 얇은 강조 룰 */}
        <div
          className={"h-px bg-[var(--diary-accent)] opacity-[0.28] " + (hero ? "mb-4" : "mb-3")}
        />
        <input
          ref={fileRef}
          type="file"
          accept="image/*,video/mp4,video/webm,video/quicktime"
          multiple
          className="hidden"
          onChange={(e) => {
            void addFiles(e.target.files);
            e.target.value = ""; // 같은 파일 재선택 허용
          }}
        />
        <textarea
          ref={taRef}
          rows={hero ? 3 : 2}
          className={
            "w-full bg-transparent outline-none resize-none leading-relaxed text-foreground placeholder:text-muted-foreground " +
            (hero ? "text-lg" : "text-base")
          }
          // 내용에 맞춰 화면 높이의 90% 까지 늘어난다(그 이상은 내부 스크롤)
          style={{ maxHeight: "90vh" }}
          placeholder="오늘 있었던 일, 떠오른 생각…"
          value={input}
          disabled={busy}
          autoFocus
          onPaste={onPaste}
          onChange={(e) => setInput(e.target.value)}
          onInput={(e) => {
            const ta = e.currentTarget;
            ta.style.height = "auto";
            ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.9) + "px";
          }}
          // Enter 는 줄바꿈만 한다 — 전송은 '기록' 버튼으로만(줄 바꾸다 실수로 전송되는 것 방지)
        />
        <div className="flex items-center mt-2">
          {/* 사진·동영상 첨부 */}
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={busy || pending.length >= MAX_IMAGES}
            title="사진·동영상 첨부"
            aria-label="사진·동영상 첨부"
            className="p-1 text-muted-foreground hover:text-[var(--diary-accent)] disabled:opacity-30"
          >
            <ImageIco size={19} />
          </button>
          <span className="flex-1" />
          {busy ? (
            <button
              type="button"
              onClick={abort}
              title="중단"
              aria-label="중단"
              className="p-1 text-destructive hover:opacity-80"
            >
              <svg width={18} height={18} viewBox="0 0 24 24" fill="currentColor">
                <rect x="6" y="6" width="12" height="12" rx="2" />
              </svg>
            </button>
          ) : (
            <button
              type="submit"
              title="기록"
              aria-label="기록"
              disabled={(!input.trim() && pending.length === 0) || uploading > 0}
              className="p-1 text-[var(--diary-accent)] hover:opacity-80 disabled:opacity-30"
            >
              <SendIco size={19} />
            </button>
          )}
        </div>
      </div>
    </form>
  );

  return (
    <ViewerContext.Provider value={setViewer}>
      <main
        className="relative flex-1 flex flex-col w-full min-h-0"
        onDragEnter={(e) => {
          if (view !== "diary" || !hasFiles(e)) return; // 첨부는 일기 뷰에서만
          e.preventDefault();
          dragDepth.current += 1;
          setDragOver(true);
        }}
        onDragOver={(e) => {
          if (view === "diary" && hasFiles(e)) e.preventDefault(); // drop 허용
        }}
        onDragLeave={(e) => {
          if (view !== "diary" || !hasFiles(e)) return;
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragOver(false);
        }}
        onDrop={(e) => {
          if (view !== "diary" || !hasFiles(e)) return;
          e.preventDefault();
          dragDepth.current = 0;
          setDragOver(false);
          void addFiles(e.dataTransfer.files);
        }}
      >
        {dragOver && (
          <div className="absolute inset-0 z-50 m-2 flex items-center justify-center rounded-2xl border-2 border-dashed border-[var(--diary-accent)] bg-[var(--diary-accent-soft)] backdrop-blur-[1px] pointer-events-none">
            <div className="rounded-xl bg-card px-5 py-3 text-sm font-semibold text-[var(--diary-accent)] shadow-lg">
              여기에 놓으면 사진·동영상 첨부
            </div>
          </div>
        )}
        <AppHeader
          active="diary"
          actions={
            <span className="flex items-baseline gap-3">
              {view === "diary" && tagFilter && (
                <button
                  type="button"
                  onClick={() => applyTagFilter(null)}
                  title="필터 해제"
                  className="text-xs text-[var(--diary-accent)] hover:opacity-80"
                >
                  #{tagFilter} ×
                </button>
              )}
              {view === "diary" && (
                <button
                  type="button"
                  onClick={() => setTagPanel((v) => !v)}
                  className="text-xs text-muted-foreground hover:text-foreground"
                >
                  태그
                </button>
              )}
              {view === "diary" && showThread && (
                <button
                  type="button"
                  onClick={newConversation}
                  className="text-xs text-muted-foreground hover:text-foreground"
                >
                  + 새 대화
                </button>
              )}
              {view === "diary" ? (
                <button
                  type="button"
                  onClick={() => setView("media")}
                  className="text-xs text-muted-foreground hover:text-foreground"
                >
                  미디어
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setView("diary")}
                  className="text-xs text-muted-foreground hover:text-foreground"
                >
                  ← 일기
                </button>
              )}
            </span>
          }
        />

        {tagPanel && view === "diary" && (
          <TagPanel onFilter={(t) => applyTagFilter(t)} onClose={() => setTagPanel(false)} />
        )}

        {/* 두 패널을 겹쳐 두고 visibility 로만 전환 — 숨겨진 쪽 상태·스크롤 유지 */}
        <div className="relative flex-1 min-h-0">
          <div
            className={
              "absolute inset-0 flex flex-col " +
              (view === "diary" ? "" : "invisible pointer-events-none")
            }
          >
            {!showThread ? (
              // 빈 상태 = 글쓰기 초대. 중앙에 hero 컴포저 + '이전 일기 불러오기'.
              <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-6 px-6 pb-16">
                <div className="text-center">
                  <div className="text-[32px] font-semibold text-foreground tracking-[0.01em]">
                    오늘은 어땠어?
                  </div>
                  <div className="text-base italic text-muted-foreground mt-2.5">
                    그냥 떠오르는 대로 적어. 예전 일이 궁금하면 물어봐도 돼.
                  </div>
                </div>
                {composer(true)}
                <button
                  type="button"
                  onClick={() => void loadHistory()}
                  disabled={histLoading || (histLoaded && !histHasMore)}
                  className="font-sans inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-[var(--diary-accent)] disabled:opacity-40"
                >
                  <ClockIco size={15} />
                  {histLoading
                    ? "불러오는 중…"
                    : histLoaded && !histHasMore
                      ? "이전 일기 없음"
                      : "이전 일기 불러오기"}
                </button>
              </div>
            ) : (
              <>
                <div
                  ref={scrollRef}
                  onScroll={onThreadScroll}
                  style={{ overflowAnchor: "none" }}
                  className="flex-1 min-h-0 overflow-y-auto w-full"
                >
                  <div className="max-w-[720px] mx-auto px-6 pt-6 pb-6 flex flex-col gap-[18px]">
                    {/* 위로 더 불러오기 상태 표시(맨 위) */}
                    {history.length > 0 && histLoading && (
                      <div className="font-sans text-center text-xs text-muted-foreground py-1">
                        이전 일기 불러오는 중…
                      </div>
                    )}
                    {history.length > 0 && !histHasMore && !histLoading && (
                      <div className="font-sans text-center text-xs text-muted-foreground opacity-70 py-1">
                        — 더 이전 일기가 없어요 —
                      </div>
                    )}
                    {/* 이전 일기(과거→최신) */}
                    {history.map((s) => (
                      <PastSession key={s.session_id} s={s} />
                    ))}
                    {/* 오늘(현재 대화) */}
                    {messages.length > 0 && <DateDivider label={todayLabel()} />}
                    {messages.map((m) =>
                      m.role === "user" ? (
                        // 사용자 글 = 페이지의 주인공(민무늬 — 캔버스 위 세리프 본문)
                        <article key={m.id} data-mid={m.id} className="px-0.5 pt-1 pb-2">
                          {msgTime(m.id) && (
                            <div className="font-sans flex items-center gap-2 mb-3 text-[12.5px] tracking-[0.02em] text-muted-foreground">
                              <span>{msgTime(m.id)}</span>
                            </div>
                          )}
                          {m.text && (
                            <div
                              className="whitespace-pre-wrap text-[20px] leading-[1.75] text-foreground"
                              style={{ letterSpacing: "0.005em" }}
                            >
                              {m.text}
                            </div>
                          )}
                          {m.images && m.images.length > 0 && (
                            <div className="flex flex-wrap gap-3 mt-4">
                              {m.images.map((src, i) => (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  key={i}
                                  src={src}
                                  alt="첨부 이미지"
                                  onClick={() => setViewer({ kind: "image", src })}
                                  className="w-[180px] max-h-[240px] object-cover rounded-[10px] border border-border cursor-zoom-in"
                                />
                              ))}
                            </div>
                          )}
                          {m.videos && m.videos.length > 0 && (
                            <div className="flex flex-wrap gap-3 mt-4">
                              {m.videos.map((url, i) => (
                                <video
                                  key={i}
                                  preload="metadata"
                                  muted
                                  playsInline
                                  src={`${API_BASE}${url}`}
                                  title="클릭하면 크게 재생"
                                  onClick={() =>
                                    setViewer({ kind: "video", src: `${API_BASE}${url}` })
                                  }
                                  className="w-[360px] max-w-full rounded-[10px] border border-border cursor-pointer"
                                />
                              ))}
                            </div>
                          )}
                          {m.messageId != null && m.tags && (
                            <TagChips
                              messageId={m.messageId}
                              tags={m.tags}
                              onChange={(tags) =>
                                setMessages((prev) =>
                                  prev.map((x) => (x.id === m.id ? { ...x, tags } : x))
                                )
                              }
                            />
                          )}
                        </article>
                      ) : (
                        <div key={m.id}>
                          <AssistantBlock msg={m} onSaveEntry={saveAsEntry} />
                        </div>
                      )
                    )}
                    {/* 현재 일기의 반응은 버튼으로만(자동 생성 없음) */}
                    {sessionId != null && messages.some((m) => m.role === "user") && !busy && (
                      <SessionActions
                        key={`${sessionId}-${messages.filter((m) => m.role === "user").length}`}
                        sessionId={sessionId}
                      />
                    )}
                  </div>
                </div>
                {composer(false)}
              </>
            )}
          </div>

          {/* 미디어 패널 — 첫 활성화 때 로드, 이후 상태 유지 */}
          <div
            className={
              "absolute inset-0 flex flex-col " +
              (view === "media" ? "" : "invisible pointer-events-none")
            }
          >
            <MediaPane active={view === "media"} onWrite={() => setView("diary")} />
          </div>
        </div>
      </main>
      <Lightbox viewer={viewer} onClose={() => setViewer(null)} />
    </ViewerContext.Provider>
  );
}
