<#
============================================================
 Flay-Ground Monitor - Docker-Desktop-like window over the PRODUCTION scripts
   backend : this script = local HTTP server (http://localhost:7777, loopback only)
             /             bin\monitor\index.html (dark UI: cards, table, logs view)
             /api/status   JSON: system cpu/ram/gpu/disks + one row per component
                           (state, pid, health code, cpu % and ram of the process
                           tree, uptime) - gathered every 3s in a worker runspace
             /api/action   ?key=<component|all>&action=start|stop|restart&skip=0|1|auto
                           (skip=1 -> -SkipBuild; skip=auto, key=all only -> -AutoBuild)
                           -> runs the matching bin\*.ps1 in a HIDDEN console; its
                           output goes to bin\monitor\logs\<id>.log and /api/status
                           lists the task (elapsed, last line, exit code)
             /api/log      ?key=<component>  -> last 300 lines of its log file
                           ?task=<id>        -> a control task's output
   window  : Edge (or Chrome) --app window without browser chrome; closing it
             leaves the monitor in the tray. Tray menu: Open / Exit.

   The monitor re-launches itself through WMI (so it is not a child of whatever
   started it - a terminal, or the Claude desktop app whose update kills its tree)
   and then with no console (Start-Hidden, CREATE_NO_WINDOW); everything it starts
   also runs without a console (FLAY_DETACH=1 -> Start-Background uses Start-Hidden).
   No terminal window ever appears and the processes survive when the launcher or
   this monitor closes. Stop kills the LISTENING pid tree.

   On launch every component is started, rebuilding only the ones whose sources
   changed since their last build (flay.ps1 start -AutoBuild, shown as a task in
   the UI; components already up are skipped) unless -NoAutoStart is given.

   Usage:  powershell -NoProfile -WindowStyle Hidden -File bin\monitor.ps1 [-NoAutoStart]
   ASCII only. Windows PowerShell 5.1 (no ??, no ternary, no &&).
============================================================
#>
param([switch]$NoAutoStart, [switch]$Launcher, [switch]$Detached)

. (Join-Path $PSScriptRoot 'common.ps1')

# Three stages so the monitor ends up with no console AND outside the caller's process tree:
#   stage 0 (how you run it)  -> WMI Win32_Process.Create starts stage 1. WMI creates the process from the
#                                WMI provider host, so it is NOT a descendant of the caller (a terminal job,
#                                or the Claude desktop app, whose update/exit kills its whole tree).
#   stage 1 (-Launcher, hidden) -> Start-Hidden (CREATE_NO_WINDOW) starts stage 2 and exits right away.
#                                -WindowStyle Hidden alone is not enough: with Windows Terminal as the
#                                default terminal it shows an empty tab that would host the monitor.
#   stage 2 (-Detached)         -> the monitor itself.
$flags = ''
if ($NoAutoStart) { $flags = ' -NoAutoStart' }
if (-not $Detached -and -not $Launcher) {
    $cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" -Launcher{1}' -f $PSCommandPath, $flags
    try {
        $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }   # SW_HIDE
        $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; CurrentDirectory = $Root; ProcessStartupInformation = $startup }
        if ($r.ReturnValue -ne 0) { throw "Win32_Process.Create returned $($r.ReturnValue)" }
    } catch {
        # no WMI: fall back to a plain hidden child (still works, just stays inside the caller's tree)
        Start-Hidden -File 'powershell.exe' -Arguments ('-NoProfile -ExecutionPolicy Bypass -File "{0}" -Detached{1}' -f $PSCommandPath, $flags) -Dir $Root | Out-Null
    }
    exit
}
if ($Launcher) {
    Start-Hidden -File 'powershell.exe' -Arguments ('-NoProfile -ExecutionPolicy Bypass -File "{0}" -Detached{1}' -f $PSCommandPath, $flags) -Dir $Root | Out-Null
    exit
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$script:Port    = 7777
$script:Url     = "http://localhost:$Port/"
$script:Keys    = @('mcp', 'web', 'qdrant', 'ollama', 'api', 'flay')
$script:Scripts = @{ mcp = 'web\mcp.ps1'; web = 'web\web.ps1'; qdrant = 'ai\qdrant.ps1'
                     ollama = 'ai\ollama.ps1'; api = 'ai\api.ps1'; flay = 'ai\flay.ps1'; all = 'flay.ps1' }
$env:FLAY_DETACH = '1'             # inherited by the control scripts started from the http runspace

# shared state between the runspaces
#  Sys   : @{ cpu; cores; ramUsed; ramTotal (GB); gpu = $null | @{ util; used; total (GB) }; disks = @(@{ name; free; total (GB) }) }
#  Snap  : key -> @{ Pid; Health; Cpu (percent); Ram (bytes); Up (seconds) }
#  Seq   : incremented after every worker pass; Error : last worker exception text
$script:Shared = [hashtable]::Synchronized(@{ Stop = $false; Seq = 0; Sys = $null; Snap = $null; Error = ''; Listener = $null })

function New-Worker {
    <# run $Script in its own runspace with the shared variables set; returns @{ Ps; Handle } #>
    param([scriptblock]$Script)
    $rs = [runspacefactory]::CreateRunspace()
    $rs.Open()
    foreach ($v in 'Shared', 'Keys', 'Scripts', 'Port') { $rs.SessionStateProxy.SetVariable($v, (Get-Variable $v -ValueOnly)) }
    $rs.SessionStateProxy.SetVariable('BinDir', $PSScriptRoot)
    $ps = [powershell]::Create()
    $ps.Runspace = $rs
    [void]$ps.AddScript($Script)
    return @{ Ps = $ps; Handle = $ps.BeginInvoke(); Runspace = $rs }
}

# ---- worker 1: data gathering every 3s ----------------------------------

$collector = New-Worker {
    . (Join-Path $BinDir 'common.ps1')
    $cores  = [int]$env:NUMBER_OF_PROCESSORS
    $hasGpu = [bool](Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue)
    $cpuCounter = New-Object Diagnostics.PerformanceCounter('Processor', '% Processor Time', '_Total')
    [void]$cpuCounter.NextValue()                      # first sample is always 0
    $prevCpu = @{}                                     # pid -> total processor ms at the previous pass
    $prevAll = @{}                                     # same for every process (top CPU consumer)
    $prevAt  = Get-Date
    # CPU name / base clock once (Win32_Processor takes ~1s); effective clock = base * '% Processor Performance'
    $cpuName = ''; $cpuBase = 0
    try {
        $cpuInfo = Get-CimInstance Win32_Processor -Property Name, MaxClockSpeed | Select-Object -First 1
        $cpuName = ("$($cpuInfo.Name)" -replace '\(R\)|\(TM\)|\s*CPU\s*|\s*@.*$', '' -replace '^\d+th Gen\s+', '').Trim()
        $cpuBase = [int]$cpuInfo.MaxClockSpeed
    } catch { }
    $perfCounter = New-Object Diagnostics.PerformanceCounter('Processor Information', '% Processor Performance', '_Total')
    try { [void]$perfCounter.NextValue() } catch { $perfCounter = $null }

    while (-not $Shared.Stop) {
        try {
            # -- system
            $os = Get-CimInstance Win32_OperatingSystem -Property TotalVisibleMemorySize, FreePhysicalMemory, TotalVirtualMemorySize, FreeVirtualMemory
            $clock = 0
            if ($perfCounter -and $cpuBase) { try { $clock = [int]($cpuBase * $perfCounter.NextValue() / 100) } catch { } }
            $sys = @{ cpu = [int]$cpuCounter.NextValue(); cores = $cores; cpuName = $cpuName; cpuClock = $clock
                      ramUsed = ($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) / 1MB; ramTotal = $os.TotalVisibleMemorySize / 1MB
                      # commit charge (RAM + page file) - the limit that actually bites when it fills up
                      commitUsed = ($os.TotalVirtualMemorySize - $os.FreeVirtualMemory) / 1MB; commitTotal = $os.TotalVirtualMemorySize / 1MB
                      topCpu = $null; topMem = $null; gpu = $null; disks = @() }
            if ($hasGpu) {
                # util/memory + temperature(C), power draw/limit(W), fan(%), SM clock/max(MHz), name
                $g = (& nvidia-smi.exe --query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit,fan.speed,clocks.sm,clocks.max.sm,name --format=csv,noheader,nounits 2>$null) -split ','
                if ($g.Count -ge 10) {
                    $num = { param($s) $v = 0.0; if ([double]::TryParse("$s".Trim(), [ref]$v)) { $v } else { 0 } }   # '[N/A]' -> 0
                    $sys.gpu = @{ util = [int](& $num $g[0]); used = (& $num $g[1]) / 1024; total = (& $num $g[2]) / 1024
                                  temp = [int](& $num $g[3]); power = (& $num $g[4]); powerMax = (& $num $g[5]); fan = [int](& $num $g[6])
                                  clock = [int](& $num $g[7]); clockMax = [int](& $num $g[8]); name = "$($g[9])".Trim() }
                }
                # LLMs currently loaded by Ollama (GET /api/ps) - short names without the namespace ('huihui_ai/')
                $sys.llm = @()
                try {
                    $ps = Invoke-RestMethod 'http://127.0.0.1:11434/api/ps' -TimeoutSec 2   # 127.0.0.1: 'localhost' resolves to ::1 first and stalls
                    $sys.llm = @($ps.models | ForEach-Object { ("$($_.name)" -split '/')[-1] })
                } catch { }
            }
            $sys.disks = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' -and $_.IsReady } |
                ForEach-Object { @{ name = $_.Name.TrimEnd('\'); free = $_.AvailableFreeSpace / 1GB; total = $_.TotalSize / 1GB } })
            $Shared.Sys = $sys

            # -- one pass over ports, processes and the parent/child map
            $now = Get-Date
            $elapsed = ($now - $prevAt).TotalMilliseconds
            $prevAt = $now
            $listen = @{}                                  # port -> owning pid
            foreach ($t in Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue) { if (-not $listen.ContainsKey([int]$t.LocalPort)) { $listen[[int]$t.LocalPort] = [int]$t.OwningProcess } }
            $procs = @{}
            foreach ($p in Get-Process) { $procs[[int]$p.Id] = $p }
            # top consumers across all processes (CPU: delta since the previous pass; memory: working set),
            # skipping kernel pseudo-processes
            $curAll = @{}; $topCpuMs = 0.0; $topCpuName = ''; $topMemBytes = 0; $topMemName = ''
            foreach ($p in $procs.Values) {
                if ($p.ProcessName -in 'Idle', 'System', 'Memory Compression', 'Registry', 'Secure System') { continue }
                try { $t = $p.TotalProcessorTime.TotalMilliseconds } catch { continue }
                $curAll[[int]$p.Id] = $t
                if ($prevAll.ContainsKey([int]$p.Id)) { $d = $t - $prevAll[[int]$p.Id]; if ($d -gt $topCpuMs) { $topCpuMs = $d; $topCpuName = $p.ProcessName } }
                if ($p.WorkingSet64 -gt $topMemBytes) { $topMemBytes = $p.WorkingSet64; $topMemName = $p.ProcessName }
            }
            $prevAll = $curAll
            if ($topCpuName -and $elapsed -gt 0) { $sys.topCpu = @{ name = $topCpuName; pct = [Math]::Round($topCpuMs / $elapsed / $cores * 100, 1) } }
            if ($topMemName) { $sys.topMem = @{ name = $topMemName; bytes = $topMemBytes } }
            $Shared.Sys = $sys
            $kids = @{}                                    # parent pid -> child pids
            $parentOf = @{}; $cmdOf = @{}                  # pid -> parent pid / command line (mode detection)
            foreach ($w in Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CommandLine) {
                $pp = [int]$w.ParentProcessId
                if (-not $kids.ContainsKey($pp)) { $kids[$pp] = New-Object Collections.ArrayList }
                [void]$kids[$pp].Add([int]$w.ProcessId)
                $parentOf[[int]$w.ProcessId] = $pp; $cmdOf[[int]$w.ProcessId] = "$($w.CommandLine)"
            }

            # -- per component
            $cur = @{}
            $snap = @{}
            foreach ($k in $Keys) {
                $c = $Components[$k]
                $owner = $listen[[int]$c.Port]
                $row = @{ Pid = $owner; Health = ''; Cpu = $null; Ram = $null; Up = $null; Mode = '' }
                if ($owner) {
                    if ($c.Health) { $row.Health = Test-Health $c.Health }
                    if ($c.Kind -eq 'docker') { $row.Mode = 'docker' }
                    else {
                        # mode from the ancestor command lines (up to 6 hops):
                        #   prod = started by bin\*.ps1  -> an ancestor cmd.exe redirects to the component log ('> "...\<log>"')
                        #   dev  = tsx watch / webpack / flay server with --reload in the chain; api has the same uvicorn line in both modes,
                        #          so a non-script api counts as dev; anything else (ollama tray, manual) = ext
                        $dev = $false; $prod = $false; $p = $owner; $hops = 0
                        $logLeaf = ''; if ($c.Log) { $logLeaf = Split-Path -Leaf $c.Log }
                        while ($p -and $hops -lt 6 -and $cmdOf.ContainsKey($p)) {
                            $cl = $cmdOf[$p]
                            if ($cl -match 'tsx watch|webpack|apps\.flay\.main --reload') { $dev = $true }
                            if ($logLeaf -and $cl -like "*> *$logLeaf*") { $prod = $true }
                            $p = $parentOf[$p]; $hops++
                        }
                        if ($dev) { $row.Mode = 'dev' } elseif ($prod) { $row.Mode = 'prod' } elseif ($k -eq 'api') { $row.Mode = 'dev' } else { $row.Mode = 'ext' }
                    }
                    if ($c.Kind -ne 'docker') {            # docker owner is the Docker backend - not measured
                        # process tree: owner + descendants (ollama -> runner, next.js workers)
                        $tree = New-Object Collections.ArrayList
                        [void]$tree.Add($owner)
                        $i = 0
                        while ($i -lt $tree.Count) { if ($kids.ContainsKey($tree[$i])) { $tree.AddRange($kids[$tree[$i]]) }; $i++ }
                        $ram = 0; $ms = 0
                        foreach ($id in $tree) {
                            $p = $procs[$id]
                            if (-not $p) { continue }
                            $ram += $p.WorkingSet64
                            try { $t = $p.TotalProcessorTime.TotalMilliseconds } catch { continue }
                            $cur[$id] = $t
                            if ($prevCpu.ContainsKey($id)) { $ms += $t - $prevCpu[$id] }
                        }
                        $row.Ram = $ram
                        if ($elapsed -gt 0) { $row.Cpu = [Math]::Round($ms / $elapsed / $cores * 100, 1) }
                        try { $row.Up = [int]($now - $procs[$owner].StartTime).TotalSeconds } catch { }
                    }
                }
                $snap[$k] = $row
            }
            $prevCpu = $cur
            $Shared.Snap = $snap
            $Shared.Error = ''
        } catch {
            $Shared.Error = $_.Exception.Message
        }
        $Shared.Seq++
        [GC]::Collect()                                    # drop the CIM/process objects of this pass right away
        Start-Sleep -Seconds 3
    }
}

# ---- worker 2: http server ------------------------------------------------

$server = New-Worker {
    . (Join-Path $BinDir 'common.ps1')
    $html = Join-Path $BinDir 'monitor\index.html'

    function Send-Bytes {
        param($Res, [byte[]]$Bytes, [string]$Type, [int]$Code = 200)
        $Res.StatusCode = $Code; $Res.ContentType = $Type; $Res.ContentLength64 = $Bytes.Length
        $Res.OutputStream.Write($Bytes, 0, $Bytes.Length); $Res.Close()
    }
    function Send-Text { param($Res, [string]$Text, [string]$Type = 'text/plain; charset=utf-8', [int]$Code = 200)
        Send-Bytes $Res ([Text.Encoding]::UTF8.GetBytes($Text)) $Type $Code }

    # control tasks: bin\<script> <action> runs hidden, console output -> bin\monitor\logs\<id>.log
    $logDir = Join-Path $BinDir 'monitor\logs'
    if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
    Get-ChildItem $logDir -Filter '*.log' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-7) } | Remove-Item -ErrorAction SilentlyContinue
    $tasks = New-Object Collections.ArrayList          # newest first: @{ id; key; action; started; ended; log; proc }

    function Start-Task {
        <# start bin\<script> <action> [$Flag: -SkipBuild | -AutoBuild] in a hidden console with stdout+stderr -> log; remembers it in $tasks #>
        param([string]$Key, [string]$Action, [string]$Flag)
        $id = '{0}-{1}-{2}' -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $Key, $Action
        $log = Join-Path $logDir "$id.log"
        $line = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" {1}' -f (Join-Path $BinDir $Scripts[$Key]), $Action
        if ($Flag) { $line += " $Flag" }
        $p = Start-Hidden -File $env:ComSpec -Arguments ('/c {0} > "{1}" 2>&1' -f $line, $log) -Dir $Root
        $tasks.Insert(0, @{ id = $id; key = $Key; action = $Action; started = Get-Date; ended = $null; log = $log; proc = $p })
        if ($tasks.Count -gt 20) { $tasks.RemoveRange(20, $tasks.Count - 20) }
    }

    function Read-TaskLog {
        <# log text with the in-place updates collapsed: every line keeps only what follows its last CR; -Last -> last non-empty line #>
        param([string]$Path, [switch]$Last)
        if (-not (Test-Path $Path)) { return '' }
        $fs = [IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')
        try { $raw = (New-Object IO.StreamReader($fs, [Text.Encoding]::Default)).ReadToEnd() } finally { $fs.Close() }
        $lines = foreach ($l in $raw -split "`n") { $seg = $l -split "`r"; $seg[$seg.Count - 1].TrimEnd() }
        if ($Last) { $nonEmpty = @($lines | Where-Object { $_.Trim() }); if ($nonEmpty.Count) { return $nonEmpty[$nonEmpty.Count - 1].Trim() }; return '' }
        return $lines -join "`n"
    }

    function Read-LogTail {
        <# last $Lines lines of a log being written by another process: strict UTF-8 first (node logs), CP949 (Default) when that fails #>
        param([string]$Path, [int]$Lines = 300)
        $fs = [IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')
        try {
            $take = [Math]::Min($fs.Length, 512KB)
            $fs.Seek(-$take, 'End') | Out-Null
            $bytes = New-Object byte[] $take
            $n = $fs.Read($bytes, 0, $take)
        } finally { $fs.Close() }
        $start = 0
        if ($take -lt $fs.Length) { while ($start -lt $n -and ($bytes[$start] -band 0xC0) -eq 0x80) { $start++ } }   # skip a cut UTF-8 sequence
        try { $text = (New-Object Text.UTF8Encoding($false, $true)).GetString($bytes, $start, $n - $start) }
        catch { $text = [Text.Encoding]::Default.GetString($bytes, $start, $n - $start) }
        $all = $text.TrimEnd("`r", "`n") -split "`r?`n"
        if ($all.Count -gt $Lines) { $all = $all[($all.Count - $Lines)..($all.Count - 1)] }
        return $all -join "`n"
    }

    function Get-TaskList {
        <# task summaries for /api/status (newest first) #>
        foreach ($t in $tasks) {
            $p = $t.proc
            if (-not $t.ended -and $p.HasExited) { $t.ended = $p.ExitTime }
            $end = $t.ended; if (-not $end) { $end = Get-Date }
            $exit = $null; if ($t.ended) { $exit = $p.ExitCode }
            @{ id = $t.id; key = $t.key; action = $t.action; started = $t.started.ToString('HH:mm:ss')
               elapsed = [int]($end - $t.started).TotalSeconds; done = [bool]$t.ended; exit = $exit; last = (Read-TaskLog $t.log -Last) }
        }
    }

    $listener = New-Object Net.HttpListener
    $listener.Prefixes.Add("http://localhost:$Port/")
    $listener.Start()
    $Shared.Listener = $listener                       # main thread stops it on exit -> GetContext throws -> loop ends
    while (-not $Shared.Stop) {
        try { $ctx = $listener.GetContext() } catch { break }
        $req = $ctx.Request; $res = $ctx.Response
        try {
            $q = $req.QueryString
            switch ($req.Url.AbsolutePath) {
                '/' { Send-Bytes $res ([IO.File]::ReadAllBytes($html)) 'text/html; charset=utf-8' }
                '/favicon.ico' { Send-Bytes $res ([IO.File]::ReadAllBytes((Join-Path $BinDir 'flay.ico'))) 'image/x-icon' }
                '/api/status' {
                    $snap = $Shared.Snap
                    $rows = foreach ($k in $Keys) {
                        $c = $Components[$k]
                        $r = @{}; if ($snap) { $r = $snap[$k] }
                        # ollama: the tray app owns the process, its log file only holds old failed 'ollama serve' attempts -> no log tab
                        @{ key = $k; label = $c.Label; port = $c.Port; url = $c.Url; hasLog = ([bool]$c.Log -and $k -ne 'ollama'); kind = "$($c.Kind)"
                           pid = $r.Pid; health = $r.Health; cpu = $r.Cpu; ram = $r.Ram; up = $r.Up; mode = "$($r.Mode)" }
                    }
                    $body = @{ seq = $Shared.Seq; error = $Shared.Error; sys = $Shared.Sys; rows = @($rows); tasks = @(Get-TaskList) } | ConvertTo-Json -Depth 5 -Compress
                    Send-Text $res $body 'application/json; charset=utf-8'
                }
                '/api/action' {
                    $key = "$($q['key'])"; $action = "$($q['action'])"
                    if (-not $Scripts.ContainsKey($key) -or $action -notmatch '^(start|stop|restart)$') { Send-Text $res 'bad request' 'text/plain' 400; break }
                    # -SkipBuild exists only on flay.ps1 and the scripts of components with Build steps, -AutoBuild only on flay.ps1
                    $flag = ''
                    if ($q['skip'] -eq '1' -and ($key -eq 'all' -or $Components[$key].Build)) { $flag = '-SkipBuild' }
                    if ($q['skip'] -eq 'auto' -and $key -eq 'all') { $flag = '-AutoBuild' }
                    Start-Task $key $action $flag
                    Send-Text $res '{"ok":true}' 'application/json'
                }
                '/api/log' {
                    if ($q['task']) {                      # control task output (collapsed)
                        $t = $tasks | Where-Object { $_.id -eq "$($q['task'])" } | Select-Object -First 1
                        if (-not $t) { Send-Text $res 'no task' 'text/plain' 404; break }
                        Send-Text $res (Read-TaskLog $t.log); break
                    }
                    $c = $Components["$($q['key'])"]
                    if (-not $c -or -not $c.Log) { Send-Text $res 'no log' 'text/plain' 404; break }
                    $text = ''
                    if (Test-Path $c.Log) { $text = Read-LogTail $c.Log }
                    Send-Text $res $text
                }
                default { Send-Text $res 'not found' 'text/plain' 404 }
            }
        } catch {
            try { Send-Text $res $_.Exception.Message 'text/plain' 500 } catch { }
        }
    }
}

# ---- window (browser app mode) + tray ----------------------------------

function Open-Window {
    <# open the UI as an Edge/Chrome --app window (no browser chrome); default browser as a fallback #>
    foreach ($exe in 'msedge.exe', 'chrome.exe') {
        $p = (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$exe" -ErrorAction SilentlyContinue).'(default)'
        if ($p -and (Test-Path $p)) { Start-Process -FilePath $p -ArgumentList "--app=$Url", '--window-size=1000,680'; return }
    }
    Start-Process $Url
}

# wait for the listener (up to 5s), then open the window
$sw = [Diagnostics.Stopwatch]::StartNew()
while (-not $Shared.Listener -and $sw.Elapsed.TotalSeconds -lt 5 -and -not $server.Handle.IsCompleted) { Start-Sleep -Milliseconds 100 }
if ($server.Handle.IsCompleted) {                      # listener failed (port in use?) -> show the error and quit
    try { $server.Ps.EndInvoke($server.Handle) } catch { [Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Flay-Ground Monitor') }
    $Shared.Stop = $true; $collector.Ps.Stop(); exit 1
}
if (-not $NoAutoStart) {                               # bring everything up, building only what changed; shows as a task in the UI
    try { Invoke-RestMethod "${Url}api/action?key=all&action=start&skip=auto" -Method Post | Out-Null } catch { }
}
Open-Window

$icon = New-Object Drawing.Icon (Join-Path $PSScriptRoot 'flay.ico')
$tray = New-Object Windows.Forms.NotifyIcon
$tray.Icon = $icon; $tray.Text = "Flay-Ground Monitor - $Url"; $tray.Visible = $true
$menu = New-Object Windows.Forms.ContextMenu
[void]$menu.MenuItems.Add('Open', { Open-Window })
[void]$menu.MenuItems.Add('Exit', { [Windows.Forms.Application]::Exit() })
$tray.ContextMenu = $menu
$tray.Add_DoubleClick({ Open-Window })

[void][Windows.Forms.Application]::Run((New-Object Windows.Forms.ApplicationContext))

# ---- shutdown -----------------------------------------------------------
$tray.Visible = $false; $tray.Dispose()
$Shared.Stop = $true
if ($Shared.Listener) { $Shared.Listener.Stop(); $Shared.Listener.Close() }
foreach ($w in $collector, $server) { $w.Ps.Stop(); $w.Ps.Dispose(); $w.Runspace.Close() }
