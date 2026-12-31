import type { JobInfo, StepInfo } from "./types";

// 인덱싱 전체 흐름(세로 다이어그램용). 메타 단계 + AI 단계를 논리적 순서로 나열.
// - 메타(load·scan·history·fts·sync-payload): 증분 갱신/전체 재구축에서 자동 실행.
// - AI(translate~ocr): 개별 버튼으로 실행. completedKey/secPerItem 으로 진행률·ETA 표시.
export type PipeStage = {
  job: string; // CLI 작업명 = 실행 버튼 + 파이프라인 단계명(메타)
  label: string;
  desc: string;
  group: "메타" | "AI";
  // AI 단계: 진행률/ETA용
  completedKey?: string;
  totalKey?: "videos" | "posters";
  secPerItem?: number; // 건당 최악 소요시간(초)
  // 메타 단계: 처리 건수 표시용 (라이브 DB 카운트)
  metaCount?: "videos" | "posters" | "history" | "fts" | "all";
  estText?: string;
};

export const PIPELINE: PipeStage[] = [
  {
    job: "load",
    label: "정보 적재",
    group: "메타",
    desc: "[증분] 영상 메타데이터를 정보 DB에서 읽어 검색용 DB에 적재",
    metaCount: "videos",
    estText: "~수초",
  },
  {
    job: "scan",
    label: "포스터 스캔",
    group: "메타",
    desc: "[증분] 포스터 파일을 탐색해 분류하고 제목을 보완",
    metaCount: "posters",
    estText: "~수초",
  },
  {
    job: "history",
    label: "히스토리",
    group: "메타",
    desc: "재생·접근 히스토리를 DB에 적재",
    metaCount: "history",
    estText: "~1초",
  },
  {
    job: "fts",
    label: "FTS 색인",
    group: "메타",
    desc: "제목·설명 전문 검색 인덱스를 생성",
    metaCount: "fts",
    estText: "~1초",
  },
  {
    job: "translate",
    label: "번역",
    group: "AI",
    desc: "[증분] 일본어 제목·설명을 한국어로 번역",
    completedKey: "translate",
    totalKey: "videos",
    secPerItem: 1.2,
  },
  {
    job: "caption-posters",
    label: "포스터 캡션",
    group: "AI",
    desc: "[증분] 포스터 이미지를 보고 한국어 장면 설명·태그를 생성",
    completedKey: "caption_posters",
    totalKey: "posters",
    secPerItem: 3.5,
  },
  {
    job: "embed",
    label: "텍스트 임베딩",
    group: "AI",
    desc: "영상 텍스트를 의미 검색용 벡터로 변환",
    completedKey: "embed_text",
    totalKey: "videos",
    secPerItem: 0.008,
  },
  {
    job: "embed-clip",
    label: "이미지 임베딩",
    group: "AI",
    desc: "포스터 이미지를 유사 검색용 벡터로 변환",
    completedKey: "embed_clip",
    totalKey: "posters",
    secPerItem: 0.033,
  },
  {
    job: "extract-faces",
    label: "얼굴 추출",
    group: "AI",
    desc: "[증분] 포스터에서 얼굴을 찾아 벡터로 변환",
    completedKey: "extract_faces",
    totalKey: "posters",
    secPerItem: 0.23,
  },
  {
    job: "cluster-faces",
    label: "얼굴 클러스터링",
    group: "AI",
    desc: "비슷한 얼굴을 묶어 배우 단위로 그룹화",
    estText: "~77초",
  },
  {
    job: "ocr-posters",
    label: "포스터 OCR",
    group: "AI",
    desc: "[증분] 포스터에 인쇄된 글자를 추출(OCR)",
    completedKey: "ocr_posters",
    totalKey: "posters",
    secPerItem: 1.4,
  },
  {
    job: "sync-payload",
    label: "페이로드 동기화",
    group: "메타",
    desc: "[증분] 분류·재생 가능 정보를 벡터 DB에 동기화",
    metaCount: "all",
    estText: "~수초",
  },
];

// 한 단계의 현재 상태를 jobs(파이프라인 steps + 개별 작업)에서 해석.
type StageStatus = "idle" | "running" | "done" | "failed" | "paused";
export function stageState(
  job: string,
  jobs: Record<string, JobInfo>,
): { status: StageStatus; info?: JobInfo | StepInfo } {
  const cands: { status: StageStatus; ts: number; info: JobInfo | StepInfo }[] = [];
  for (const pj of ["refresh", "rebuild"]) {
    const p = jobs[pj];
    const s = p?.steps?.find((x) => x.step === job);
    if (s) {
      const st = (s.status === "error" ? "failed" : s.status) as StageStatus;
      cands.push({ status: st, ts: s.started_at ?? p?.started_at ?? 0, info: s });
    }
  }
  const ij = jobs[job];
  if (ij) {
    const st = (ij.status === "error" ? "failed" : ij.status) as StageStatus;
    cands.push({ status: st, ts: ij.started_at ?? 0, info: ij });
  }
  if (cands.length === 0) return { status: "idle" };
  const running = cands.find((c) => c.status === "running");
  if (running) return { status: "running", info: running.info };
  cands.sort((a, b) => b.ts - a.ts);
  return { status: cands[0].status, info: cands[0].info };
}
