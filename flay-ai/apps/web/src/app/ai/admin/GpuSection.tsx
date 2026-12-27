"use client";

import { memo } from "react";
import SectionCard from "../../_components/SectionCard";
import { fmtBytes } from "./format";
import type { GpuData } from "./types";

// API 서버가 올려 두는 모델의 이름(서버의 _gpu.MODELS) → 화면에 보일 이름
const GPU_MODEL_LABELS: Record<string, string> = {
  embed: "텍스트 임베딩 (bge-m3)",
  clip: "이미지 임베딩 (CLIP)",
  faces: "얼굴 인식 (InsightFace)",
  nllb: "번역 폴백 (NLLB)",
  cutout: "오려 내기 (SAM2·YOLO)",
  restore: "얼굴 복원",
};

// 프로세스의 역할(서버가 알려 준 것) → 화면에 보일 이름
const GPU_ROLE_LABELS: Record<string, string> = { api: "API 서버", engine: "편집 엔진" };

/** 올라가 있으면 초록, 아니면 흐린 점 */
function LoadDot({ on }: { on: boolean }) {
  return (
    <span
      className={"w-2 h-2 rounded-full shrink-0 " + (on ? "bg-success" : "bg-muted")}
      title={on ? "VRAM 로드 중" : "미로드"}
    />
  );
}

/**
 * GPU 메모리를 무엇이 쥐고 있는지 — 사진 편집 엔진(켜짐·편집 중·올린 모델), API 서버가 올려 둔 모델,
 * 프로세스별 VRAM. Ollama 모델은 Ollama 칸에 있다.
 */
function GpuSection({ data }: { data?: GpuData }) {
  if (!data) {
    return (
      <SectionCard title="GPU 모델">
        <p className="text-sm text-muted-foreground">불러오는 중…</p>
      </SectionCard>
    );
  }
  const { engine, api, processes } = data;
  const loaded = api.models.filter((m) => m.loaded);
  const box = "rounded border px-3 py-2 flex flex-col gap-1.5 ";
  const lit = "border-success/40 bg-success/5";
  const dim = "border-border/60 bg-card/50";
  return (
    <SectionCard title="GPU 모델" badge={`${loaded.length + (engine.model ? 1 : 0)}개 VRAM 로드`}>
      <div className="grid grid-cols-1 landscape:xl:grid-cols-3 gap-2">
        {/* 사진 편집 엔진 — 지시 편집·사진 합성이 쓰는 ComfyUI */}
        <div className={box + (engine.on ? lit : dim)}>
          <div className="flex items-center gap-2">
            <LoadDot on={engine.on} />
            <span className="text-sm text-foreground">사진 편집 엔진</span>
            <span className="ml-auto text-[11px] font-mono text-muted-foreground">
              {engine.on ? `VRAM ${fmtBytes(engine.vram)}` : ""}
            </span>
          </div>
          <div className="text-xs text-muted-foreground">
            {engine.on ? (engine.running ? "켜짐 · 편집 중" : "켜짐 · 대기") : "꺼짐"}
          </div>
          <div className="text-[11px] font-mono min-h-[16px]">
            {engine.model ? (
              <span className="text-success">모델 {engine.model}</span>
            ) : (
              <span className="text-muted-foreground">올린 모델 없음</span>
            )}
          </div>
        </div>

        {/* API 서버가 올려 둔 모델 — 모델별 사용량은 알 수 없어 프로세스 합계만 보인다 */}
        <div className={box + (loaded.length ? lit : dim)}>
          <div className="flex items-center gap-2">
            <LoadDot on={loaded.length > 0} />
            <span className="text-sm text-foreground">API 서버</span>
            <span className="ml-auto text-[11px] font-mono text-muted-foreground">
              VRAM {fmtBytes(api.vram)}
            </span>
          </div>
          <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
            {api.models.map((m) => (
              <li key={m.name} className="flex items-center gap-1.5">
                <LoadDot on={m.loaded} />
                <span className={m.loaded ? "text-foreground" : "text-muted-foreground"}>
                  {GPU_MODEL_LABELS[m.name] ?? m.name}
                </span>
              </li>
            ))}
          </ul>
        </div>

        {/* 프로세스별 VRAM — 많이 쓰는 순 */}
        <div className={box + dim}>
          <span className="text-sm text-foreground">프로세스별 VRAM</span>
          {data.error ? (
            <p className="text-xs text-destructive">{data.error}</p>
          ) : (
            <ul className="text-xs font-mono space-y-0.5">
              {processes.map((p) => (
                <li key={p.pid} className="flex items-baseline gap-2">
                  <span className="truncate text-foreground">{p.name || `pid ${p.pid}`}</span>
                  {GPU_ROLE_LABELS[p.role] && (
                    <span className="shrink-0 font-sans text-success">
                      {GPU_ROLE_LABELS[p.role]}
                    </span>
                  )}
                  <span className="ml-auto shrink-0 text-muted-foreground">{fmtBytes(p.vram)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </SectionCard>
  );
}

export default memo(GpuSection);
