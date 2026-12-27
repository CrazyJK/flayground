<#
============================================================
 flayAI - Flay server, production (FastAPI, no torch): Flay API + every web page
   Port     : https://flay.kamoru.jk (443)   (host/port/writable: flay-ai\config.yaml 'flay')
   Entrypoint: apps.flay.main   (cwd flay-ai, cert ../.cert)
   start    : yarn install + yarn build in flay-ai/apps/web (-> out), then the server
   Depends  : api(8000) for the /ai pages
   Log      : flay-ai\logs\flay.log  (build: flay-ai\logs\build.log)

 Usage:  bin\ai\flay.ps1 <start|stop|restart|status> [-SkipBuild]
   -SkipBuild : reuse the existing apps/web/out build
============================================================
#>
param([Parameter(Position = 0)][string]$Action, [switch]$SkipBuild)

. (Join-Path $PSScriptRoot '..\common.ps1')

Invoke-Flay -Action $Action -Title 'flay server' -Keys @('flay') -SkipBuild:$SkipBuild
