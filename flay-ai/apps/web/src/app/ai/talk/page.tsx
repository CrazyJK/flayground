"use client";

import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { API_BASE, api, failure, readSse } from "../../_components/api";
import AppHeader from "../../_components/AppHeader";
import { useEventStream } from "../../_components/useEventStream";
import {
  assetSrc,
  type SessionItem,
  type TalkMessage,
  type TalkSet,
  type ViewMessage,
} from "./api";
import SettingsPanel from "./SettingsPanel";

const STORAGE_KEY = "flayai-talk-session";
// 마지막으로 고른 설정 세트 — 세트를 고르지 않고 시작한 대화(첫 말·스위치로 자동 생성)에 쓴다
const SET_STORAGE_KEY = "flayai-talk-set";
// 컨텍스트 사용량 고리의 둘레(반지름 6)
const RING_LENGTH = 2 * Math.PI * 6;
const SUB_BTN =
  "font-sans rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground active:scale-95 transition-transform";

/** 서버 SSE 프레임(JSON)의 느슨한 타입 — `type` 으로 구분한다. */
// 마지막 답 말풍선 옆에 놓는 아이콘(24x24 stroke path) — 다시 답하기 = 회전 화살표, 이어 말하기 = 말풍선 더하기
const ICON_REGENERATE = ["M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8", "M21 3v5h-5"];
const ICON_CONTINUE = [
  "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  "M12 7v6",
  "M9 10h6",
];

// 입력 상자 아이콘 — 전송 = 종이비행기, 중지 = 네모
const ICON_SEND = [
  "M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z",
  "m21.854 2.147-10.94 10.939",
];
const ICON_STOP = ["M6 6h12v12H6z"];
// '상상해서 답하기' 스위치 = 반짝임
const ICON_IMAGINE = [
  "M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z",
  "M20 3v4",
  "M22 5h-4",
  "M4 17v2",
  "M5 18H3",
];
const ICON_ATTACH = [
  "m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48",
];

// 한 메시지당 첨부 상한(백엔드 MAX_ATTACHMENTS, config.server 의 업로드 상한과 맞춘다)
const MAX_ATTACHMENTS = 8;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

/** 답을 기다리는 동안 빈 말풍선에 보이는 진행 단계 */
const PHASE_LABEL = {
  uploading: "올리는 중…",
  describing: "사진을 보는 중…",
  summarizing: "기억을 정리하는 중…",
};
type Phase = keyof typeof PHASE_LABEL | "";

/** 보내기 전 첨부 — preview 는 화면에만 쓰는 blob 주소 */
type PendingFile = { file: File; kind: "image" | "video"; preview: string };

// 말풍선 옆 시각(24시간)과 날짜 구분선 표기
const TIME_FMT = new Intl.DateTimeFormat("ko-KR", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const DATE_FMT = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "long",
  day: "numeric",
  weekday: "long",
});

type StreamEvent = {
  type?: string;
  state?: string;
  text?: string;
  message?: string | TalkMessage;
  user_message?: TalkMessage | null;
  tokens?: number;
};

/** 관리자 SSE(`/api/admin/events`) monitor 이벤트의 system 중 화면에 쓰는 GPU 지표 */
type GpuStat = {
  gpu_available?: boolean;
  gpu_percent?: number;
  vram_used_mib?: number;
  vram_total_mib?: number;
};

/** 관리자 SSE 이벤트 중 이 화면이 쓰는 부분 — monitor(1초)의 system, services(5초)의 Ollama 모델 목록 */
type AdminEvent = {
  type?: string;
  system?: GpuStat;
  ollama?: { models?: { name: string; loaded: boolean }[] };
};

/**
 * GPU 사용률(위)·VRAM 사용량(아래) 막대 표시 — 답을 만드는 동안 사용률이 오르는 것을 보여 준다.
 * 대화 모델이 로드돼 있으면 막대에 색을 입히고, 내려가 있으면 무채색으로 그린다. 수치는 툴팁으로 보여 준다.
 * 자주 바뀌는 상태를 대화창 전체가 아니라 이 컴포넌트 안에만 둔다. GPU 정보가 없으면 아무것도 그리지 않는다.
 */
function GpuBadge() {
  const [sys, setSys] = useState<GpuStat | null>(null);
  const [model, setModel] = useState("");
  const [loadedNames, setLoadedNames] = useState<string[]>([]);

  // 대화 모델 이름은 한 번만 읽는다
  useEffect(() => {
    api<{ model?: string }>("/api/talk/profile")
      .then((p) => setModel(p.model ?? ""))
      .catch(() => {});
  }, []);

  useEventStream<AdminEvent>(`${API_BASE}/api/admin/events`, (ev) => {
    if (ev.type === "monitor" && ev.system) setSys(ev.system);
    else if (ev.type === "services" && ev.ollama) {
      setLoadedNames((ev.ollama.models ?? []).filter((m) => m.loaded).map((m) => m.name));
    }
  });
  if (!sys?.gpu_available) return null;
  const loaded = model !== "" && loadedNames.includes(model);
  const gpuPct = Math.round(sys.gpu_percent ?? 0);
  const usedGb = (sys.vram_used_mib ?? 0) / 1024;
  const totalGb = (sys.vram_total_mib ?? 0) / 1024;
  const bars = [
    { pct: gpuPct, color: loaded ? "bg-success" : "bg-muted-foreground" },
    {
      pct: totalGb > 0 ? Math.round((usedGb / totalGb) * 100) : 0,
      color: loaded ? "bg-success/60" : "bg-muted-foreground/60",
    },
  ];
  return (
    <div
      className="flex flex-col gap-[3px]"
      title={`${model} ${loaded ? "로드됨" : "로드 안 됨"}
GPU ${gpuPct}%
VRAM ${usedGb.toFixed(1)}/${totalGb.toFixed(0)}GB`}
    >
      {bars.map((b, i) => (
        <span key={i} className="h-1 w-14 overflow-hidden rounded-full bg-border">
          <span
            className={`block h-full rounded-full transition-[width] duration-500 ${b.color}`}
            style={{ width: `${b.pct}%` }}
          />
        </span>
      ))}
    </div>
  );
}

/**
 * 본문에서 강조 단어와 `**단어**` 표시를 굵은 강조색 글자로 바꿔 그린다. 짝이 맞지 않는 `**` 는 글자 그대로 둔다.
 * @param text 메시지 본문
 * @param words 강조 단어 목록(긴 단어가 앞) — 본문에 그대로 나온 자리를 칠한다
 * @returns 일반 글자와 강조 요소가 섞인 목록
 */
function renderEmphasis(text: string, words: string[]): ReactNode[] {
  // 1번 그룹은 ** 사이의 글자, 2번 그룹은 강조 단어
  const alt = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const re = new RegExp("\\*\\*([^*\\n]+)\\*\\*" + (alt ? `|(${alt})` : ""), "g");
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    out.push(text.slice(last, m.index));
    out.push(
      <strong key={m.index} className="font-bold text-[var(--diary-emphasis)]">
        {m[1] ?? m[2]}
      </strong>
    );
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

/**
 * 글자 없는 아이콘 버튼 — 이름은 툴팁과 aria-label 로 알린다.
 * @param label 버튼 이름
 * @param paths 24x24 stroke 아이콘의 path 목록
 * @param onClick 클릭 콜백
 * @param size 아이콘 한 변(px, 기본 16)
 * @param disabled 비활성 여부
 * @param accent true 면 일기 강조색으로 그린다(기본은 흐린 글자색)
 * @param lit true 면 켜진 스위치로 그린다(노란 계열 글자 + 옅은 노란 바탕)
 */
function IconButton({
  label,
  paths,
  onClick,
  size = 16,
  disabled = false,
  accent = false,
  lit = false,
}: {
  label: string;
  paths: string[];
  onClick: () => void;
  size?: number;
  disabled?: boolean;
  accent?: boolean;
  lit?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-full p-1.5 transition-transform active:scale-95 disabled:opacity-30 ${
        lit
          ? "bg-[var(--diary-lit)]/15 text-[var(--diary-lit)] hover:opacity-80"
          : accent
            ? "text-[var(--diary-accent)] hover:opacity-80"
            : "text-muted-foreground hover:text-foreground"
      }`}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        {paths.map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    </button>
  );
}

/**
 * 말풍선 하나 — 날짜 구분선, 첨부, 본문(강조 처리), 옆의 시각·동작 아이콘.
 * props 가 그대로면 다시 그리지 않아, 입력·스트리밍 중에 지난 말풍선의 강조 처리를 반복하지 않는다.
 * @param message 메시지
 * @param prevCreatedAt 바로 앞 메시지의 시각(없으면 첫 메시지) — 날짜 구분선 판정용
 * @param emphasisWords 강조 단어 목록
 * @param phase 빈 챗봇 말풍선에 보일 진행 단계(그 밖의 말풍선은 "")
 * @param showActions 마지막 답이라 다시 답하기·이어 말하기를 보일지
 * @param onRegenerate 다시 답하기 콜백
 * @param onContinue 이어 말하기 콜백
 * @param onView 사진 크게 보기 콜백
 * @param onMediaLoad 첨부가 로드돼 높이가 바뀐 뒤의 콜백
 */
const TalkBubble = memo(function TalkBubble({
  message: m,
  prevCreatedAt,
  emphasisWords,
  phase,
  showActions,
  onRegenerate,
  onContinue,
  onView,
  onMediaLoad,
}: {
  message: ViewMessage;
  prevCreatedAt?: string;
  emphasisWords: string[];
  phase: Phase;
  showActions: boolean;
  onRegenerate: () => void;
  onContinue: () => void;
  onView: (url: string) => void;
  onMediaLoad: () => void;
}) {
  const user = m.role === "user";
  const waiting = !user && m.content === "";
  // 날짜가 바뀌는 첫 메시지 위에 날짜 구분선을 넣는다
  const at = new Date(m.created_at);
  const day = DATE_FMT.format(at);
  const newDay = prevCreatedAt === undefined || day !== DATE_FMT.format(new Date(prevCreatedAt));
  return (
    <Fragment>
      {newDay && (
        <div className="font-sans my-2 self-center rounded-full bg-card px-3 py-1 text-xs text-muted-foreground">
          {day}
        </div>
      )}
      {/* 말풍선 바깥쪽 아래에 시각 — 내 말은 왼쪽, 챗봇 말은 오른쪽 */}
      <div className={`flex items-end gap-1.5 ${user ? "flex-row-reverse" : ""}`}>
        <div
          className={`max-w-[60%] whitespace-pre-wrap break-keep [overflow-wrap:break-word] rounded-[18px] px-4 py-2.5 text-[20px] leading-[1.75] text-foreground ${
            user ? "bg-[var(--diary-accent-soft)] text-right" : "bg-card"
          }`}
        >
          {/* 첨부 사진·동영상 — 묘사는 툴팁으로, 사진은 누르면 크게 본다. 내 말풍선에서는 오른쪽에 붙인다 */}
          {m.attachments.length > 0 && (
            <div className={`my-1 flex flex-wrap gap-2 ${user ? "justify-end" : ""}`}>
              {m.attachments.map((a, j) =>
                a.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    key={j}
                    src={assetSrc(a.url)}
                    alt=""
                    title={a.caption || undefined}
                    onLoad={onMediaLoad}
                    onClick={() => onView(assetSrc(a.url))}
                    className="max-h-60 max-w-full cursor-zoom-in rounded-[10px]"
                  />
                ) : (
                  <video
                    key={j}
                    src={assetSrc(a.url)}
                    controls
                    playsInline
                    title={a.caption || undefined}
                    onLoadedMetadata={onMediaLoad}
                    className="max-h-60 max-w-full rounded-[10px]"
                  />
                )
              )}
            </div>
          )}
          {waiting ? (
            <span className="text-muted-foreground">{phase ? PHASE_LABEL[phase] : "…"}</span>
          ) : (
            renderEmphasis(m.content, emphasisWords)
          )}
        </div>
        {/* 말풍선 옆 세로 단 — 마지막 답이면 다시 답하기·이어 말하기 아이콘, 그 아래 시각 */}
        {!waiting && (
          <div className="font-sans flex shrink-0 flex-col items-center pb-0.5">
            {showActions && (
              <>
                <IconButton label="다시 답하기" paths={ICON_REGENERATE} onClick={onRegenerate} />
                <IconButton label="이어 말하기" paths={ICON_CONTINUE} onClick={onContinue} />
              </>
            )}
            <span className="text-[11px] text-muted-foreground">{TIME_FMT.format(at)}</span>
          </div>
        )}
      </div>
    </Fragment>
  );
});

/**
 * 대화 화면 — 대화 목록, 대화창(스트리밍 응답), 설정 모달. 대화창은 폭 900px 로 화면 가운데에 둔다.
 * 가로 화면은 대화 목록을 왼쪽 끝에 세워 두고, 세로 화면은 목록을 접어 대화창 머리줄의 버튼으로 펼친다.
 */
export default function TalkPage() {
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ViewMessage[]>([]);
  const [summary, setSummary] = useState("");
  const [showSummary, setShowSummary] = useState(false);
  const [summarizing, setSummarizing] = useState(false); // 수동 요약이 도는 중인지(busy 와 함께 켠다)
  const [tokens, setTokens] = useState(0); // 직전 턴의 입력+출력 토큰 수(다음 자동 요약까지의 사용량)
  const [imagine, setImagine] = useState(false); // 이 대화의 '상상해서 답하기' 스위치
  const [sets, setSets] = useState<TalkSet[]>([]); // 설정 세트 목록
  const [activeSetId, setActiveSetId] = useState<number | null>(null); // 열린 대화에 적용된 설정 세트
  const [pickingSet, setPickingSet] = useState(false); // 새 대화의 설정 세트를 고르는 중인지
  const [tokenLimit, setTokenLimit] = useState(0); // 자동 요약이 도는 기준(talk.summarize_at_tokens)
  const [showSettings, setShowSettings] = useState(false);
  const [showList, setShowList] = useState(false); // 세로 화면에서 대화 목록을 펼쳤는지
  const [editing, setEditing] = useState<{ id: number; title: string } | null>(null); // 목록에서 제목을 고치는 중인 대화
  const [deletingId, setDeletingId] = useState<number | null>(null); // 목록에서 삭제 확인을 받는 중인 대화
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>("");
  const [pending, setPending] = useState<PendingFile[]>([]);
  const [viewer, setViewer] = useState<string | null>(null); // 크게 보는 사진 주소
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [placeholder, setPlaceholder] = useState("");
  const [emphasisWords, setEmphasisWords] = useState<string[]>([]); // 대화에서 강조색으로 칠할 단어(긴 단어가 앞)

  // 설정 세트 목록 — 설정 창을 닫을 때마다 다시 읽는다(세트 추가·이름 변경·삭제 반영)
  useEffect(() => {
    if (showSettings) return;
    api<{ sets: TalkSet[] }>("/api/talk/sets")
      .then((r) => {
        setSets(r.sets);
        // 지운 세트를 쓰던 대화는 서버가 남은 첫 세트로 옮긴다 — 화면도 맞춘다
        setActiveSetId((cur) =>
          cur !== null && !r.sets.some((s) => s.id === cur) ? (r.sets[0]?.id ?? null) : cur
        );
      })
      .catch(() => {});
  }, [showSettings]);

  // 입력창 안내 문구(talk_prompts.yaml 의 input_placeholder)·자동 요약 기준·강조 단어는 서버가 준다.
  // 강조 단어는 열린 대화의 설정 세트 것이고, 설정 창을 닫거나 대화를 바꿀 때마다 다시 읽는다
  useEffect(() => {
    if (showSettings) return;
    api<{ input_placeholder?: string; summarize_at_tokens?: number; emphasis?: string }>(
      `/api/talk/profile${activeSetId === null ? "" : `?set_id=${activeSetId}`}`
    )
      .then((p) => {
        setPlaceholder(p.input_placeholder ?? "");
        setTokenLimit(p.summarize_at_tokens ?? 0);
        setEmphasisWords(
          (p.emphasis ?? "")
            .split(/[,\n]/)
            .map((w) => w.trim())
            .filter(Boolean)
            .sort((a, b) => b.length - a.length)
        );
      })
      .catch(() => {});
  }, [showSettings, activeSetId]);
  const [dragging, setDragging] = useState(false); // 파일을 화면 위로 끌고 있는 중인지
  const dragDepth = useRef(0); // 자식 요소를 드나들 때마다 오는 dragenter/leave 를 세어 깜빡임을 막는다

  // 첨부 미리보기 주소는 보낼 목록·말풍선·크게 보기 어디에도 쓰이지 않게 되면(빼기, 서버 주소로 바뀜, 다른 대화 열기)
  // 놓아 주고, 화면을 떠날 때 남은 것도 놓는다
  const heldPreviews = useRef<string[]>([]);
  useEffect(() => {
    const used = [
      ...pending.map((p) => p.preview),
      ...messages.flatMap((m) => m.attachments.map((a) => a.url)),
      viewer ?? "",
    ].filter((url) => url.startsWith("blob:"));
    for (const url of heldPreviews.current) if (!used.includes(url)) URL.revokeObjectURL(url);
    heldPreviews.current = used;
  }, [pending, messages, viewer]);
  useEffect(() => () => heldPreviews.current.forEach((url) => URL.revokeObjectURL(url)), []);

  /** 대화창을 맨 아래로 내린다. */
  const toBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  // 새 메시지·토큰이 올 때마다 맨 아래로
  useEffect(toBottom, [messages, phase, toBottom]);

  /** 대화 하나를 열어 메시지·요약을 불러오고 마지막으로 연 대화로 기억한다. */
  async function openSession(id: number) {
    setError("");
    setShowSummary(false);
    setShowList(false);
    setPickingSet(false);
    try {
      const d = await api<{
        summary: string | null;
        last_prompt_tokens: number;
        imagine: boolean;
        set_id: number;
        messages: TalkMessage[];
      }>(`/api/talk/sessions/${id}`);
      setActiveId(id);
      setActiveSetId(d.set_id);
      setSummary(d.summary ?? "");
      setTokens(d.last_prompt_tokens);
      setImagine(d.imagine);
      setMessages(d.messages);
      window.localStorage.setItem(STORAGE_KEY, String(id));
    } catch (e) {
      setError(`대화를 열지 못했습니다: ${(e as Error).message}`);
    }
  }

  /** 대화 목록을 다시 불러온다(제목·정렬 갱신용). */
  async function refreshSessions(): Promise<SessionItem[]> {
    const r = await api<{ sessions: SessionItem[] }>("/api/talk/sessions");
    setSessions(r.sessions);
    return r.sessions;
  }

  // 첫 진입: 목록 로드 후 마지막으로 연 대화를 복원
  useEffect(() => {
    (async () => {
      try {
        const list = await refreshSessions();
        const saved = Number(window.localStorage.getItem(STORAGE_KEY));
        if (saved && list.some((s) => s.id === saved)) await openSession(saved);
      } catch (e) {
        setError(`대화 목록을 불러오지 못했습니다: ${(e as Error).message}`);
      } finally {
        setReady(true);
      }
    })();
  }, []);

  /**
   * 새 대화를 만들어 목록 맨 위에 추가하고 연다.
   * @param setId 적용할 설정 세트. 빼면 마지막으로 고른 세트(없거나 지워졌으면 서버의 첫 세트)
   * @returns 새 대화 id
   */
  async function createSession(setId?: number): Promise<number> {
    const remembered = Number(window.localStorage.getItem(SET_STORAGE_KEY));
    const chosen = setId ?? (sets.some((x) => x.id === remembered) ? remembered : undefined);
    const s = await api<SessionItem>("/api/talk/sessions", "POST", { set_id: chosen });
    setSessions((prev) => [s, ...prev]);
    setActiveId(s.id);
    setActiveSetId(s.set_id);
    setMessages([]);
    setSummary("");
    setTokens(0);
    setImagine(false);
    setShowSummary(false);
    setShowList(false);
    window.localStorage.setItem(STORAGE_KEY, String(s.id));
    return s.id;
  }

  /**
   * 새 대화 버튼 — 설정 세트가 여럿이면 먼저 세트 목록을 펼쳐 고르게 하고, 하나뿐이면 바로 만든다.
   * @param setId 목록에서 고른 세트(고른 세트는 다음 자동 생성 대화의 기본값으로 기억한다)
   */
  async function newSession(setId?: number) {
    if (busy) return;
    if (setId === undefined && sets.length > 1) {
      setPickingSet((v) => !v);
      return;
    }
    setPickingSet(false);
    setError("");
    if (setId !== undefined) window.localStorage.setItem(SET_STORAGE_KEY, String(setId));
    try {
      await createSession(setId);
    } catch (e) {
      setError(`새 대화를 만들지 못했습니다: ${(e as Error).message}`);
    }
  }

  /** 목록에서 고친 제목을 저장하고 편집을 끝낸다(바뀐 게 없으면 서버를 부르지 않는다). */
  async function renameSession(s: SessionItem, title: string) {
    setEditing(null);
    if (title === s.title) return;
    try {
      await api(`/api/talk/sessions/${s.id}`, "PUT", { title });
      setSessions((prev) => prev.map((x) => (x.id === s.id ? { ...x, title } : x)));
    } catch (e) {
      setError(`제목을 바꾸지 못했습니다: ${(e as Error).message}`);
    }
  }

  /** 대화를 삭제한다(확인은 목록의 그 줄에서 받는다). 열려 있던 대화면 대화창을 비운다. */
  async function deleteSession(s: SessionItem) {
    setDeletingId(null);
    try {
      await api(`/api/talk/sessions/${s.id}`, "DELETE");
      setSessions((prev) => prev.filter((x) => x.id !== s.id));
      if (s.id === activeId) {
        abortRef.current?.abort();
        setActiveId(null);
        setMessages([]);
        setSummary("");
        setTokens(0);
        setImagine(false);
        setActiveSetId(null);
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch (e) {
      setError(`삭제하지 못했습니다: ${(e as Error).message}`);
    }
  }

  /**
   * 이 대화의 '상상해서 답하기' 스위치를 뒤집어 서버에 저장한다(열린 대화가 없으면 새로 만든다).
   * 켜면 모델이 말하지 않은 장면을 지어내며 다음 상황을 더 길게 끌고 간다.
   */
  async function toggleImagine() {
    if (busy) return;
    const next = !imagine;
    setError("");
    try {
      const sid = activeId ?? (await createSession());
      await api(`/api/talk/sessions/${sid}`, "PUT", { imagine: next });
      setImagine(next);
    } catch (e) {
      setError(`설정을 바꾸지 못했습니다: ${(e as Error).message}`);
    }
  }

  /**
   * 지금까지 대화를 요약으로 정리한다(서버가 마지막 한 쌍만 원문으로 남긴다).
   * 예전 답의 원문이 모델 입력에서 빠지므로, 고친 성격·말투를 진행 중인 대화에 바로 적용할 때 쓴다.
   */
  async function summarizeNow() {
    if (activeId === null || busy) return;
    setBusy(true);
    setSummarizing(true);
    setError("");
    try {
      const r = await api<{ updated: boolean; summary: string }>(
        `/api/talk/sessions/${activeId}/summarize`,
        "POST"
      );
      setSummary(r.summary);
      if (r.updated) setTokens(0);
      else setError("요약할 대화가 아직 없습니다.");
    } catch (e) {
      setError(`요약하지 못했습니다: ${(e as Error).message}`);
    } finally {
      setSummarizing(false);
      setBusy(false);
    }
  }

  /**
   * SSE 스트림을 읽어 챗봇 말풍선(asstId)에 토큰을 이어 붙인다.
   * @param path 대상 엔드포인트(`/api/talk/sessions/{id}/messages|regenerate`)
   * @param body POST 본문(없으면 빈 객체)
   * @param asstId 갱신할 챗봇 말풍선의 임시 id
   * @param userTmpId 완료 시 서버 user_message 로 교체할 사용자 말풍선 임시 id(없으면 null)
   */
  async function runStream(
    path: string,
    body: unknown,
    asstId: ViewMessage["id"],
    userTmpId: ViewMessage["id"] | null
  ) {
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true);
    setError("");
    const patch = (id: ViewMessage["id"], fn: (m: ViewMessage) => ViewMessage) =>
      setMessages((prev) => prev.map((m) => (m.id === id ? fn(m) : m)));
    const handle = (ev: StreamEvent) => {
      if (ev.type === "status" && (ev.state === "describing" || ev.state === "summarizing")) {
        setPhase(ev.state);
      } else if (ev.type === "token") {
        setPhase("");
        patch(asstId, (m) => ({ ...m, content: m.content + (ev.text ?? "") }));
      } else if (ev.type === "done" && typeof ev.message === "object") {
        const done = ev.message;
        patch(asstId, () => done);
        if (typeof ev.tokens === "number") setTokens(ev.tokens);
        const um = ev.user_message;
        if (um && userTmpId !== null) {
          patch(userTmpId, () => um);
        }
      } else if (ev.type === "error") {
        setError(typeof ev.message === "string" ? ev.message : "오류가 발생했습니다.");
      }
    };
    try {
      const r = await fetch(`${API_BASE}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify(body ?? {}),
        signal: ac.signal,
      });
      if (!r.ok) throw await failure(r);
      await readSse(r, handle);
    } catch (e) {
      if (!ac.signal.aborted) setError(`응답을 받지 못했습니다: ${(e as Error).message}`);
    } finally {
      abortRef.current = null;
      setPhase("");
      // 내용이 비어 남은 챗봇 말풍선은 제거(오류·중지 시)
      setMessages((prev) => prev.filter((m) => !(m.id === asstId && m.content === "")));
      setBusy(false);
      refreshSessions().catch(() => {});
    }
  }

  /**
   * 고른 파일 중 사진·동영상만 보낼 목록에 넣는다(크기·개수 상한 적용).
   * @param files 파일 선택·붙여넣기·끌어다 놓기로 받은 파일들
   */
  function addFiles(files: File[]) {
    const items: PendingFile[] = [];
    for (const f of files) {
      const kind = f.type.startsWith("image/")
        ? "image"
        : f.type.startsWith("video/")
          ? "video"
          : null;
      if (!kind) continue;
      const max = kind === "image" ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
      if (f.size > max) {
        setError(`${f.name} 은(는) ${max / 1024 / 1024}MB 를 넘어 건너뜁니다.`);
        continue;
      }
      if (pending.length + items.length >= MAX_ATTACHMENTS) continue; // 상한을 넘은 것은 미리보기도 만들지 않는다
      items.push({ file: f, kind, preview: URL.createObjectURL(f) });
    }
    if (items.length) setPending((prev) => [...prev, ...items].slice(0, MAX_ATTACHMENTS));
  }

  async function send() {
    const content = input.trim();
    const files = pending;
    if ((!content && files.length === 0) || busy) return;
    setError("");
    let sid = activeId;
    if (sid === null) {
      try {
        sid = await createSession();
      } catch (e) {
        setError(`새 대화를 만들지 못했습니다: ${(e as Error).message}`);
        return;
      }
    }
    setInput("");
    setPending([]);
    const stamp = Date.now();
    const userId = `u-${stamp}`;
    const asstId = `a-${stamp}`;
    const created_at = new Date(stamp).toISOString();
    const previews = files.map((p) => ({ kind: p.kind, url: p.preview, caption: "" }));
    setMessages((prev) => [
      ...prev,
      { id: userId, role: "user", content, created_at, attachments: previews },
      { id: asstId, role: "assistant", content: "", created_at, attachments: [] },
    ]);
    // 첨부는 먼저 하나씩 올려 서버 주소를 받는다
    const attachments: string[] = [];
    if (files.length) {
      setBusy(true);
      setPhase("uploading");
      try {
        for (const p of files) {
          const fd = new FormData();
          fd.append("file", p.file);
          const r = await fetch(`${API_BASE}/api/talk/upload`, { method: "POST", body: fd });
          if (!r.ok) throw await failure(r);
          attachments.push(((await r.json()) as { url: string }).url);
        }
      } catch (e) {
        // 올리지 못하면 말풍선을 걷고 입력을 되돌린다
        setMessages((prev) => prev.filter((m) => m.id !== userId && m.id !== asstId));
        setInput(content);
        setPending(files);
        setPhase("");
        setBusy(false);
        setError(`첨부를 올리지 못했습니다: ${(e as Error).message}`);
        return;
      }
    }
    await runStream(
      `/api/talk/sessions/${sid}/messages`,
      { content, attachments },
      asstId,
      userId
    );
  }

  async function regenerate() {
    if (busy || activeId === null) return;
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant") return;
    const prevContent = last.content;
    const count = messages.length;
    setMessages((prev) => prev.map((m) => (m.id === last.id ? { ...m, content: "" } : m)));
    await runStream(`/api/talk/sessions/${activeId}/regenerate`, {}, last.id, null);
    // 실패·중지로 비어 제거됐다면 원래 답을 되돌린다(성공하면 말풍선 id 가 서버 id 로 바뀌므로 개수로 판단)
    setMessages((prev) =>
      prev.length >= count ? prev : [...prev, { ...last, content: prevContent }]
    );
  }

  /** 이어 말하기 — 내 말 없이 챗봇이 마지막 답에 이어 답을 하나 더 한다(새 말풍선). */
  async function continueTalk() {
    if (busy || activeId === null) return;
    if (messages[messages.length - 1]?.role !== "assistant") return;
    const stamp = Date.now();
    const asstId = `a-${stamp}`;
    setMessages((prev) => [
      ...prev,
      {
        id: asstId,
        role: "assistant",
        content: "",
        created_at: new Date(stamp).toISOString(),
        attachments: [],
      },
    ]);
    await runStream(`/api/talk/sessions/${activeId}/continue`, {}, asstId, null);
  }

  // 말풍선(memo)에 넘기는 콜백은 고정하고, 누를 때 가장 최근의 함수를 부른다
  const replyActions = useRef({ regenerate, continueTalk });
  useEffect(() => {
    replyActions.current = { regenerate, continueTalk };
  });
  const onRegenerate = useCallback(() => void replyActions.current.regenerate(), []);
  const onContinue = useCallback(() => void replyActions.current.continueTalk(), []);

  const lastMsg = messages[messages.length - 1];
  const activeSession = sessions.find((s) => s.id === activeId);
  const activeSet = sets.find((s) => s.id === activeSetId);

  /** 새 대화의 설정 세트 고르기 목록(새 대화 버튼 아래에 펼친다). */
  const setPicker = pickingSet && (
    <div className="flex flex-col gap-1 rounded-[18px] border border-border bg-card p-2 text-sm">
      <p className="px-2 py-1 text-xs text-muted-foreground">어떤 설정으로 시작할까요?</p>
      {sets.map((s) => (
        <button
          key={s.id}
          type="button"
          onClick={() => newSession(s.id)}
          className="truncate rounded-lg px-2 py-1.5 text-left hover:bg-background hover:text-[var(--diary-accent)]"
        >
          {s.name}
        </button>
      ))}
    </div>
  );

  return (
    <main
      className="flex-1 flex flex-col w-full min-h-0"
      // 화면 어디에 놓아도 첨부된다. 파일을 끄는 동안에는 화면을 흐리게 덮어 알린다
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault(); // 파일 놓기 허용
      }}
      onDragLeave={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 bg-black/40 backdrop-blur-[3px]" />
      )}
      <AppHeader active="talk" />
      {/* 가로 화면은 3단 그리드(목록 | 대화창 900px | 빈 단) — 양쪽 단이 같은 폭이라 대화창이 화면 가운데에 온다 */}
      <div className="relative w-full flex-1 min-h-0 gap-4 px-4 py-4 portrait:flex portrait:justify-center landscape:grid landscape:grid-cols-[minmax(220px,1fr)_minmax(0,900px)_1fr] landscape:grid-rows-[minmax(0,1fr)]">
        {/* 세로 화면에서 목록을 펼쳤을 때만 깔리는 투명 막 — 목록 밖을 누르면 닫는다 */}
        {showList && (
          <div
            className="fixed inset-0 z-10 landscape:hidden"
            onClick={() => setShowList(false)}
          />
        )}
        {/* 대화 목록 — 가로 화면: 왼쪽 끝 세로 단. 세로 화면: 접혀 있다가 머리줄 버튼으로 대화창 위에 펼친다 */}
        <aside
          className={`font-sans w-[220px] shrink-0 flex-col gap-2 min-h-0 landscape:flex ${
            showList
              ? "portrait:absolute portrait:left-[max(2rem,calc(50%-434px))] portrait:top-[68px] portrait:z-20 portrait:flex portrait:max-h-[70%] portrait:w-[280px] portrait:rounded-[18px] portrait:border portrait:border-border portrait:bg-background portrait:p-3"
              : "portrait:hidden"
          }`}
        >
          <button
            type="button"
            onClick={() => newSession()}
            disabled={busy}
            aria-expanded={sets.length > 1 ? pickingSet : undefined}
            className="font-sans rounded-full bg-[var(--diary-accent)] px-[22px] py-[11px] text-sm text-background transition-transform active:scale-95 disabled:opacity-50"
          >
            새 대화
          </button>
          {!(ready && activeId === null && messages.length === 0) && setPicker}
          <ul className="flex flex-1 min-h-0 flex-col gap-1 overflow-y-auto">
            {sessions.map((s) => (
              <li
                key={s.id}
                className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm ${
                  s.id === activeId
                    ? "bg-card text-[var(--diary-accent)] font-semibold"
                    : "hover:bg-card"
                }`}
              >
                {editing?.id === s.id ? (
                  // 제목 고치기 — Enter·바깥 클릭으로 저장, Esc 로 취소
                  <input
                    autoFocus
                    aria-label="대화 제목"
                    value={editing.title}
                    onChange={(e) => setEditing({ id: s.id, title: e.target.value })}
                    onFocus={(e) => e.target.select()}
                    onBlur={() => renameSession(s, editing.title.trim())}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Enter") e.currentTarget.blur();
                      else if (e.key === "Escape") setEditing(null);
                    }}
                    className="min-w-0 flex-1 rounded-md border border-[var(--diary-accent)] bg-background px-1.5 py-0.5 font-normal text-foreground outline-none"
                  />
                ) : deletingId === s.id ? (
                  // 삭제 확인 — 팝업 없이 이 줄에서 묻는다
                  <>
                    <span
                      className="min-w-0 flex-1 truncate font-normal text-muted-foreground"
                      title={s.title || "새 대화"}
                    >
                      {s.title || "새 대화"}
                    </span>
                    <button
                      type="button"
                      onClick={() => deleteSession(s)}
                      className="shrink-0 text-xs font-semibold text-destructive"
                    >
                      정말 삭제
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeletingId(null)}
                      className="shrink-0 text-xs font-normal text-muted-foreground hover:text-foreground"
                    >
                      취소
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => openSession(s.id)}
                      className="min-w-0 flex-1 truncate text-left"
                      title={s.title || "새 대화"}
                    >
                      {s.title || "새 대화"}
                    </button>
                    <button
                      type="button"
                      aria-label="제목 수정"
                      onClick={() => setEditing({ id: s.id, title: s.title })}
                      className="hidden text-xs text-muted-foreground hover:text-foreground group-hover:block"
                    >
                      수정
                    </button>
                    <button
                      type="button"
                      aria-label="삭제"
                      onClick={() => setDeletingId(s.id)}
                      className="hidden text-xs text-muted-foreground hover:text-red-500 group-hover:block"
                    >
                      삭제
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </aside>

        {/* 대화창 */}
        <section className="flex w-full max-w-[900px] min-w-0 min-h-0 flex-col rounded-[18px] border border-border">
          <div className="font-sans flex items-center gap-2 border-b border-border px-4 py-2">
            {/* 세로 화면 전용: 접힌 대화 목록(현재 대화 제목 표시) — 새 대화는 펼친 목록 안에 있다 */}
            <button
              type="button"
              aria-expanded={showList}
              onClick={() => setShowList((v) => !v)}
              className={`max-w-[240px] truncate landscape:hidden ${SUB_BTN}`}
            >
              ☰ {activeSession ? activeSession.title || "새 대화" : "대화 목록"}
            </button>
            <button
              type="button"
              disabled={activeId === null}
              onClick={() => setShowSummary((v) => !v)}
              title={
                tokenLimit > 0
                  ? `컨텍스트 ${tokens.toLocaleString()} / ${tokenLimit.toLocaleString()} 토큰 — 다 차면 다음 말을 보낼 때 오래된 대화를 자동으로 요약합니다`
                  : undefined
              }
              className={`flex items-center gap-1.5 ${SUB_BTN}`}
            >
              요약 보기
              {/* 컨텍스트 사용량 고리 — 직전 턴 토큰 수 / 자동 요약 기준. 다 차면 강조색 */}
              {tokenLimit > 0 && (
                <svg width="14" height="14" viewBox="0 0 16 16" className="-rotate-90" aria-hidden="true">
                  <circle
                    cx="8"
                    cy="8"
                    r="6"
                    fill="none"
                    stroke="currentColor"
                    strokeOpacity="0.25"
                    strokeWidth="2.5"
                  />
                  <circle
                    cx="8"
                    cy="8"
                    r="6"
                    fill="none"
                    stroke={tokens >= tokenLimit ? "var(--diary-emphasis)" : "var(--diary-accent)"}
                    strokeWidth="2.5"
                    strokeDasharray={`${Math.min(1, tokens / tokenLimit) * RING_LENGTH} ${RING_LENGTH}`}
                  />
                </svg>
              )}
            </button>
            <div className="ml-auto flex items-center gap-3">
              {/* 설정 세트가 여럿일 때만 이 대화에 적용된 세트 이름을 보여 준다 */}
              {sets.length > 1 && activeSet && (
                <span
                  className="max-w-[160px] truncate text-xs text-muted-foreground"
                  title="이 대화에 적용된 설정 세트"
                >
                  {activeSet.name}
                </span>
              )}
              <GpuBadge />
              <button type="button" onClick={() => setShowSettings(true)} className={SUB_BTN}>
                설정
              </button>
            </div>
          </div>
          {/* 요약 패널 — 요약 내용과, 지금까지 대화를 요약으로 정리하는 버튼 */}
          {showSummary && (
            <div className="flex items-start gap-3 border-b border-border bg-card px-4 py-3">
              <div className="min-w-0 flex-1 text-[17px] leading-[1.7] whitespace-pre-wrap text-muted-foreground">
                {summary || "아직 요약된 내용이 없습니다"}
              </div>
              <button
                type="button"
                disabled={activeId === null || busy}
                onClick={summarizeNow}
                title="지금까지 대화를 요약으로 정리 — 고친 성격·말투가 이 대화에 바로 적용됩니다"
                className={`shrink-0 disabled:opacity-50 ${SUB_BTN}`}
              >
                {summarizing ? "요약 중…" : "지금 요약"}
              </button>
            </div>
          )}

          <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
            {ready && activeId === null && messages.length === 0 && (
              <div className="font-sans flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
                <p>
                  {sessions.length === 0
                    ? "아직 대화가 없습니다."
                    : "대화를 선택하거나 새로 시작하세요."}
                </p>
                <button
                  type="button"
                  onClick={() => newSession()}
                  aria-expanded={sets.length > 1 ? pickingSet : undefined}
                  className="rounded-full bg-[var(--diary-accent)] px-[22px] py-[11px] text-background transition-transform active:scale-95"
                >
                  새 대화
                </button>
                {setPicker}
              </div>
            )}
            <div className="flex flex-col gap-3">
              {messages.map((m, i) => (
                <TalkBubble
                  key={m.id}
                  message={m}
                  prevCreatedAt={messages[i - 1]?.created_at}
                  emphasisWords={emphasisWords}
                  phase={m.role !== "user" && m.content === "" ? phase : ""}
                  showActions={m.role !== "user" && m === lastMsg && !busy}
                  onRegenerate={onRegenerate}
                  onContinue={onContinue}
                  onView={setViewer}
                  onMediaLoad={toBottom}
                />
              ))}
            </div>
          </div>

          {error && <p className="font-sans px-4 pb-1 text-xs text-red-500">{error}</p>}
          <div className="flex flex-col gap-2 border-t border-border p-3">
            {/* 보내기 전 첨부 미리보기 */}
            {pending.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {pending.map((p, i) => (
                  <div key={p.preview} className="relative">
                    {p.kind === "image" ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.preview} alt="" className="h-16 w-16 rounded-[10px] object-cover" />
                    ) : (
                      <video src={p.preview} muted className="h-16 w-16 rounded-[10px] object-cover" />
                    )}
                    <button
                      type="button"
                      aria-label="첨부 빼기"
                      onClick={() => setPending((prev) => prev.filter((_, k) => k !== i))}
                      className="font-sans absolute -right-1.5 -top-1.5 h-5 w-5 rounded-full border border-border bg-background text-xs leading-none text-muted-foreground hover:text-foreground"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
            {/* 입력 상자 — 클립 | 입력(한 줄에서 시작해 줄 수만큼 늘어남) | 전송·중지 */}
            <div className="flex items-end gap-1 rounded-[18px] border border-border bg-card px-2 py-1.5 focus-within:border-[var(--diary-accent)] focus-within:ring-4 focus-within:ring-[var(--diary-accent-soft)]">
              <input
                ref={fileRef}
                type="file"
                accept="image/*,video/mp4,video/webm,video/quicktime"
                multiple
                className="hidden"
                onChange={(e) => {
                  addFiles(Array.from(e.target.files ?? []));
                  e.target.value = ""; // 같은 파일을 다시 고를 수 있게
                }}
              />
              <IconButton
                label="사진·동영상 첨부"
                paths={ICON_ATTACH}
                size={20}
                onClick={() => fileRef.current?.click()}
              />
              <IconButton
                label={imagine ? "상상해서 답하기 켜짐 — 누르면 끔" : "상상해서 답하기 꺼짐 — 누르면 켬"}
                paths={ICON_IMAGINE}
                size={20}
                lit={imagine}
                disabled={busy}
                onClick={toggleImagine}
              />
              <textarea
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={(e) => {
                  // 클립보드에 사진·동영상이 있으면 글 대신 첨부로 받는다
                  const files = Array.from(e.clipboardData.files).filter(
                    (f) => f.type.startsWith("image/") || f.type.startsWith("video/")
                  );
                  if (files.length) {
                    e.preventDefault();
                    addFiles(files);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
                placeholder={placeholder}
                className="field-sizing-content max-h-[40vh] min-w-0 flex-1 resize-none bg-transparent px-1 py-0.5 text-lg leading-relaxed outline-none placeholder:text-muted-foreground"
              />
              {busy && !summarizing ? (
                <IconButton
                  label="중지"
                  paths={ICON_STOP}
                  size={20}
                  onClick={() => abortRef.current?.abort()}
                />
              ) : (
                <IconButton
                  label="전송"
                  paths={ICON_SEND}
                  size={20}
                  accent
                  disabled={summarizing || (!input.trim() && pending.length === 0)}
                  onClick={send}
                />
              )}
            </div>
          </div>
        </section>
      </div>
      {showSettings && (
        <SettingsPanel
          initialSetId={activeSetId ?? undefined}
          onClose={() => setShowSettings(false)}
        />
      )}
      {/* 사진 크게 보기 — 아무 곳이나 누르면 닫힌다 */}
      {viewer && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="사진 크게 보기"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setViewer(null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={viewer}
            alt=""
            className="max-h-[92vh] max-w-[94vw] rounded-lg object-contain"
          />
        </div>
      )}
    </main>
  );
}
