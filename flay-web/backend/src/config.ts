import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * 백엔드 프로젝트 루트(flay-web/backend). 개발(src/config.ts)·운영(dist/index.js 로 번들) 모두
 * 이 파일이 루트 바로 아래 한 단계라 `..` 로 같은 곳을 가리킨다. 하위 폴더 모듈(services/* 등)은
 * 번들 뒤 __dirname 이 dist 로 바뀌어 상대 깊이가 틀어지므로, 루트 기준 경로는 이 상수를 쓴다.
 */
export const BACKEND_ROOT = path.resolve(__dirname, '..');

/** 백업 설정 */
export interface BackupConfig {
  instanceJarFilename: string;
  archiveJarFilename: string;
  instanceCsvFilename: string;
  archiveCsvFilename: string;
  /** 백업 PowerShell 스크립트 경로 (bin/backup/flay-backup.ps1) */
  scriptPath: string;
}

/** 점수 가중치 설정 */
export interface ScoreConfig {
  rankPoint: number;
  playPoint: number;
  subtitlesPoint: number;
  favoritePoint: number;
  likePoint: number;
}

/** Flay 관련 설정 (GroundProperties 대응) */
export interface FlayConfig {
  archivePath: string;
  storagePath: string;
  stagePaths: string[];
  coverPath: string;
  queuePath: string;
  candidatePath: string;
  subtitlesPath: string;
  infoPath: string;
  todayisPaths: string[];
  imagePaths: string[];
  backupPath: string;
  attachPath: string;

  playerApp: string;
  editorApp: string;
  paintApp: string;

  recyclebin: string;
  recyclebinUse: boolean;
  deleteLowerScore: boolean;
  storageLimit: number;

  score: ScoreConfig;
  backup: BackupConfig;

  automaticallyCertificatedIp: string[];
  useTorProxy: boolean;
  jsoupTimeout: number;
}

/** Web Push VAPID 설정 */
export interface WebPushConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/** 크롤링(수집) 대상 사이트 설정 */
export interface CrawlingConfig {
  /** 사이트 도메인(상대 href 를 절대 URL 로 바꾸는 기준) */
  domain: string;
  /** 목록 페이지 경로. 뒤에 페이지 번호를 붙인다 */
  listPath: string;
}

/** 서버 설정 */
export interface ServerConfig {
  port: number;
  http2: boolean;
}

/** 전체 설정 */
export interface AppConfig {
  server: ServerConfig;
  flay: FlayConfig;
  crawling: CrawlingConfig;
  webPush: WebPushConfig;
}

/**
 * JSON 설정 파일을 로드하여 AppConfig를 반환한다.
 * config/default.json을 기본으로, 환경별 파일이 있으면 병합한다.
 */
function loadConfig(): AppConfig {
  const configDir = path.resolve(__dirname, '..', 'config');
  const defaultPath = path.join(configDir, 'default.json');

  if (!fs.existsSync(defaultPath)) {
    throw new Error(`설정 파일을 찾을 수 없습니다: ${defaultPath}`);
  }

  const defaultConfig = JSON.parse(fs.readFileSync(defaultPath, 'utf-8'));

  // 환경별 설정 파일 병합 (예: config/home.json)
  const env = process.env.GROUND_ENV;
  if (env) {
    const envPath = path.join(configDir, `${env}.json`);
    if (fs.existsSync(envPath)) {
      const envConfig = JSON.parse(fs.readFileSync(envPath, 'utf-8'));
      return deepMerge(defaultConfig, envConfig) as AppConfig;
    }
  }

  return defaultConfig as AppConfig;
}

/**
 * 깊은 병합. source의 값이 target을 덮어쓴다.
 */
function deepMerge(target: Record<string, any>, source: Record<string, any>): Record<string, any> {
  const result = { ...target };
  for (const key of Object.keys(source)) {
    if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
      result[key] = deepMerge(result[key] || {}, source[key]);
    } else {
      result[key] = source[key];
    }
  }
  return result;
}

/** 앱 전역 설정 인스턴스 */
export const config: AppConfig = loadConfig();
