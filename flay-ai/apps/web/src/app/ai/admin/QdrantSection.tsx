"use client";

import { memo } from "react";
import SectionCard from "../../_components/SectionCard";
import { fmtNum } from "./format";
import type { QdrantData } from "./types";

const QDRANT_DESC: Record<string, string> = {
  videos: "영상 텍스트 임베딩 (bge-m3)",
  posters_clip: "포스터 이미지 임베딩 (CLIP ViT-L/14)",
  faces: "얼굴 벡터 (InsightFace buffalo_l)",
  poster_ocr: "포스터 OCR 텍스트 임베딩 (bge-m3)",
  poster_caption: "포스터 VLM 캡션 임베딩 (bge-m3)",
};

function QdrantSection({ data }: { data: QdrantData }) {
  if (!data.available) {
    return (
      <SectionCard title="Qdrant 벡터 DB" available={false}>
        <p className="text-sm text-destructive">{data.error}</p>
      </SectionCard>
    );
  }
  return (
    <SectionCard title="Qdrant 벡터 DB" badge={`${data.collections.length}개 컬렉션`} available>
      <div className="grid grid-cols-2 gap-2">
        {data.collections.map((col) => (
          <div
            key={col.name}
            className="rounded border border-border/60 bg-card/50 px-3 py-2"
          >
            {col.error ? (
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-mono text-base text-foreground truncate">{col.name}</p>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    {QDRANT_DESC[col.name] ?? "벡터 컬렉션"}
                  </p>
                </div>
                <p className="text-xs text-destructive shrink-0 max-w-[60%] text-right">{col.error}</p>
              </div>
            ) : (
              <div className="flex items-center gap-4">
                <div className="flex-1 min-w-0">
                  <p className="font-mono text-base text-foreground truncate">{col.name}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {QDRANT_DESC[col.name] ?? "벡터 컬렉션"}
                  </p>
                </div>
                <div className="flex gap-4 text-sm text-right shrink-0">
                  <div>
                    <div className="font-mono text-foreground">{fmtNum(col.points_count)}</div>
                    <div className="text-muted-foreground text-xs">포인트</div>
                  </div>
                  {col.dim && (
                    <div>
                      <div className="font-mono text-foreground">{col.dim}d</div>
                      <div className="text-muted-foreground text-xs">차원</div>
                    </div>
                  )}
                  <div>
                    <span
                      className={
                        "px-1.5 py-0.5 rounded font-mono text-[11px] " +
                        (col.status === "green"
                          ? "bg-success/15 text-success"
                          : "bg-warning/15 text-warning")
                      }
                    >
                      {col.status}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        ))}
        {data.collections.length === 0 && <p className="text-sm text-muted-foreground">컬렉션 없음</p>}
      </div>
    </SectionCard>
  );
}

export default memo(QdrantSection);
