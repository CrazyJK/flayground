"use client";

import { memo } from "react";
import SectionCard from "../../_components/SectionCard";
import { fmtNum } from "./format";
import type { SqliteData } from "./types";

const SQLITE_DESC: Record<string, string> = {
  videos: "영상 메타데이터 (opus, 제목, 스튜디오, 출시일 등)",
  actresses: "배우 canonical 정보 (이름, 데뷔, 신체 등)",
  actress_aliases: "배우 이름 별칭 → canonical 매핑",
  video_actresses: "영상-배우 다대다 관계",
  studios: "제작사 정보",
  tags: "태그 목록",
  tag_groups: "태그 그룹 분류",
  video_tags: "영상-태그 다대다 관계",
  likes: "좋아요 이벤트 시계열",
  history: "재생·접근 히스토리 로그",
  posters: "포스터 파일 경로 및 OCR 텍스트",
  face_clusters: "얼굴 클러스터 → 배우 매핑",
  poster_faces: "포스터별 검출된 얼굴 bbox·클러스터",
  translations: "번역 캐시 (JP→KO)",
  query_log: "API 쿼리 이력",
  videos_fts: "FTS5 전문 검색 인덱스",
};

function SqliteSection({ data }: { data: SqliteData }) {
  if (!data.available) {
    return (
      <SectionCard title="SQLite DB" available={false}>
        <p className="text-sm text-destructive">{data.error}</p>
      </SectionCard>
    );
  }
  return (
    <SectionCard
      title="SQLite DB"
      badge={`${data.tables.length}개 테이블 · 최근 24h 쿼리 ${fmtNum(data.recent_queries_24h)}건`}
      available
      collapsible
      defaultCollapsed
    >
      {/* 모든 박스 동일 너비(grid 1fr). 폭은 가장 긴 설명이 한 줄로 들어가도록 결정.
          3줄 구성: 이름 / 건수 / 설명(말줄임 없이 한 줄) */}
      <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(300px,1fr))]">
        {data.tables.map((t) => (
          <div
            key={t.name}
            className="bg-card rounded-lg border border-border px-3 py-2.5"
          >
            <div className="font-mono text-sm text-foreground">
              {t.name}
              {t.note && <span className="ml-1 text-[10px] text-muted-foreground">[{t.note}]</span>}
            </div>
            <div className="font-mono text-lg font-semibold text-foreground mt-0.5 tabular-nums">
              {t.count >= 0 ? fmtNum(t.count) : "—"}
            </div>
            <div className="text-[11px] text-muted-foreground mt-1 whitespace-nowrap">
              {SQLITE_DESC[t.name] ?? ""}
            </div>
          </div>
        ))}
      </div>
    </SectionCard>
  );
}

export default memo(SqliteSection);
