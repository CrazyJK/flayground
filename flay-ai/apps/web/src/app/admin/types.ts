// 관리자 화면의 여러 파일이 함께 쓰는 타입

export type QdrantCollection = {
  name: string;
  points_count: number;
  vectors_count: number;
  dim?: number | null;
  status: string;
  error?: string;
};

export type QdrantData = {
  available: boolean;
  collections: QdrantCollection[];
  error?: string;
};

export type SqliteTable = {
  name: string;
  count: number;
  note?: string;
};

export type SqliteData = {
  available: boolean;
  tables: SqliteTable[];
  recent_queries_24h: number;
  error?: string;
};

export type OllamaModel = {
  name: string;
  size: number;
  modified_at: string;
  parameter_size?: string | null;
  quantization?: string | null;
  family?: string | null;
  capabilities?: string[] | null;
  loaded: boolean;
  size_vram?: number | null;
  expires_at?: string | null;
  permanent?: boolean; // keep_alive=-1 영구 상주 여부
};

export type OllamaData = {
  available: boolean;
  models: OllamaModel[];
  running_count: number;
  error?: string;
};

// GPU 메모리를 쥔 것들(/api/admin 의 gpu) — vram 은 바이트, 못 읽으면 null
export type GpuData = {
  engine: { on: boolean; running: boolean; model: string | null; vram: number | null };
  api: { vram: number | null; models: { name: string; loaded: boolean }[] };
  processes: { pid: number; name: string; vram: number; role: string }[];
  error?: string;
};

export type IndexerTotals = {
  videos: number;
  posters: number;
  actresses: number;
  face_clusters: number;
  labeled_clusters: number;
  history: number;
  videos_fts: number;
};

export type IndexerData = {
  available: boolean;
  totals: IndexerTotals;
  completed: Record<string, number>;
  pending: Record<string, number>;
  error?: string;
};

export type StepInfo = {
  step: string;
  status: "pending" | "running" | "done" | "failed" | "error" | "paused";
  started_at?: number;
  finished_at?: number;
  returncode?: number;
  stdout?: string;
  stderr?: string;
};

export type JobInfo = {
  status: "running" | "done" | "failed" | "error" | "paused";
  pid?: number;
  started_at?: number;
  finished_at?: number;
  returncode?: number;
  stdout?: string;
  stderr?: string;
  error?: string;
  current?: number;
  paused_step?: number | null;
  steps?: StepInfo[];
};

export type Dashboard = {
  qdrant: QdrantData;
  sqlite: SqliteData;
  ollama: OllamaData;
  gpu?: GpuData;
  indexer: IndexerData;
  jobs: Record<string, JobInfo>;
};

export type SystemData = {
  available: boolean;
  cpu_percent?: number;
  cpu_count?: number;
  ram_percent?: number;
  ram_used?: number;
  ram_total?: number;
  gpu_available?: boolean;
  gpu_percent?: number;
  vram_used_mib?: number;
  vram_total_mib?: number;
  gpu_temp?: number;
  gpu_power_w?: number;
  gpu_power_limit_w?: number;
  gpu_name?: string;
};

// /monitor 는 system 만, /services 는 qdrant/ollama/gpu 만 채운다 — 둘을 합쳐 보관(부분 갱신).
export type MonitorData = {
  system?: SystemData;
  qdrant?: QdrantData;
  ollama?: OllamaData;
  gpu?: GpuData;
};

// 실시간 차트용 롤링 버퍼 (각 지표 최근 N초 %값)
export type MetricHistory = { cpu: number[]; ram: number[]; gpu: number[]; vram: number[] };
