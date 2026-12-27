"use client";

import { memo } from "react";
import SectionCard from "../../_components/SectionCard";
import { fmtBytes } from "./format";
import type { OllamaData } from "./types";

function OllamaSection({ data }: { data: OllamaData }) {
  if (!data.available) {
    return (
      <SectionCard title="Ollama LLM" available={false}>
        <p className="text-sm text-destructive">{data.error}</p>
      </SectionCard>
    );
  }
  const loadedCount = data.models.filter((m) => m.loaded).length;
  return (
    <SectionCard
      title="Ollama LLM"
      badge={`${data.models.length}개 설치 · ${loadedCount}개 VRAM 로드`}
      available
    >
      {/* 2 x n 그리드. 각 카드 4줄: 이름 / 메타 / capabilities / 로드상태 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {data.models.map((m) => (
          <div
            key={m.name}
            className={
              "rounded border px-3 py-2 flex flex-col gap-1 " +
              (m.loaded
                ? "border-success/40 bg-success/5"
                : "border-border/60 bg-card/50")
            }
          >
            {/* 1줄: 이름 */}
            <div className="flex items-center gap-2">
              <span
                className={
                  "w-2 h-2 rounded-full shrink-0 " +
                  (m.loaded ? "bg-success animate-pulse" : "bg-muted")
                }
                title={m.loaded ? "VRAM 로드 중" : "미로드"}
              />
              <span className="font-mono text-sm text-foreground truncate">{m.name}</span>
            </div>
            {/* 2줄: 메타 */}
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              {m.parameter_size && <span>파라미터 {m.parameter_size}</span>}
              {m.quantization && <span>양자화 {m.quantization}</span>}
              {m.family && <span>패밀리 {m.family}</span>}
              <span>크기 {fmtBytes(m.size)}</span>
            </div>
            {/* 3줄: capabilities (지원 기능) */}
            <div className="flex flex-wrap gap-1 min-h-[18px]">
              {(m.capabilities ?? []).map((c) => (
                <span
                  key={c}
                  className="text-[10px] px-1.5 py-0.5 rounded bg-muted/40 text-foreground font-mono"
                >
                  {c}
                </span>
              ))}
            </div>
            {/* 4줄: 로드 상태 (미로드여도 높이 유지) */}
            <div className="min-h-[16px] text-[11px] font-mono">
              {m.loaded ? (
                <span className="text-success">
                  로드 중 · VRAM {fmtBytes(m.size_vram)}
                  {m.permanent ? (
                    <span className="text-warning">{" · "}♾ 영구 상주</span>
                  ) : (
                    m.expires_at && (
                      <span className="text-muted-foreground">
                        {" · "}만료 {new Date(m.expires_at).toLocaleTimeString("ko-KR")}
                      </span>
                    )
                  )}
                </span>
              ) : (
                <span className="text-muted-foreground">미로드</span>
              )}
            </div>
          </div>
        ))}
        {data.models.length === 0 && <p className="text-sm text-muted-foreground">설치된 모델 없음</p>}
      </div>
    </SectionCard>
  );
}

export default memo(OllamaSection);
