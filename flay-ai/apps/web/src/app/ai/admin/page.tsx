"use client";

import { useCallback, useEffect, useState } from "react";
import { api, API_BASE } from "../../_components/api";
import AppHeader from "../../_components/AppHeader";
import { useEventStream } from "../../_components/useEventStream";
import GpuSection from "./GpuSection";
import IndexerSection from "./IndexerSection";
import OllamaSection from "./OllamaSection";
import QdrantSection from "./QdrantSection";
import SqliteSection from "./SqliteSection";
import SystemSection from "./SystemSection";
import type {
  Dashboard,
  GpuData,
  IndexerData,
  JobInfo,
  MetricHistory,
  MonitorData,
  OllamaData,
  QdrantData,
  SystemData,
} from "./types";

// ---------------------------------------------------------------------------
// 메인 페이지
// ---------------------------------------------------------------------------

const MAX_HISTORY = 60; // 차트 롤링 버퍼 길이 (서버 push 1초 격자 × 60 = 최근 약 1분)

// SSE(/api/admin/events) 이벤트 — 서버가 monitor(1초)·services(5초/작업중 2초)를 push
type AdminEvent =
  | { type: "monitor"; system?: SystemData }
  | {
      type: "services";
      qdrant?: QdrantData;
      ollama?: OllamaData;
      gpu?: GpuData;
      indexer?: IndexerData;
      jobs?: Record<string, JobInfo>;
    };

// 인덱서 작업 POST 공통 (start / pause / resume). action 빈 문자열이면 시작.
// 상태 반영은 서버가 작업 전이 시 services 이벤트를 즉시 push 하므로 별도 재조회 불필요.
async function postJob(job: string, action: "" | "/pause" | "/resume") {
  const r = await fetch(`${API_BASE}/api/admin/jobs/${encodeURIComponent(job)}${action}`, {
    method: "POST",
  });
  if (!r.ok) {
    const body = (await r.json().catch(() => ({}))) as { detail?: string };
    throw new Error(body.detail ?? `HTTP ${r.status}`);
  }
}

export default function AdminPage() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [monitor, setMonitor] = useState<MonitorData | null>(null);
  // SSE services 이벤트의 인덱서·작업 상태 — dashboard(진입 시 로드)와 독립으로 갱신
  const [svc, setSvc] = useState<{ indexer?: IndexerData; jobs?: Record<string, JobInfo> }>({});
  const [history, setHistory] = useState<MetricHistory>({ cpu: [], ram: [], gpu: [], vram: [] });
  const [error, setError] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  // VRAM 비우기 — 요청 중인지와 거절·실패 사유
  const [releasing, setReleasing] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`${API_BASE}/api/admin/dashboard`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const json = (await r.json()) as Dashboard;
      setData(json);
      setLastRefresh(new Date());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  // 진입 시 한 번 로드 — 그 뒤의 갱신은 SSE 가 맡는다
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // SSE 구독 — 서버가 monitor(1초 격자)·services(5초/작업중 2초, 작업 제어 직후 즉시)를
  // push 한다. 탭이 숨겨지면 훅이 연결을 닫고(서버 샘플러 정지), 복귀 시 재연결.
  useEventStream<AdminEvent>(`${API_BASE}/api/admin/events`, (ev) => {
    if (ev.type === "monitor") {
      const s = ev.system ?? ({} as SystemData);
      setMonitor((prev) => ({ ...prev, system: s }));
      const vramPct =
        s.vram_total_mib && s.vram_used_mib != null
          ? (s.vram_used_mib / s.vram_total_mib) * 100
          : 0;
      const cap = (arr: number[], v: number) => [...arr, v].slice(-MAX_HISTORY);
      setHistory((h) => ({
        cpu: cap(h.cpu, s.cpu_percent ?? 0),
        ram: cap(h.ram, s.ram_percent ?? 0),
        gpu: cap(h.gpu, s.gpu_percent ?? 0),
        vram: cap(h.vram, vramPct),
      }));
    } else if (ev.type === "services") {
      setMonitor((prev) => ({ ...prev, qdrant: ev.qdrant, ollama: ev.ollama, gpu: ev.gpu }));
      setSvc({ indexer: ev.indexer, jobs: ev.jobs });
    }
  });

  // 콜백을 고정해야 memo 한 IndexerSection 이 1초마다의 monitor 이벤트에 다시 그려지지 않는다
  const startJob = useCallback((job: string) => postJob(job, ""), []);
  const pauseJob = useCallback((job: string) => postJob(job, "/pause"), []);
  const resumeJob = useCallback((job: string) => postJob(job, "/resume"), []);

  /** GPU 에 올라간 모델을 모두 내린다. 결과는 서버가 바로 보내는 services 이벤트로 화면에 반영된다 */
  const releaseGpu = async () => {
    setReleasing(true);
    setReleaseError(null);
    try {
      await api("/api/admin/gpu/release", "POST");
    } catch (e) {
      setReleaseError((e as Error).message);
    } finally {
      setReleasing(false);
    }
  };

  // 인덱서·작업 상태 — SSE(services)가 최신, 없으면 dashboard(진입 시 로드) 값으로 표시.
  // SSE 가 dashboard 선행 로드에 의존하지 않도록 독립 state(svc)를 우선한다.
  const indexerData = svc.indexer ?? data?.indexer;
  const jobsData = svc.jobs ?? data?.jobs ?? {};

  return (
    <main className="flex-1 flex flex-col w-full min-h-0">
      {/* 상단 고정 헤더 (검색과 동일한 공용 헤더) */}
      <AppHeader active="admin" />

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-8">
        {error && (
          <div className="rounded border border-destructive/40 bg-destructive/10 px-4 py-3 text-base text-destructive">
            API 연결 실패: {error}
          </div>
        )}

        {/* 모니터링 — 실시간(SSE push) */}
        <section className="space-y-3">
          <div className="flex items-center gap-3">
            <h2 className="text-lg font-semibold">
              모니터링{" "}
              <span className="text-xs font-normal text-muted-foreground">· 실시간 (SSE)</span>
            </h2>
            {releaseError && (
              <span className="ml-auto text-sm text-destructive">{releaseError}</span>
            )}
            <button
              type="button"
              disabled={releasing}
              onClick={releaseGpu}
              className={
                "shrink-0 px-3 py-1.5 text-sm rounded border border-border bg-muted text-foreground hover:bg-accent transition-colors disabled:opacity-50 disabled:cursor-wait " +
                (releaseError ? "" : "ml-auto")
              }
              title="Ollama 모델, API 서버가 올려 둔 모델, 사진 편집 엔진을 모두 내립니다. 다음에 쓸 때 다시 올라갑니다."
            >
              {releasing ? "내리는 중…" : "VRAM 비우기"}
            </button>
          </div>
          {/* 시스템·Qdrant·Ollama: 세로 모니터(portrait)는 폭과 무관하게 세로로 쌓고(1열, 24·32" 동일),
              가로 모니터(landscape, xl↑)에서만 3열로 가로 배치. 등높이 카드 */}
          <div className="grid grid-cols-1 landscape:xl:grid-cols-3 gap-3 items-stretch">
            <SystemSection sys={monitor?.system} history={history} />
            <QdrantSection
              data={monitor?.qdrant ?? data?.qdrant ?? { available: false, collections: [] }}
            />
            <OllamaSection
              data={
                monitor?.ollama ?? data?.ollama ?? { available: false, models: [], running_count: 0 }
              }
            />
          </div>
          <GpuSection data={monitor?.gpu ?? data?.gpu} />
        </section>

        {/* 인덱싱 작업 */}
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">
            인덱싱 작업{" "}
            <span className="text-xs font-normal text-muted-foreground">
              {lastRefresh ? `· 갱신 ${lastRefresh.toLocaleTimeString("ko-KR")}` : ""}
            </span>
          </h2>
          {data || indexerData ? (
            <>
              {data && <SqliteSection data={data.sqlite} />}
              {indexerData && (
                <IndexerSection
                  data={indexerData}
                  jobs={jobsData}
                  onStartJob={startJob}
                  onPauseJob={pauseJob}
                  onResumeJob={resumeJob}
                />
              )}
            </>
          ) : (
            <div className="text-base text-muted-foreground animate-pulse">데이터 로딩 중…</div>
          )}
        </section>
      </div>
    </main>
  );
}
