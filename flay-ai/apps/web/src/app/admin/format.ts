// 관리자 화면 공용 표시 함수

export function fmtBytes(bytes: number | null | undefined): string {
  if (!bytes) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

export function fmtNum(n: number): string {
  return n.toLocaleString("ko-KR");
}

// 측정/실시간 수행시간을 초 단위까지 사람이 읽기 좋게 포맷
export function fmtElapsed(sec: number): string {
  sec = Math.max(0, Math.floor(sec));
  if (sec < 60) return `${sec}초`;
  if (sec < 3600) return `${Math.floor(sec / 60)}분 ${sec % 60}초`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${h}시간 ${m}분`;
}

// 단계/작업의 수행시간 라벨 — 실행중=실시간, 완료=측정값, 미실행=저장값(localStorage).
export function timeLabel(
  info: { status?: string; started_at?: number; finished_at?: number } | undefined,
  savedSec: number | undefined,
  nowMs: number,
): string {
  if (info?.status === "running" && info.started_at) {
    return `⏱ ${fmtElapsed(nowMs / 1000 - info.started_at)} 수행중`;
  }
  if (info?.started_at && info?.finished_at) {
    return `⏱ ${fmtElapsed(info.finished_at - info.started_at)}`;
  }
  if (savedSec != null) return `⏱ ${fmtElapsed(savedSec)}`;
  return "";
}

export function elapsed(startTs: number): string {
  const sec = Math.round(Date.now() / 1000 - startTs);
  if (sec < 60) return `${sec}초 전`;
  if (sec < 3600) return `${Math.floor(sec / 60)}분 전`;
  return `${Math.floor(sec / 3600)}시간 전`;
}
