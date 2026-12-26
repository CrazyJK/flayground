"use client";

import { elapsed } from "./format";
import type { JobInfo } from "./types";

export function ProgressBar({ done, total }: { done: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  // 모든 단계 막대 색을 통일(초록). 진행률에 따라 색을 바꾸면 번역(미완료)만 다른 색으로 튐.
  // 완료/진행 구분은 채움 너비 + 카드 상태아이콘(✓/●/○)이 표시하므로 색은 고정.
  const color = "bg-success";
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 h-1.5 bg-muted rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="font-mono text-muted-foreground shrink-0 w-8 text-right text-xs">{pct}%</span>
    </div>
  );
}

export function JobButton({
  job,
  label,
  sub,
  info,
  busy,
  blocked,
  blockedReason,
  onStart,
  onToggleLog,
  expanded,
}: {
  job: string;
  label: string;
  sub?: string;
  info?: JobInfo;
  busy: string | null;
  blocked?: boolean;
  blockedReason?: string;
  onStart: (job: string) => void;
  onToggleLog: (job: string) => void;
  expanded: boolean;
}) {
  const isRunning = info?.status === "running";
  const isDone = info?.status === "done";
  const isFailed = info?.status === "failed" || info?.status === "error";
  const hasLog = !!(info?.stdout || info?.stderr);
  const disabled = !!busy || isRunning || !!blocked;
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        disabled={disabled}
        onClick={() => onStart(job)}
        className={
          "px-3 py-1.5 text-sm rounded border transition-colors text-left " +
          (isRunning
            ? "border-warning/40 bg-warning/10 text-warning cursor-wait"
            : isDone
              ? "border-success/40 bg-success/10 text-success hover:bg-success/20"
              : isFailed
                ? "border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/20"
                : "border-border bg-muted text-foreground hover:bg-accent") +
          (blocked && !isRunning ? " opacity-40 cursor-not-allowed" : "")
        }
        title={
          blocked && !isRunning
            ? (blockedReason ?? "다른 작업 실행 중")
            : info?.started_at
              ? `${isRunning ? "실행 중" : isDone ? "완료" : "실패"} · ${elapsed(info.started_at)}`
              : "클릭하여 시작"
        }
      >
        <span className="block whitespace-nowrap font-semibold">
          {busy === job || isRunning ? (
            <span className="animate-pulse">↻ {label}</span>
          ) : (
            <>
              {isDone && "✓ "}
              {isFailed && "✗ "}
              {label}
            </>
          )}
        </span>
        {sub && (
          <span className="block text-[10px] font-normal opacity-70 whitespace-nowrap">{sub}</span>
        )}
      </button>
      {hasLog && (
        <button
          type="button"
          onClick={() => onToggleLog(job)}
          className="px-1 py-1 text-xs text-muted-foreground hover:text-foreground"
          title="로그 보기"
        >
          {expanded ? "▲" : "▼"}
        </button>
      )}
    </div>
  );
}

export function LogBox({ info }: { info: JobInfo }) {
  return (
    <div className="mt-2 rounded border border-border bg-background p-2 text-sm font-mono max-h-40 overflow-y-auto">
      <div className="text-muted-foreground mb-1">
        rc={info.returncode ?? "—"} · {info.finished_at ? elapsed(info.finished_at) : "실행 중"}
      </div>
      {info.stderr && <pre className="text-warning/80 whitespace-pre-wrap">{info.stderr}</pre>}
      {info.stdout && <pre className="text-foreground whitespace-pre-wrap">{info.stdout}</pre>}
    </div>
  );
}

// 파이프라인 일시정지/재개 버튼 (실행 중 → 일시정지, 일시정지 → 재개)
export function PipeCtlButton({
  kind,
  label,
  onClick,
}: {
  kind: "pause" | "resume";
  label?: string;
  onClick: () => void;
}) {
  const isPause = kind === "pause";
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        "px-3 py-1.5 text-sm rounded border transition-colors whitespace-nowrap " +
        (isPause
          ? "border-warning/40 bg-warning/10 text-warning hover:bg-warning/20"
          : "border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20")
      }
      title={isPause ? "현재 단계를 멈추고 일시정지(데이터 보존, 재개 시 이어서)" : "멈춘 단계부터 재개"}
    >
      {label ?? (isPause ? "⏸ 일시정지" : "▶ 재개")}
    </button>
  );
}
