"use client";

import { memo, useEffect, useState } from "react";
import SectionCard from "../../_components/SectionCard";
import { fmtNum, timeLabel } from "./format";
import { JobButton, LogBox, PipeCtlButton, ProgressBar } from "./JobControls";
import { PIPELINE, stageState, type PipeStage } from "./pipeline";
import type { IndexerData, JobInfo } from "./types";

// 각 단계/버튼의 측정 수행시간(초) 저장 키 — 다음 방문에도 표시
const DURATIONS_KEY = "flayai-indexer-durations";

function IndexerSection({
  data,
  jobs,
  onStartJob,
  onPauseJob,
  onResumeJob,
}: {
  data: IndexerData;
  jobs: Record<string, JobInfo>;
  onStartJob: (job: string) => Promise<void>;
  onPauseJob: (job: string) => Promise<void>;
  onResumeJob: (job: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [expandedJob, setExpandedJob] = useState<string | null>(null);
  // 측정 수행시간(초) — localStorage 보존. nowMs 는 실행중 실시간 표시용.
  const [durations, setDurations] = useState<Record<string, number>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(DURATIONS_KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (raw) setDurations(JSON.parse(raw));
    } catch {
      /* ignore */
    }
  }, []);

  // 실행 중인 작업이 있으면 1초마다 now 갱신(수행시간 실시간 표시)
  const anyRunning = Object.values(jobs).some(
    (j) => j.status === "running" || (j.steps ?? []).some((s) => s.status === "running"),
  );
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [anyRunning]);

  // 완료된 단계/작업의 측정 수행시간을 durations + localStorage 에 저장
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDurations((prev) => {
      const next = { ...prev };
      let changed = false;
      const consider = (
        job: string,
        info?: { status?: string; started_at?: number; finished_at?: number },
      ) => {
        if (info?.status === "done" && info.started_at && info.finished_at) {
          const d = Math.max(0, Math.round(info.finished_at - info.started_at));
          if (next[job] !== d) {
            next[job] = d;
            changed = true;
          }
        }
      };
      for (const pj of ["refresh", "rebuild"]) {
        const p = jobs[pj];
        if (p) {
          consider(pj, p);
          for (const s of p.steps ?? []) consider(s.step, s);
        }
      }
      for (const [job, info] of Object.entries(jobs)) consider(job, info);
      if (changed) {
        try {
          window.localStorage.setItem(DURATIONS_KEY, JSON.stringify(next));
        } catch {
          /* ignore */
        }
        return next;
      }
      return prev;
    });
  }, [jobs]);

  async function handleStart(job: string) {
    // 파괴적 작업은 실행 전 한 번 더 확인
    if (job === "rebuild") {
      const ok = window.confirm(
        "전체 재인덱싱: 메타데이터를 처음부터 재적재하고, 모든 AI 단계(번역·캡션·임베딩·OCR·얼굴)를 강제로 다시 처리합니다.\n" +
          "시간이 매우 오래 걸립니다(최대 수십 시간). 백그라운드로 진행됩니다.\n\n" +
          "계속하시겠습니까?",
      );
      if (!ok) return;
    }
    setBusy(job);
    try {
      await onStartJob(job);
    } catch (e) {
      alert(`작업 시작 실패: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  async function handlePause(job: string) {
    try {
      await onPauseJob(job);
    } catch (e) {
      alert(`일시정지 실패: ${(e as Error).message}`);
    }
  }
  async function handleResume(job: string) {
    try {
      await onResumeJob(job);
    } catch (e) {
      alert(`재개 실패: ${(e as Error).message}`);
    }
  }

  function toggleLog(job: string) {
    setExpandedJob((prev) => (prev === job ? null : job));
  }

  if (!data.available) {
    return (
      <SectionCard title="인덱서" available={false}>
        <p className="text-sm text-destructive">{data.error}</p>
      </SectionCard>
    );
  }

  const { totals, completed } = data;
  // 증분(신규 건) vs 전체(전부 재처리) 대상 건수 — 각 버튼에 표시. (예상시간은 부정확해 제거)
  const incrCount = Object.values(data.pending).reduce((a, b) => a + b, 0);
  const fullCount = PIPELINE.reduce(
    (sum, s) => sum + (s.completedKey && s.totalKey ? totals[s.totalKey] : 0),
    0,
  );
  const refreshTime = timeLabel(jobs["refresh"], durations["refresh"], nowMs);
  const rebuildTime = timeLabel(jobs["rebuild"], durations["rebuild"], nowMs);
  // 증분 ↔ 전체 상호 배타: 한쪽 실행 중이면 다른쪽 버튼 비활성화
  const refreshRunning = jobs["refresh"]?.status === "running";
  const rebuildRunning = jobs["rebuild"]?.status === "running";
  const refreshPaused = jobs["refresh"]?.status === "paused";
  const rebuildPaused = jobs["rebuild"]?.status === "paused";
  // 일시정지된 단계 번호(1-base, 표시용)
  const pausedStepLabel = (job: string): string => {
    const s = jobs[job]?.paused_step;
    return s != null ? ` · ${s + 1}/${PIPELINE.length}단계` : "";
  };
  // 메타 단계 처리 건수 (라이브 DB 카운트, 없으면 null)
  const metaCountOf = (s: PipeStage): number | null => {
    switch (s.metaCount) {
      case "videos":
        return totals.videos;
      case "posters":
        return totals.posters;
      case "history":
        return totals.history;
      case "fts":
        return totals.videos_fts;
      default:
        return null;
    }
  };

  // KPI 타일: 기본 수치 + 파생 보조 지표(커버리지%·라벨링·비율)
  const pctOf = (done: number, total: number) => (total > 0 ? Math.round((done / total) * 100) : 0);
  const statTiles: { label: string; value: number; sub?: string }[] = [
    {
      label: "영상",
      value: totals.videos,
      sub: `번역 ${pctOf(completed.translate ?? 0, totals.videos)}% · 임베딩 ${pctOf(completed.embed_text ?? 0, totals.videos)}%`,
    },
    {
      label: "포스터",
      value: totals.posters,
      sub: `CLIP ${pctOf(completed.embed_clip ?? 0, totals.posters)}% · OCR ${pctOf(completed.ocr_posters ?? 0, totals.posters)}% · 얼굴 ${pctOf(completed.extract_faces ?? 0, totals.posters)}%`,
    },
    {
      label: "배우",
      value: totals.actresses,
      sub: totals.actresses > 0 ? `영상 ${(totals.videos / totals.actresses).toFixed(1)}편/명` : undefined,
    },
    {
      label: "얼굴 클러스터",
      value: totals.face_clusters,
      sub: `라벨 ${fmtNum(totals.labeled_clusters)} · ${pctOf(totals.labeled_clusters, totals.face_clusters)}%`,
    },
    {
      label: "클러스터 라벨",
      value: totals.labeled_clusters,
      sub: `미라벨 ${fmtNum(Math.max(0, totals.face_clusters - totals.labeled_clusters))}`,
    },
  ];

  return (
    <SectionCard title="인덱서" available>
      {/* 집계 KPI 타일 (기본 수치 + 보조 지표) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mb-5">
        {statTiles.map((item) => (
          <div
            key={item.label}
            className="bg-card rounded-lg border border-border px-3 py-2.5"
          >
            <div className="text-muted-foreground text-xs">{item.label}</div>
            <div className="text-foreground font-mono text-xl font-semibold mt-0.5 tabular-nums">
              {fmtNum(item.value)}
            </div>
            {item.sub && <div className="text-[11px] text-muted-foreground mt-1">{item.sub}</div>}
          </div>
        ))}
      </div>

      {/* 일괄 작업 (메타 + AI 전체 파이프라인을 순서대로 실행).
          증분 ↔ 전체 는 동시 실행 불가 — 한쪽이 돌면 다른쪽 버튼 비활성화.
          실행 중에는 [일시정지], 일시정지 상태에는 [재개] 버튼이 옆에 나타난다. */}
      <div className="mb-4 flex flex-wrap items-stretch gap-2">
        <div className="flex items-stretch gap-1">
          <JobButton
            job="refresh"
            label="증분 인덱싱"
            sub={`신규 ${fmtNum(incrCount)}건${refreshTime ? ` · ${refreshTime}` : ""}`}
            info={jobs["refresh"]}
            busy={busy}
            blocked={rebuildRunning}
            blockedReason="전체 재인덱싱 실행 중"
            onStart={(j) => void handleStart(j)}
            onToggleLog={toggleLog}
            expanded={false}
          />
          {refreshRunning && <PipeCtlButton kind="pause" onClick={() => void handlePause("refresh")} />}
          {refreshPaused && (
            <PipeCtlButton
              kind="resume"
              label={`▶ 재개${pausedStepLabel("refresh")}`}
              onClick={() => void handleResume("refresh")}
            />
          )}
        </div>
        <div className="flex items-stretch gap-1">
          <JobButton
            job="rebuild"
            label="⚠ 전체 재인덱싱"
            sub={`전체 ${fmtNum(fullCount)}건${rebuildTime ? ` · ${rebuildTime}` : ""}`}
            info={jobs["rebuild"]}
            busy={busy}
            blocked={refreshRunning}
            blockedReason="증분 인덱싱 실행 중"
            onStart={(j) => void handleStart(j)}
            onToggleLog={toggleLog}
            expanded={false}
          />
          {rebuildRunning && <PipeCtlButton kind="pause" onClick={() => void handlePause("rebuild")} />}
          {rebuildPaused && (
            <PipeCtlButton
              kind="resume"
              label={`▶ 재개${pausedStepLabel("rebuild")}`}
              onClick={() => void handleResume("rebuild")}
            />
          )}
        </div>
      </div>

      {/* 흐름도 — 카드 그리드(자동 채움 minmax 300px). 폭에 맞춰 열 수 자동 결정:
          24" 세로 3열 · 32" 세로 4열 · 더 넓으면 그 이상, 좁으면 1~2열.
          카드 사이 화살표 대신 각 카드 우측의 › 로 좌→우 흐름을 표시. */}
      <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(300px,1fr))]">
        {PIPELINE.map((s, i) => {
          const { status, info } = stageState(s.job, jobs);
          const isAI = s.group === "AI";
          const done = s.completedKey ? (completed[s.completedKey] ?? 0) : 0;
          const total = s.totalKey ? totals[s.totalKey] : 0;
          const pending = s.completedKey ? (data.pending[s.completedKey] ?? 0) : 0;
          const stepInfo = info as JobInfo | undefined;
          const tl = timeLabel(stepInfo, durations[s.job], nowMs);
          const hasLog = !!(stepInfo?.stdout || stepInfo?.stderr);
          const expanded = expandedJob === s.job;
          const mc = metaCountOf(s);
          const border =
            status === "running"
              ? "border-warning/60 bg-warning/5"
              : status === "done"
                ? "border-success/40 bg-card/40"
                : status === "failed"
                  ? "border-destructive/50 bg-destructive/5"
                  : status === "paused"
                    ? "border-sky-500/50 bg-sky-500/5"
                    : "border-border/50 bg-card/40";
          return (
            <div key={s.job} className="flex">
              <div
                className={
                  "relative flex w-full flex-col rounded-lg border px-3 py-2.5 transition-colors sm:pr-8 " +
                  border
                }
              >
                <div className="flex items-center gap-2">
                  <span className="w-4 text-center shrink-0">
                    {status === "running" ? (
                      <span className="text-warning animate-pulse">●</span>
                    ) : status === "done" ? (
                      <span className="text-success">✓</span>
                    ) : status === "failed" ? (
                      <span className="text-destructive">✗</span>
                    ) : status === "paused" ? (
                      <span className="text-sky-400">⏸</span>
                    ) : (
                      <span className="text-muted-foreground">○</span>
                    )}
                  </span>
                  <span className="text-sm font-semibold text-foreground">{s.label}</span>
                  <span
                    className={
                      "text-[10px] px-1.5 py-0.5 rounded font-mono " +
                      (isAI ? "bg-primary/15 text-primary" : "bg-muted/30 text-foreground")
                    }
                  >
                    {s.group}
                  </span>
                  <div className="ml-auto flex items-center gap-1">
                    {hasLog && (
                      <button
                        type="button"
                        onClick={() => toggleLog(s.job)}
                        className="px-1 text-xs text-muted-foreground hover:text-foreground"
                        title="로그"
                      >
                        {expanded ? "▲" : "▼"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!!busy || status === "running"}
                      onClick={() => void handleStart(s.job)}
                      className={
                        "px-2 py-0.5 text-xs rounded border whitespace-nowrap " +
                        (status === "running"
                          ? "border-warning/40 bg-warning/10 text-warning cursor-wait"
                          : "border-border bg-muted text-foreground hover:bg-accent")
                      }
                    >
                      {status === "running" ? "↻ 실행 중" : "실행"}
                    </button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground mt-1 ml-6">{s.desc}</p>
                <div className="mt-1.5 ml-6 space-y-1">
                  {isAI && s.completedKey ? (
                    <>
                      <ProgressBar done={done} total={total} />
                      <div className="text-xs font-mono text-muted-foreground">
                        {fmtNum(done)}/{fmtNum(total)}
                        {pending > 0 && (
                          <span className="ml-1 text-warning">+{fmtNum(pending)}</span>
                        )}
                      </div>
                    </>
                  ) : (
                    mc != null && (
                      <div className="text-xs font-mono text-muted-foreground">처리 {fmtNum(mc)}건</div>
                    )
                  )}
                  {/* 수행시간: 실행중=실시간, 완료=측정, 미실행=저장값 */}
                  {tl && <div className="text-[11px] font-mono text-muted-foreground">{tl}</div>}
                </div>
                {expanded && stepInfo && hasLog && <LogBox info={stepInfo} />}
                {/* 카드 우측 흐름 표시(파이프라인 순서 좌→우). 마지막 단계는 제외 */}
                {i < PIPELINE.length - 1 && (
                  <span
                    className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 text-xl leading-none text-muted-foreground/40 sm:block"
                    aria-hidden
                  >
                    ›
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* 설명 (흐름도 아래로 이동) */}
      <div className="mt-4 pt-3 border-t border-border space-y-1 text-xs text-muted-foreground">
        <p>
          증분 인덱싱 = 전체 파이프라인(메타+AI)을 신규 건만 처리. 전체 재인덱싱 = 처음부터 다시
          (확인창). 각 단계 카드의 [실행] 으로 개별 실행도 가능.
        </p>
        <p>
          ⓘ 시간은 <span className="text-warning">최대(상한)</span> 추정 — 실제는 캐시·파일명
          제목·GPU 배치로 보통 더 빠릅니다. 각 단계 버튼으로 개별 실행도 가능합니다.
        </p>
      </div>
    </SectionCard>
  );
}

export default memo(IndexerSection);
