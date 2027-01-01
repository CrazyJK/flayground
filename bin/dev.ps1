<#
============================================================
 Flay-Ground - restart everything in DEV mode
   api  : flay-ai FastAPI    (8000)  no auto reload - run this script again after editing it
   flay : flay-ai Flay server (443)  --reload, serves the screens of web
   web  : next dev           (3000)  hot reload
   qdrant / ollama are started only when they are down, never restarted.

   Stops the three servers however they were started (production scripts, VS Code,
   Claude in-app, an earlier run of this script), then opens one minimized window
   per server. The log is in that window; close the window to stop the server.
   The windows do not depend on the terminal that ran this script.

 Usage:  bin\dev.ps1
============================================================
#>

. (Join-Path $PSScriptRoot 'common.ps1')

# Match: command lines of the server and its launchers. Killing only the LISTENING pid is not
#        enough: the --reload parent would stay and start the server again on the next save.
# One console per server: the reloader stops its child with Ctrl+C, which reaches every
# process that shares the console.
$servers = [ordered]@{
    api  = @{ Port = 8000; Cmd = $Components.api.Cmd; Dir = $FlayAi; Timeout = 180
              Match = 'uvicorn"?\s+apps\.api\.main:app'
              Health = $Components.api.Health }
    flay = @{ Port = 443; Cmd = $Components.flay.Cmd + ' --reload'; Dir = $FlayAi; Timeout = 90
              Match = '-m\s+apps\.flay\.main'
              Health = 'https://flay.kamoru.jk/api/v1/health' }
    web  = @{ Port = 3000; Cmd = 'yarn dev'; Dir = (Join-Path $FlayAi 'apps\web'); Timeout = 90
              Match = 'title flay-dev-web|next"?\s+dev\s+-H ai\.kamoru\.jk|flay-ai\\apps\\web\\node_modules\\next\\dist\\server\\lib\\start-server'
              Health = 'https://ai.kamoru.jk:3000/' }
}

$sw = [Diagnostics.Stopwatch]::StartNew()
$ok = $true
Write-Host '=== Flay-Ground dev restart ===' -ForegroundColor White

# ---- stop ----
foreach ($name in $servers.Keys) {
    $s = $servers[$name]
    $owner = Get-ListenPid $s.Port
    $targets = @(Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='node.exe' OR Name='cmd.exe'" |
        Where-Object { $_.CommandLine -match $s.Match } | ForEach-Object { $_.ProcessId })
    # the reload child has a generic command line, and survives when its parent is already gone
    if ($owner) {
        $targets += $owner
        $targets += @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$owner" | ForEach-Object { $_.ProcessId })
    }
    foreach ($id in $targets) {
        if (Get-Process -Id $id -ErrorAction SilentlyContinue) { taskkill /F /T /PID $id 2>&1 | Out-Null }
    }
    $wait = [Diagnostics.Stopwatch]::StartNew()
    while ((Get-ListenPid $s.Port) -and $wait.Elapsed.TotalSeconds -lt 15) { Start-Sleep -Milliseconds 300 }
    $left = Get-ListenPid $s.Port
    if ($left) { Write-Line $name $s.Port 'FAIL' Red "port still open (pid $left)"; exit 1 }
    if ($targets) { Write-Line $name $s.Port 'STOP' Magenta 'stopped' }
}

# ---- start ----
foreach ($key in 'qdrant', 'ollama') {
    if (-not (Start-Component -Key $key)) { $ok = $false }
}
foreach ($name in $servers.Keys) {
    $s = $servers[$name]
    # on failure the window stays open so the error can be read
    Start-Process -FilePath $env:ComSpec -ArgumentList '/c', ('"title flay-dev-{0}& {1} || pause"' -f $name, $s.Cmd) -WorkingDirectory $s.Dir -WindowStyle Minimized
}

# ---- wait ----
foreach ($name in $servers.Keys) {
    $s = $servers[$name]
    while (-not (Get-ListenPid $s.Port) -and $sw.Elapsed.TotalSeconds -lt $s.Timeout) {
        Write-Line $name $s.Port '....' Cyan ("waiting {0}s" -f [int]$sw.Elapsed.TotalSeconds) -NoNewline
        Start-Sleep -Milliseconds 500
    }
    $owner = Get-ListenPid $s.Port
    if (-not $owner) {
        Write-Line $name $s.Port 'FAIL' Red "not listening - see the window 'flay-dev-$name'"
        $ok = $false
        continue
    }
    $detail = "pid {0,-6}" -f $owner
    $code = Test-Health $s.Health
    if ($code) { $detail += " health $code" }
    Write-Line $name $s.Port ' OK ' Green $detail
}

$color = 'Green'; if (-not $ok) { $color = 'Red' }
Write-Host ("=== done ({0:N1}s) - https://flay.kamoru.jk ===" -f $sw.Elapsed.TotalSeconds) -ForegroundColor $color
if (-not $ok) { exit 1 }
