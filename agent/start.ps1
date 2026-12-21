$ErrorActionPreference = 'Stop'
# 测试用：ERRAND_LOOP_MUTEX 换互斥名（和正在跑的电脑端互不影响），ERRAND_LOOP_MAX_RUNS 跑够几次就退出，ERRAND_LOOP_SLEEP_S 改重启间隔
$taskMutexName = if ($env:ERRAND_LOOP_MUTEX) { $env:ERRAND_LOOP_MUTEX } else { 'Local\RemoteClaudeAgent' }
$taskMutex = [Threading.Mutex]::new($false, $taskMutexName)
# 上一个持有者（桌面 App、被结束的旧循环）没释放就没了：WaitOne 抛 AbandonedMutexException，其实已经拿到了
$taskGot = $false
try { $taskGot = $taskMutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $taskGot = $true }
if (-not $taskGot) { exit 0 }
try {
    Set-Location -LiteralPath $PSScriptRoot
    $taskState = Join-Path $PSScriptRoot '.local'
    New-Item -ItemType Directory -Path $taskState -Force | Out-Null
    $taskNode = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    if (-not (Test-Path -LiteralPath $taskNode)) {
        $taskNode = (Get-Command node.exe -ErrorAction Stop).Source
    }
    $taskNpm = $env:ERRAND_NPM
    if (-not $taskNpm) {
        $taskNpm = Join-Path (Split-Path -Parent $taskNode) 'npm.cmd'
        if (-not (Test-Path -LiteralPath $taskNpm)) { $taskNpm = 'npm.cmd' }
    }
    $taskCli = Join-Path $PSScriptRoot 'node_modules\tsx\dist\cli.mjs'
    # 告诉 agent：它由新版循环管着（一键更新时依赖变了，退出前写标记文件，这里在重启前 npm ci）
    $env:ERRAND_LOOP = '2'
    $taskMarker = Join-Path $taskState 'npm-ci-pending'
    $taskOut = Join-Path $taskState 'agent.log'
    $taskErr = Join-Path $taskState 'agent-error.log'
    $taskHistory = Join-Path $taskState 'agent-history.log'
    $taskExits = Join-Path $taskState 'agent-exits.log'
    $taskSleep = 5
    if ($env:ERRAND_LOOP_SLEEP_S) { $taskSleep = [int]$env:ERRAND_LOOP_SLEEP_S }
    $taskMaxRuns = 0
    if ($env:ERRAND_LOOP_MAX_RUNS) { $taskMaxRuns = [int]$env:ERRAND_LOOP_MAX_RUNS }
    # 连续 npm ci 失败的次数：到 3 次就不再每圈都装（避免死循环），改成 30 分钟后再试一次（网络恢复后能自己好）
    $taskCiFails = 0
    $taskCiNextAt = [DateTime]::MinValue
    $taskCrashStreak = 0
    $taskRuns = 0

    # 文件超过 maxBytes 就改名成 .1（只留一份旧的），避免无限增长
    function Step-Rotate([string]$file, [long]$maxBytes) {
        if ((Test-Path -LiteralPath $file) -and ((Get-Item -LiteralPath $file).Length -gt $maxBytes)) {
            Move-Item -LiteralPath $file -Destination ($file + '.1') -Force
        }
    }
    # 按字节追加（agent 的日志是 UTF-8，PowerShell 5 的 Get-Content / Add-Content 会按系统编码转乱）
    function Add-Bytes([string]$file, [byte[]]$bytes) {
        $fs = [IO.File]::Open($file, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::Read)
        try { $fs.Write($bytes, 0, $bytes.Length) } finally { $fs.Dispose() }
    }
    function Add-Line([string]$file, [string]$line) {
        Add-Bytes $file ([Text.Encoding]::UTF8.GetBytes($line + "`r`n"))
    }
    function Read-Text([string]$file) {
        if (-not (Test-Path -LiteralPath $file)) { return '' }
        try { return [IO.File]::ReadAllText($file, [Text.Encoding]::UTF8) } catch { return '' }
    }
    # 这次运行的日志（agent.log / agent-error.log 下次启动会被覆盖）追加进 agent-history.log，超过 5MB 轮转
    function Save-RunLog([string]$header) {
        Step-Rotate $taskHistory 5MB
        Add-Line $taskHistory $header
        foreach ($f in @($taskOut, $taskErr)) {
            if (Test-Path -LiteralPath $f) {
                try { Add-Bytes $taskHistory ([IO.File]::ReadAllBytes($f)) } catch {}
            }
        }
    }
    # npm ci：成功删标记；失败时按 update-from 退回更新前的版本再装一次（原有逻辑）
    function Invoke-NpmCi([string]$why) {
        $taskLog = Join-Path $taskState 'npm-ci.log'
        Step-Rotate $taskLog 1MB
        # 和下面 npm 的输出用同一种写法（*>> 的编码），不混编码
        ('=== ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' npm ci (' + $why + ')') *>> $taskLog
        # npm / git 往 stderr 写东西（警告）时，Windows PowerShell 5 在 Stop 下会当成错误中断整个脚本：这一段用 Continue，看退出码
        $ErrorActionPreference = 'Continue'
        & $taskNpm ci --no-audit --no-fund *>> $taskLog
        $ok = ($LASTEXITCODE -eq 0)
        if (-not $ok) {
            # 新版本的依赖装不上：按 update-from 退回更新前的版本，再装一次旧的依赖
            $taskFrom = Join-Path $taskState 'update-from'
            $taskPrev = $null
            try { $taskPrev = (Get-Content -LiteralPath $taskFrom -Raw | ConvertFrom-Json) } catch { $taskPrev = $null }
            if ($taskPrev -and ($taskPrev.from -match '^[0-9a-f]{40}$')) {
                Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
                & git reset -q --keep $taskPrev.from *>> $taskLog
                $taskReset = $LASTEXITCODE
                Pop-Location
                if ($taskReset -eq 0) {
                    # reason 用英文代号（这个文件没有 BOM，PowerShell 5 按系统编码读，字符串里不放中文）；agent 读到后换成中文
                    @{ from = $taskPrev.from; to = $taskPrev.to; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); reason = 'npm_ci' } | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $taskState 'update-reverted') -Encoding ASCII
                    Remove-Item -LiteralPath $taskFrom -Force -ErrorAction SilentlyContinue
                    & $taskNpm ci --no-audit --no-fund *>> $taskLog
                    $ok = ($LASTEXITCODE -eq 0)
                }
            }
        }
        $ErrorActionPreference = 'Stop'
        Add-Line $taskExits ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' npm-ci why=' + $why + ' ok=' + $ok)
        return $ok
    }

    while ($true) {
        # 依赖目录被删（连 tsx 都没了）：不用等崩溃，直接要求重装
        if (-not (Test-Path -LiteralPath $taskCli) -and -not (Test-Path -LiteralPath $taskMarker)) {
            Set-Content -LiteralPath $taskMarker -Value 'tsx-missing' -Encoding ASCII
        }
        if ((Test-Path -LiteralPath $taskMarker) -and ((Get-Date) -ge $taskCiNextAt)) {
            # agent 已经退出，node_modules 里的文件不再被占用，可以重装依赖
            $why = 'marker'
            try { $why = ([string](Get-Content -LiteralPath $taskMarker -Raw)).Trim() } catch {}
            if (Invoke-NpmCi $why) {
                Remove-Item -LiteralPath $taskMarker -Force -ErrorAction SilentlyContinue
                $taskCiFails = 0
                $taskCiNextAt = [DateTime]::MinValue
            } else {
                # 没装好标记留着：连续失败 3 次后改成 30 分钟后再试
                $taskCiFails++
                if ($taskCiFails -ge 3) { $taskCiNextAt = (Get-Date).AddMinutes(30) }
            }
        }
        $taskStart = Get-Date
        $taskProcess = Start-Process -FilePath $taskNode -ArgumentList @('"' + $taskCli + '"', 'src/index.ts') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput $taskOut -RedirectStandardError $taskErr -PassThru
        # 先取一下 Handle：不然进程退出后 ExitCode 读出来是空的（PowerShell 5 的 Start-Process 的老问题）
        $null = $taskProcess.Handle
        $taskProcess.Id | Set-Content -LiteralPath (Join-Path $taskState 'agent.pid')
        $taskProcess.WaitForExit()
        $taskEnd = Get-Date
        $taskCode = $taskProcess.ExitCode
        $taskSecs = [int]($taskEnd - $taskStart).TotalSeconds
        $taskRuns++

        # 缺包崩溃（依赖被删、没装全）：放 npm ci 标记，下一圈启动前装回来
        $taskErrText = Read-Text $taskErr
        $taskMissing = ($taskCode -ne 0) -and (($taskErrText -match 'Cannot find package') -or (($taskErrText -match 'ERR_MODULE_NOT_FOUND|Cannot find module') -and ($taskErrText -match 'node_modules')))
        if ($taskMissing -and -not (Test-Path -LiteralPath $taskMarker)) {
            Set-Content -LiteralPath $taskMarker -Value 'missing-package' -Encoding ASCII
        }

        $taskLine = $taskEnd.ToString('yyyy-MM-dd HH:mm:ss') + ' exit pid=' + $taskProcess.Id + ' code=' + $taskCode + ' ran=' + $taskSecs + 's started=' + $taskStart.ToString('HH:mm:ss')
        if ($taskMissing) { $taskLine += ' missing-package' }
        Step-Rotate $taskExits 1MB
        Add-Line $taskExits $taskLine
        Save-RunLog ('===== ' + $taskLine)

        # 桌面 App 接管了接活（agent 收到 handover-request 后写这个文件再退出，见 agent/src/handover.ts）：不再重启
        $taskHanded = Join-Path $taskState 'handed-over'
        if (Test-Path -LiteralPath $taskHanded) {
            Remove-Item -LiteralPath $taskHanded -Force -ErrorAction SilentlyContinue
            Add-Line $taskExits ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' handed-over: desktop app takes over, loop stops')
            break
        }
        if ($taskMaxRuns -gt 0 -and $taskRuns -ge $taskMaxRuns) { break }
        # 起来不到 30 秒就退出算崩溃：连续崩溃时间隔逐渐拉长（最多 60 秒），日志不会被刷爆
        if ($taskSecs -lt 30) { $taskCrashStreak++ } else { $taskCrashStreak = 0 }
        $taskWait = [Math]::Min(60, $taskSleep * [Math]::Max(1, $taskCrashStreak))
        Start-Sleep -Seconds $taskWait
    }
} finally {
    $taskMutex.ReleaseMutex()
    $taskMutex.Dispose()
}
