// 开机自动启动：一个开关（托盘菜单和“本机”页共用），用 Electron 的登录项（app.setLoginItemSettings），Windows / Mac 都支持。
// 以前 git 方式接入的电脑靠单独的脚本开机自启：Windows 启动文件夹里的快捷方式（Errand Agent.lnk → agent/start-hidden.vbs → start.ps1），
// 也可能是计划任务；Mac 是手装的 launchd（~/Library/LaunchAgents/com.errand.*.plist）。开关打开时把它们迁过来，免得开机起两个：
// - 接活模式（App 自己跑接活程序：安装包版 agent，或 App 接管的源码版 git，见 gitagent.js）：旧的自启全部停用（快捷方式挪到备份目录、计划任务禁用、launchd 卸载并挪走），只留 App；
// - 只看网页模式（git 方式的接活程序在干活）：Windows 上把旧快捷方式 / 计划任务停用，改由 App 开机时替它启动 start-hidden.vbs
//   （start.ps1 有互斥锁，重复启动会直接退出）；Mac 的 launchd 不动（它还负责崩溃后拉起，比 App 可靠）。
// 只认真的 Awen 接活脚本：引用的 start.ps1 里要有 Awen 的互斥锁名 RemoteClaudeAgent，别的同名脚本不碰。
// 测试：ERRAND_FAKE_LOGIN_ITEM=1 不改系统登录项；ERRAND_STARTUP_DIR / ERRAND_LAUNCH_AGENTS_DIR 指到临时目录，ERRAND_SKIP_TASKS=1 不查计划任务。
//   假登录项模式下没指定这些目录时不做任何迁移（不碰真实的启动项）。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const MUTEX_MARK = 'RemoteClaudeAgent';

/** 字符串里引用的 Awen 接活脚本（start-hidden.vbs / start.ps1）路径 */
function scriptRef(text) {
  const m = /([A-Za-z]:\\[^"'\r\n]*?\\(?:start-hidden\.vbs|start\.ps1))/i.exec(String(text || ''));
  return m ? m[1] : null;
}

/** 这个脚本是不是 Awen 的接活脚本：同目录的 start.ps1 里有 Awen 的互斥锁名 */
function isAwenScript(file) {
  if (!file) return false;
  try {
    const ps1 = path.join(path.dirname(file), 'start.ps1');
    return fs.readFileSync(ps1, 'utf8').includes(MUTEX_MARK);
  } catch {
    return false;
  }
}

/** 开机时替 git 方式的接活程序启动用哪个文件：优先 start-hidden.vbs */
function starterOf(file) {
  const vbs = path.join(path.dirname(file), 'start-hidden.vbs');
  return fs.existsSync(vbs) ? vbs : path.join(path.dirname(file), 'start.ps1');
}

/** 从“启动项列表”里挑出 Awen 接活程序的旧自启（纯逻辑，方便测试） */
function pickLegacy(items) {
  const out = [];
  for (const it of items || []) {
    const ref = scriptRef(`${it.target || ''} ${it.args || ''}`);
    if (ref && isAwenScript(ref)) out.push({ ...it, script: ref, starter: starterOf(ref) });
  }
  return out;
}

const WIN_LIST = `
$ErrorActionPreference = 'SilentlyContinue'
$out = @()
$dir = $env:ERRAND_STARTUP_DIR
if (-not $dir) { $dir = [Environment]::GetFolderPath('Startup') }
$sh = New-Object -ComObject WScript.Shell
foreach ($f in (Get-ChildItem -LiteralPath $dir -File)) {
  $t = ''; $a = ''
  if ($f.Extension -eq '.lnk') { $s = $sh.CreateShortcut($f.FullName); $t = $s.TargetPath; $a = $s.Arguments }
  elseif (@('.vbs', '.cmd', '.bat', '.ps1') -contains $f.Extension.ToLower()) { $a = [IO.File]::ReadAllText($f.FullName) }
  else { continue }
  $out += [pscustomobject]@{ kind = 'startup'; path = $f.FullName; target = $t; args = $a }
}
if ($env:ERRAND_SKIP_TASKS -ne '1') {
  foreach ($k in (Get-ScheduledTask)) {
    if ([string]$k.State -eq 'Disabled') { continue }
    foreach ($x in $k.Actions) { $out += [pscustomobject]@{ kind = 'task'; path = $k.TaskPath + $k.TaskName; target = $x.Execute; args = $x.Arguments } }
  }
}
ConvertTo-Json -InputObject @($out) -Compress
`;

function create({ policy = () => ({}), app, readLocal, writeLocal, log = () => {}, userData }) {
  const fake = () => !policy().system || process.env.ERRAND_FAKE_LOGIN_ITEM === '1';
  const backupDir = () => path.join(userData(), 'autostart-backup');
  const launchDir = () => process.env.ERRAND_LAUNCH_AGENTS_DIR || path.join(os.homedir(), 'Library', 'LaunchAgents');
  /** 能不能动系统启动项：假登录项模式（测试）下只动测试指定的目录 */
  const mayTouch = () => !fake() || (IS_WIN && !!policy().startup &&
    policy().startup === process.env.ERRAND_STARTUP_DIR && process.env.ERRAND_SKIP_TASKS === '1');

  function enabled() {
    return fake() ? !!readLocal().fakeLoginItem : app.getLoginItemSettings(IS_WIN ? { args: ['--hidden'] } : undefined).openAtLogin;
  }

  function setLoginItem(on) {
    if (fake()) return writeLocal({ fakeLoginItem: !!on });
    // Windows 开机启动时带 --hidden、Mac 隐藏启动：只在托盘里待命，不弹窗口
    app.setLoginItemSettings(IS_WIN ? { openAtLogin: !!on, args: ['--hidden'] } : { openAtLogin: !!on, openAsHidden: true });
  }

  function listWin() {
    return new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WIN_LIST], { windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024, env: process.env }, (err, out) => {
        try {
          const v = JSON.parse(String(out || '').trim() || '[]');
          resolve(Array.isArray(v) ? v : [v]);
        } catch {
          if (err) log('autostart: 列启动项失败', err.message);
          resolve([]);
        }
      });
    });
  }

  function listMac() {
    try {
      return fs.readdirSync(launchDir()).filter((f) => /^com\.errand\..*\.plist$/.test(f)).map((f) => ({ kind: 'launchd', path: path.join(launchDir(), f) }));
    } catch {
      return [];
    }
  }

  /** 旧的 git 方式自启（还在生效的） */
  async function legacy() {
    if (!mayTouch()) return [];
    if (IS_WIN) return pickLegacy(await listWin());
    if (IS_MAC) return listMac();
    return [];
  }

  function moveToBackup(file) {
    fs.mkdirSync(backupDir(), { recursive: true });
    const dest = path.join(backupDir(), `${Date.now()}-${path.basename(file)}`);
    fs.renameSync(file, dest);
    return dest;
  }

  const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { windowsHide: true, timeout: 20_000 }, (err, _o, e) => resolve(err ? String(e || err.message).trim() : '')));

  /**
   * 开关打开后：把旧的自启迁过来。mode 是 App 的模式（agent / view）。
   * 返回 { moved: [...], left: [{ path, error }] }（left：没停掉的，例如要管理员权限的计划任务）
   */
  async function migrate(mode, { force = false } = {}) {
    const res = { moved: [], left: [] };
    // force：App 接管了 git 方式的接活程序（mode git），旧的隐藏自启不管开关开没开都要停掉，免得开机起两个
    if (!enabled() && !force) return res;
    const full = mode === 'agent' || mode === 'git';
    const items = await legacy();
    for (const it of items) {
      try {
        if (it.kind === 'launchd') {
          if (!full) continue; // 只看网页：git 方式的 Awen 电脑端靠 launchd 拉起、崩溃重启，不动
          const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
          if (!process.env.ERRAND_LAUNCH_AGENTS_DIR) await run('launchctl', ['bootout', `gui/${uid}`, it.path]);
          res.moved.push({ ...it, backup: moveToBackup(it.path) });
          continue;
        }
        if (!full) writeLocal({ gitStarter: it.starter }); // 只看网页：以后由 App 开机时替它启动
        if (it.kind === 'startup') res.moved.push({ ...it, backup: moveToBackup(it.path) });
        else if (it.kind === 'task') {
          const err = await run('schtasks.exe', ['/Change', '/TN', it.path, '/DISABLE']);
          if (err) res.left.push({ path: it.path, error: err });
          else res.moved.push({ ...it, disabled: true });
        }
      } catch (err) {
        res.left.push({ path: it.path, error: err.message });
      }
    }
    if (res.moved.length || res.left.length) {
      log('autostart: 迁移旧的开机自启', JSON.stringify(res));
      writeLocal({ autostartMigrated: { at: Date.now(), moved: res.moved.map((m) => ({ kind: m.kind, path: m.path, backup: m.backup })), left: res.left } });
    }
    return res;
  }

  /** 打开 / 关闭开关；打开时顺带迁移旧自启 */
  async function set(on, mode) {
    setLoginItem(!!on);
    return on ? migrate(mode) : { moved: [], left: [] };
  }

  /**
   * 只看网页模式、开机启动时：替 git 方式的接活程序启动（迁移时记下的 start-hidden.vbs）。
   * 通过资源管理器启动，不挂在 App 的进程树下（App 退出不影响它）；start.ps1 有互斥锁，已经在跑时会直接退出。
   */
  function launchGitAgent(mode) {
    if (fake()) return false;
    const st = readLocal();
    if (mode !== 'view' || !st.gitStarter || !IS_WIN || !enabled()) return false;
    if (!fs.existsSync(st.gitStarter)) return false;
    const vbs = /\.vbs$/i.test(st.gitStarter);
    const [cmd, args] = vbs
      ? ['explorer.exe', [st.gitStarter]]
      : ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-WindowStyle', 'Hidden', '-File', st.gitStarter]];
    try {
      spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      log('autostart: 已替 git 方式的 Awen 电脑端启动', st.gitStarter);
      return true;
    } catch (err) {
      log('autostart: 启动 git 方式的 Awen 电脑端失败', err.message);
      return false;
    }
  }

  return { enabled, set, migrate, legacy, launchGitAgent };
}

module.exports = { create, pickLegacy, scriptRef, isAwenScript };
