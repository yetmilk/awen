# 把 Awen 数据目录（默认 C:\Users\<你>\.errand：worktree、logs、secrets…）迁到别的盘。
# 用法（在 agent 目录下，用 Windows PowerShell 跑）：
#   1. 预检（只读，随时可以跑）：
#        powershell -ExecutionPolicy Bypass -File scripts\move-data-dir.ps1 -Target D:\path\to\.awen
#   2. 停掉电脑端（见 docs/move-data-dir.md）后正式迁移：复制 → 修 git worktree 指向 → 复制 Claude 会话记录 → 写 config.json 的 dataDir → 校验
#        powershell -ExecutionPolicy Bypass -File scripts\move-data-dir.ps1 -Target D:\path\to\.awen -Apply
#   3. 电脑端在新位置跑通、工人能接着干之后，再删旧目录：
#        powershell -ExecutionPolicy Bypass -File scripts\move-data-dir.ps1 -Target D:\path\to\.awen -Cleanup
#   出问题想退回旧位置（旧目录还没删时）：
#        powershell -ExecutionPolicy Bypass -File scripts\move-data-dir.ps1 -Target D:\path\to\.awen -Rollback
# 旧目录在 -Cleanup 之前一直原样保留；脚本不会结束任何进程。
param(
    [Parameter(Mandatory = $true)][string]$Target,
    [string]$Source = (Join-Path $env:USERPROFILE '.errand'),
    # 默认 agent\config.json（在下面算：Windows PowerShell 5.1 里 param 默认值拿不到 $PSScriptRoot）
    [string]$Config = '',
    [switch]$Apply,
    [switch]$Cleanup,
    [switch]$Rollback,
    # 电脑端还在跑也照样复制（不建议：正在写的文件可能复制不全）
    [switch]$Force,
    # 目标盘至少再留多少 GB
    [int]$MarginGB = 5
)
# 不用 Stop：PowerShell 5 下 git / robocopy 往 stderr 写一行就会被当成异常中断；出错靠退出码判断、显式 throw
$ErrorActionPreference = 'Continue'
if (-not $Config) { $Config = Join-Path (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)) 'config.json' }
$Source = [IO.Path]::GetFullPath($Source).TrimEnd('\')
$Target = [IO.Path]::GetFullPath($Target).TrimEnd('\')
if ($Source -ieq $Target) { throw '源目录和目标目录相同' }
if ($Target.StartsWith($Source + '\', [StringComparison]::OrdinalIgnoreCase)) { throw '目标目录不能在源目录里面' }

function Write-Step([string]$s) { Write-Host ''; Write-Host "== $s" -ForegroundColor Cyan }
function Get-DirBytes([string]$p) {
    if (-not (Test-Path -LiteralPath $p)) { return [int64]0 }
    $o = robocopy $p "$env:TEMP\__awen_nonexist" /L /E /NJH /BYTES /NFL /NDL /NC /NP /R:0 /W:0 /XJ /MT:16
    $line = $o | Where-Object { $_ -match '^\s*(Bytes|字节)\s*:' } | Select-Object -First 1
    if ($line -and $line -match ':\s*(\d+)') { return [int64]$Matches[1] }
    return [int64]0
}
function Format-GB([int64]$b) { '{0:N1}GB' -f ($b / 1GB) }
# Claude Code 按工作目录存会话记录：~/.claude/projects/<路径里非字母数字都换成 ->
function ConvertTo-ClaudeKey([string]$p) { $p -replace '[^a-zA-Z0-9]', '-' }
function Get-ClaudeDirs {
    $dirs = @()
    if ($env:CLAUDE_CONFIG_DIR) { $dirs += $env:CLAUDE_CONFIG_DIR }
    $dirs += (Join-Path $env:USERPROFILE '.claude')
    $extra = Join-Path $env:USERPROFILE '.claude-errand'
    if (Test-Path -LiteralPath $extra) { $dirs += (Get-ChildItem -LiteralPath $extra -Directory | ForEach-Object { $_.FullName }) }
    $dirs | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'projects') } | Select-Object -Unique
}
function Read-Projects {
    if (-not (Test-Path -LiteralPath $Config)) { return @() }
    $json = node -e "const c=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8').replace(/^\uFEFF/,''));console.log(JSON.stringify((c.projects||[]).map(p=>({id:p.id||'',path:p.path}))))" $Config
    if ($LASTEXITCODE -ne 0) { throw "读不了 $Config" }
    return @($json | ConvertFrom-Json)
}
function Set-DataDir([string]$dir) {
    # 用 node 改 JSON（PowerShell 5 的 ConvertTo-Json 会把格式和中文弄乱）；dir 为空就删掉 dataDir
    node -e "const fs=require('fs'),f=process.argv[1],d=process.argv[2];const c=JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));if(d)c.dataDir=d;else delete c.dataDir;fs.writeFileSync(f+'.tmp',JSON.stringify(c,null,2));fs.renameSync(f+'.tmp',f)" $Config $dir
    if ($LASTEXITCODE -ne 0) { throw "写不了 $Config" }
}
# 源目录里的 junction / 符号链接（robocopy 用 /XJ 不跟进去，迁完要在新位置照原样重建）
function Get-Links([string]$root) {
    if (-not (Test-Path -LiteralPath $root)) { return @() }
    $out = cmd /c "dir /AL /S /B `"$root`"" 2>$null
    $all = @($out | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | ForEach-Object {
        $i = Get-Item -LiteralPath $_ -Force
        [pscustomobject]@{ Path = $i.FullName.TrimEnd('\'); Type = $i.LinkType; Target = @($i.Target)[0] }
    })
    # 链接里面（顺着链接列出来的）的链接不算：重建外层链接就有了，再建会写进链接目标里
    @($all | Where-Object { $p = $_.Path; -not ($all | Where-Object { $p.StartsWith($_.Path + '\', [StringComparison]::OrdinalIgnoreCase) }) })
}
function Get-AgentProcs {
    @(Get-CimInstance Win32_Process | Where-Object {
        $_.CommandLine -and (
            ($_.CommandLine -match 'agent[\\/]start\.ps1') -or
            ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'src[\\/]index\.ts') -or
            ($_.CommandLine.IndexOf($Source, [StringComparison]::OrdinalIgnoreCase) -ge 0))
    } | Select-Object ProcessId, Name, @{ n = 'Cmd'; e = { $_.CommandLine.Substring(0, [Math]::Min(140, $_.CommandLine.Length)) } })
}
function Get-Worktrees([string]$root) {
    $wt = Join-Path $root 'wt'
    if (-not (Test-Path -LiteralPath $wt)) { return @() }
    @(Get-ChildItem -LiteralPath $wt -Directory | ForEach-Object { $proj = $_.Name; Get-ChildItem -LiteralPath $_.FullName -Directory | ForEach-Object { [pscustomobject]@{ Project = $proj; Name = $_.Name; Path = $_.FullName } } })
}

# ---------------- 预检（每次都跑） ----------------
Write-Step "源：$Source  →  目标：$Target"
$srcBytes = Get-DirBytes $Source
$drive = [IO.Path]::GetPathRoot($Target)
$free = (Get-PSDrive -Name $drive.Substring(0, 1)).Free
Write-Host ("源目录大小 {0}；目标盘 {1} 剩余 {2}" -f (Format-GB $srcBytes), $drive, (Format-GB $free))
$need = $srcBytes + [int64]$MarginGB * 1GB
if (Test-Path -LiteralPath $Target) { $need -= (Get-DirBytes $Target) }
$spaceOk = $free -ge $need
if (-not $spaceOk) { Write-Host ("目标盘空间不够：至少还要 {0}（含 {1}GB 余量）" -f (Format-GB ($need - $free)), $MarginGB) -ForegroundColor Red }

$wts = @(Get-Worktrees $Source)
Write-Step "worktree（$($wts.Count) 个）"
foreach ($w in $wts) {
    $dirty = (git -C $w.Path status --porcelain 2>$null | Measure-Object).Count
    $branch = git -C $w.Path rev-parse --abbrev-ref HEAD 2>$null
    Write-Host ("  {0}\{1}  分支 {2}  未提交 {3} 个文件" -f $w.Project, $w.Name, $branch, $dirty)
}
$links = @(Get-Links $Source)
if ($links.Count) {
    Write-Step "源目录里的链接（迁移后在新位置照原样重建，不复制目标里的内容）"
    $links | ForEach-Object { Write-Host ("  {0} -> {1}" -f $_.Path, $_.Target) }
}
$procs = @(Get-AgentProcs)
if ($procs.Count) {
    Write-Step '还在跑的电脑端 / 工人相关进程（迁移前要先停掉）'
    $procs | Format-Table -AutoSize | Out-String -Width 220 | Write-Host
}
$claudeDirs = @(Get-ClaudeDirs)
$oldKey = ConvertTo-ClaudeKey $Source
$newKey = ConvertTo-ClaudeKey $Target
$sessionDirs = @(foreach ($c in $claudeDirs) { Get-ChildItem -LiteralPath (Join-Path $c 'projects') -Directory | Where-Object { $_.Name.StartsWith($oldKey + '-', [StringComparison]::OrdinalIgnoreCase) } })
Write-Host ''
Write-Host ("Claude 会话记录目录：{0} 个（{1}… 复制成 {2}…，工人迁移后能接着原会话）" -f $sessionDirs.Count, $oldKey, $newKey)

if (-not ($Apply -or $Cleanup -or $Rollback)) {
    Write-Host ''
    Write-Host '只做了预检，没有改动任何东西。停掉电脑端后加 -Apply 正式迁移。' -ForegroundColor Yellow
    exit 0
}

# ---------------- 迁移 ----------------
if ($Apply) {
    if (-not $spaceOk) { throw '目标盘空间不够，没有迁移' }
    if ($procs.Count -and -not $Force) { throw '电脑端 / 工人还在跑，先停掉再迁移（或加 -Force）' }
    if (-not (Test-Path -LiteralPath $Source)) { throw "源目录不存在：$Source" }

    Write-Step '1/5 复制（robocopy，不跟进 junction）'
    $log = Join-Path $env:TEMP ('errand-move-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
    robocopy $Source $Target /E /COPY:DAT /DCOPY:DAT /XJ /R:2 /W:2 /MT:16 /NP /NFL /NDL /UNILOG:$log | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy 失败（退出码 $LASTEXITCODE），看日志 $log；旧目录没动" }
    # 逐个文件对一遍（在 git worktree repair 改写 .git 文件之前对）：列出来的都是“还要复制”的；新位置多出来的（EXTRA / 额外）不算
    $diff = robocopy $Source $Target /L /E /XJ /NJH /NJS /NDL /NP /FP /R:0 /W:0 | Where-Object { $_ -match '\S' }
    $missing = @($diff | Where-Object { $_ -notmatch 'EXTRA|额外' })
    if ($missing.Count) {
        Write-Host "新位置和旧位置有 $($missing.Count) 个文件不一致，例如：" -ForegroundColor Red
        $missing | Select-Object -First 5 | Write-Host
        throw "复制不完整（日志 $log）。还没改任何配置，旧目录照常能用；查明原因（多半是文件被占用）后重跑 -Apply"
    }
    Write-Host "复制完成，文件逐个核对一致（日志 $log）"

    Write-Step '2/5 重建链接'
    foreach ($l in $links) {
        $np = $Target + $l.Path.Substring($Source.Length)
        if (Test-Path -LiteralPath $np) { continue }
        # 指向源目录里面的链接改指到新位置，指向外面的照原样
        $t = $l.Target
        if ($t -and $t.StartsWith($Source + '\', [StringComparison]::OrdinalIgnoreCase)) { $t = $Target + $t.Substring($Source.Length) }
        $type = if ($l.Type -eq 'Junction') { 'Junction' } else { 'SymbolicLink' }
        New-Item -ItemType $type -Path $np -Target $t | Out-Null
        Write-Host "  $np -> $t"
    }

    Write-Step '3/5 修 git worktree 指向（git worktree repair）'
    $projects = @(Read-Projects)
    $newWts = @(Get-Worktrees $Target)
    foreach ($p in $projects) {
        if (-not $p.path -or -not (Test-Path -LiteralPath (Join-Path $p.path '.git'))) { continue }
        $mine = @($newWts | Where-Object { $_.Project -eq ($p.id -replace '[^\w.-]+', '_') } | ForEach-Object { $_.Path })
        if (-not $mine.Count) { continue }
        # repair 会往 stderr 打 “repair: gitdir incorrect …”，是正常的修复记录
        $o = git -C $p.path worktree repair @mine 2>&1
        $o | ForEach-Object { Write-Host "    $_" }
        Write-Host ("  {0}：{1} 个 worktree 已指到新位置" -f $p.id, $mine.Count)
    }

    Write-Step '4/5 复制 Claude 会话记录'
    foreach ($d in $sessionDirs) {
        $dst = Join-Path $d.Parent.FullName ($newKey + $d.Name.Substring($oldKey.Length))
        robocopy $d.FullName $dst /E /COPY:DAT /R:1 /W:1 /NP /NFL /NDL /NJH /NJS | Out-Null
        if ($LASTEXITCODE -ge 8) { Write-Host "  复制失败：$($d.FullName)" -ForegroundColor Red }
    }
    Write-Host "  $($sessionDirs.Count) 个目录已复制（旧的保留）"

    Write-Step '5/5 写 config.json 的 dataDir 并校验'
    Set-DataDir $Target
    Write-Host "  $Config：dataDir = $Target"
    $bad = 0
    foreach ($w in $newWts) {
        git -C $w.Path status --porcelain 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) { $bad++; Write-Host "  git 打不开：$($w.Path)" -ForegroundColor Red }
    }
    if ($bad) { Write-Host '校验没通过：先别删旧目录。可以 -Rollback 退回旧位置。' -ForegroundColor Red; exit 1 }
    # 校验通过的标记：-Cleanup 只在看到它时才删旧目录
    Set-Content -LiteralPath (Join-Path $Target '.moved-from') -Value $Source -Encoding UTF8
    Write-Host ''
    Write-Host '迁移完成，校验通过。现在可以重启电脑端；确认工人能接着干后再跑 -Cleanup 删旧目录。' -ForegroundColor Green
    exit 0
}

if ($Rollback) {
    if (-not (Test-Path -LiteralPath $Source)) { throw "旧目录已经不在了：$Source，没法退回" }
    if ($procs.Count -and -not $Force) { throw '电脑端还在跑，先停掉再退回' }
    Set-DataDir ''
    Remove-Item -LiteralPath (Join-Path $Target '.moved-from') -Force -ErrorAction SilentlyContinue
    foreach ($p in Read-Projects) {
        if (-not $p.path -or -not (Test-Path -LiteralPath (Join-Path $p.path '.git'))) { continue }
        $mine = @(Get-Worktrees $Source | Where-Object { $_.Project -eq ($p.id -replace '[^\w.-]+', '_') } | ForEach-Object { $_.Path })
        if ($mine.Count) { git -C $p.path worktree repair @mine }
    }
    Write-Host "已退回：config.json 去掉了 dataDir，worktree 指回 $Source。新位置 $Target 没删，确认后可以手动删。" -ForegroundColor Green
    exit 0
}

if ($Cleanup) {
    $cur = node -e "const c=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8').replace(/^\uFEFF/,''));console.log(c.dataDir||'')" $Config
    if (-not $cur -or ([IO.Path]::GetFullPath($cur).TrimEnd('\') -ine $Target)) { throw "config.json 的 dataDir 不是 $Target，不删旧目录" }
    if (-not (Test-Path -LiteralPath (Join-Path $Target '.moved-from'))) { throw "没有找到 -Apply 校验通过的标记（$Target\.moved-from），不删旧目录" }
    $stillOld = @(Get-AgentProcs | Where-Object { $_.Cmd.IndexOf($Source, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
    if ($stillOld.Count) { throw '还有进程在用旧目录，不删' }
    # 先只拆链接本身（不进到目标里删东西），再删整个目录
    foreach ($l in (Get-Links $Source | Sort-Object { $_.Path.Length } -Descending)) { cmd /c "rmdir `"$($l.Path)`"" | Out-Null }
    cmd /c "rmdir /s /q `"$Source`""
    if (Test-Path -LiteralPath $Source) { Write-Host "有文件删不掉（可能被占用）：$Source，过会儿再跑一次 -Cleanup" -ForegroundColor Yellow; exit 1 }
    Write-Host "旧目录已删：$Source" -ForegroundColor Green
    Write-Host "旧的 Claude 会话记录目录（$oldKey-*）还在，很小，留着不碍事。"
}
