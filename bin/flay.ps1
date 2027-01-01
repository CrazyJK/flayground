<#
============================================================
 Flay-Ground - control every component at once (PRODUCTION mode)
   qdrant : flay-ai vector DB   (6333, docker)
   ollama : local LLM           (11434)
   api    : flay-ai FastAPI     (8000)  uvicorn, no --reload
   flay   : flay-ai Flay server (443)   yarn build -> apps/web/out, python -m apps.flay.main
 (dev mode: bin\dev.ps1, .vscode/launch.json or the Claude in-app procedure - not this script)

   start   : qdrant -> ollama -> api -> flay (skips ports already LISTENING)
   stop    : reverse order
   restart : stop -> 3s -> start
   status  : port LISTEN state + health code of every component

 Every process runs as a background job of THIS terminal (no new windows);
 stdout goes to  flay-ai\logs\{ollama,api,flay}.log; build output to <same dir>\build.log.

 Usage:  bin\flay.ps1 <start|stop|restart|status> [-SkipBuild | -AutoBuild]
   -SkipBuild : start flay from the existing build output without rebuilding
   -AutoBuild : rebuild only the ones whose sources changed since their last build
   (from cmd.exe: powershell -NoProfile -File bin\flay.ps1 start)
============================================================
#>
param([Parameter(Position = 0)][string]$Action, [switch]$SkipBuild, [switch]$AutoBuild)

. (Join-Path $PSScriptRoot 'common.ps1')

Invoke-Flay -Action $Action -Title 'Flay-Ground' -Keys @('qdrant', 'ollama', 'api', 'flay') -SkipBuild:$SkipBuild -AutoBuild:$AutoBuild
