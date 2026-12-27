"use client";

import { useId } from "react";
import SectionCard from "../../_components/SectionCard";
import type { MetricHistory, SystemData } from "./types";

// 현재 %값 헤더 + 최근 추이 SVG 영역 차트.
// viewBox 0~100 좌표 + preserveAspectRatio=none 으로 카드 높이를 그대로 채운다.
function MetricChart({
  label,
  percent,
  sub,
  data,
}: {
  label: string;
  percent?: number;
  sub?: string;
  data: number[];
}) {
  const uid = useId();
  const base = "mc" + uid.replace(/:/g, "");
  const gidLine = base + "l";
  const gidArea = base + "a";
  const p = percent == null ? null : Math.max(0, Math.min(100, percent));
  // 색은 "각 시점의 값"에 따라 결정 — 가로(시간축) 그라데이션의 정지점이 그 지점 값의
  // 임계색(초록<60≤주황<85≤빨강)을 따라간다. 지점마다 정지점 1개라 색 경계가 인접
  // 구간에서 자연스럽게 보간(부드럽게)된다.
  const colorFor = (v: number) => {
    const c = Math.max(0, Math.min(100, v));
    return c >= 85 ? "var(--destructive)" : c >= 60 ? "var(--warning)" : "var(--success)";
  };
  const n = data.length;
  const xAt = (i: number) => (n <= 1 ? 0 : (i / (n - 1)) * 100);
  const colorStops = data.map((v, i) => ({ off: xAt(i), color: colorFor(v) }));

  const pts = data.map((v, i) => {
    const x = xAt(i);
    const y = 100 - Math.max(0, Math.min(100, v));
    return `${x.toFixed(2)} ${y.toFixed(2)}`;
  });
  const line = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt}`).join(" ");
  const area = pts.length >= 2 ? `${line} L100 100 L0 100 Z` : "";

  return (
    <div className="bg-card rounded-lg border border-border px-3 py-2 flex flex-col min-h-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-muted-foreground truncate">{label}</span>
        <span className="font-mono text-sm text-foreground shrink-0">
          {p == null ? "—" : `${p.toFixed(0)}%`}
        </span>
      </div>
      <div className="relative flex-1 mt-1 min-h-[36px]">
        <svg
          className="absolute inset-0 h-full w-full"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden
        >
          <defs>
            {/* 가로(시간축) 정지점이 각 시점 값의 임계색을 따라감 → 슬라이스별 단색 */}
            <linearGradient id={gidLine} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="100" y2="0">
              {colorStops.map((s, i) => (
                <stop key={i} offset={`${s.off.toFixed(2)}%`} style={{ stopColor: s.color }} />
              ))}
            </linearGradient>
            <linearGradient id={gidArea} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="100" y2="0">
              {colorStops.map((s, i) => (
                <stop key={i} offset={`${s.off.toFixed(2)}%`} style={{ stopColor: s.color }} stopOpacity="0.5" />
              ))}
            </linearGradient>
          </defs>
          {area && <path d={area} fill={`url(#${gidArea})`} />}
          {pts.length >= 2 && (
            <path
              d={line}
              fill="none"
              stroke={`url(#${gidLine})`}
              strokeWidth="1.5"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
      </div>
      {sub && <div className="mt-1 text-[11px] text-muted-foreground font-mono shrink-0">{sub}</div>}
    </div>
  );
}

function SystemMonitor({ sys, history }: { sys?: SystemData; history: MetricHistory }) {
  if (!sys) return <div className="text-sm text-muted-foreground animate-pulse">시스템 정보 로딩…</div>;
  // 2진 GiB 로 표시 (작업관리자·VRAM 표기와 단위 일치; 라벨은 관례상 GB)
  const gb = (b?: number) => (b == null ? "—" : `${(b / 1024 ** 3).toFixed(1)}GB`);
  const mib = (m?: number) => (m == null ? "—" : `${(m / 1024).toFixed(1)}GB`);
  const vramPct =
    sys.vram_total_mib && sys.vram_used_mib != null
      ? (sys.vram_used_mib / sys.vram_total_mib) * 100
      : undefined;
  // h-full + grid-rows-2 로 카드(SectionCard)가 늘어난 높이를 2x2 차트가 그대로 채운다.
  return (
    <div className="grid h-full min-h-[200px] grid-cols-2 grid-rows-2 gap-2">
      <MetricChart
        label={`CPU${sys.cpu_count ? ` · ${sys.cpu_count}코어` : ""}`}
        percent={sys.cpu_percent}
        data={history.cpu}
      />
      <MetricChart
        label="RAM"
        percent={sys.ram_percent}
        sub={`${gb(sys.ram_used)} / ${gb(sys.ram_total)}`}
        data={history.ram}
      />
      {sys.gpu_available ? (
        <>
          <MetricChart
            label="GPU"
            percent={sys.gpu_percent}
            sub={[
              sys.gpu_temp != null ? `${sys.gpu_temp}°C` : null,
              sys.gpu_power_w != null
                ? sys.gpu_power_limit_w != null
                  ? `${sys.gpu_power_w.toFixed(0)}/${sys.gpu_power_limit_w.toFixed(0)}W`
                  : `${sys.gpu_power_w.toFixed(0)}W`
                : null,
            ]
              .filter(Boolean)
              .join(" · ") || undefined}
            data={history.gpu}
          />
          <MetricChart
            label="VRAM"
            percent={vramPct}
            sub={`${mib(sys.vram_used_mib)} / ${mib(sys.vram_total_mib)}`}
            data={history.vram}
          />
        </>
      ) : (
        <div className="col-span-2 text-xs text-muted-foreground px-1">GPU 정보 없음</div>
      )}
    </div>
  );
}

// CPU/RAM/GPU/VRAM 차트를 Qdrant·Ollama 와 동일한 카드(SectionCard)로 묶는다.
function SystemSection({ sys, history }: { sys?: SystemData; history: MetricHistory }) {
  return (
    <SectionCard
      title="시스템 리소스"
      badge={sys?.gpu_name ? sys.gpu_name.replace("NVIDIA GeForce ", "") : undefined}
      available={!!sys?.available}
    >
      <SystemMonitor sys={sys} history={history} />
    </SectionCard>
  );
}

export default SystemSection;
