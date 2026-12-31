<#
.SYNOPSIS
  Flay 주간 백업 스크립트 — 인스턴스/아카이브 2개 zip 파일 생성

.DESCRIPTION
  flay-ai/config.yaml 의 flay.options 에서 백업 대상 경로를 읽어
  zip 으로 압축한 뒤(flay_backup_zip.py) iCloud 공유 폴더에 저장한다.

  - flay-instance.zip : 정보 DB(flay-info.db) + Info 폴더 + Storage/Stage/Cover의 이미지·자막 파일 (동영상 제외)
  - flay-archive.zip  : Archive 폴더 전체

  zip은 임시 폴더에 먼저 생성한 뒤 목적지로 이동한다.
  (iCloud가 작성 중인 미완성 파일을 동기화하는 것을 방지)

.PARAMETER DestDir
  백업 목적지 폴더 (기본: iCloud 공유 폴더)

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File flay-backup.ps1
#>
param(
  [string]$DestDir = 'C:\Users\namjk\iCloudDrive\Flay'
)

$ErrorActionPreference = 'Stop'

# ── 로그 설정: 스크립트 폴더 하위 logs/, 60일 지난 로그는 삭제 ──
$logDir = Join-Path $PSScriptRoot 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
$script:LogFile = Join-Path $logDir ('backup-{0}.log' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
Get-ChildItem $logDir -Filter 'backup-*.log' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-60) } | Remove-Item -Force

<#
  타임스탬프를 붙여 콘솔과 로그 파일에 동시에 기록한다.
  @param $msg [string] 기록할 메시지
#>
function Write-Log([string]$msg) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Write-Host $line
  Add-Content -Path $script:LogFile -Value $line -Encoding UTF8
}

<#
  바이트 크기를 KB/MB/GB 문자열로 변환한다.
  @param $size [long] 바이트 크기
  @return [string] 사람이 읽기 좋은 크기 문자열
#>
function Format-Size([long]$size) {
  if ($size -gt 1GB) { return '{0:N1} GB' -f ($size / 1GB) }
  if ($size -gt 1MB) { return '{0:N1} MB' -f ($size / 1MB) }
  return '{0:N1} KB' -f ($size / 1KB)
}

$startTime = Get-Date
Write-Log '[Backup] START'

try {
  if (-not (Test-Path $DestDir)) { New-Item -ItemType Directory -Path $DestDir | Out-Null }

  # 임시 작업 폴더 (zip 생성 후 목적지로 이동)
  $tempDir = Join-Path $env:TEMP 'flay-backup'
  if (Test-Path $tempDir) { Remove-Item $tempDir -Recurse -Force }
  New-Item -ItemType Directory -Path $tempDir | Out-Null

  # ── 압축 ──
  $flayAi = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'flay-ai'
  # 네이티브 stderr가 ErrorRecord로 승격되어 중단되지 않도록 EAP를 일시 완화
  $ErrorActionPreference = 'Continue'
  & (Join-Path $flayAi '.venv\Scripts\python.exe') -X utf8 (Join-Path $PSScriptRoot 'flay_backup_zip.py') $tempDir 2>&1 |
    ForEach-Object { Write-Log "  $_" }
  $exitCode = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($exitCode -ne 0) { throw "압축 실패 (종료 코드 $exitCode)" }

  # ── 목적지로 이동 ──
  foreach ($name in 'flay-instance.zip', 'flay-archive.zip') {
    $dest = Join-Path $DestDir $name
    Move-Item -Path (Join-Path $tempDir $name) -Destination $dest -Force
    Write-Log "[Backup] $name 완료 ($(Format-Size (Get-Item $dest).Length))"
  }

  # ── 정리 ──
  Remove-Item $tempDir -Recurse -Force
  $elapsed = (Get-Date) - $startTime
  Write-Log ('[Backup] END (소요 {0:hh\:mm\:ss})' -f $elapsed)
  exit 0
}
catch {
  Write-Log "[Backup] 오류: $($_.Exception.Message)"
  exit 1
}
