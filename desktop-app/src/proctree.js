// 结束一个进程连同它的整棵子进程树（桌面 App 退出时的兜底：接活程序自己没收拾干净 / 没回应时用，见 agenthost.js terminate）。
// 只用 Node 自带模块。和 agent/src/proctree.ts 同一个做法：
// - 先列出所有进程的 pid / 父 pid（Windows 还有创建时间），从根往下找出整棵树。父 pid 可能被复用：子进程比“父进程”早创建的不算
//   （所以 Windows 上不用 taskkill /T：它只看父 pid，实测碰到过顺着复用的 pid 挂上 199 个不相干进程）；
// - 要趁根进程还活着时列：Windows 没有进程组，根一死子进程就挂不到树上了；
// - Windows：taskkill /F 按名单结束；Mac / Linux：先 SIGTERM，等一会儿还活着的 SIGKILL。
'use strict';

const { execFile, spawnSync } = require('node:child_process');

function parseProcs(text) {
  const rows = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)(?:\s+(\d+))?\s*$/.exec(line);
    if (!m) continue;
    const born = m[3] != null ? Number(m[3]) : 0;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), ...(born ? { born } : {}) });
  }
  return rows;
}

/** root 的整棵树（含 root 自己，父在前）。父 pid 被复用的（子进程比父进程早创建）不算 */
function treeOf(rows, root) {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const kids = new Map();
  for (const r of rows) {
    if (r.pid === r.ppid) continue;
    if (!kids.has(r.ppid)) kids.set(r.ppid, []);
    kids.get(r.ppid).push(r);
  }
  const out = [root];
  const seen = new Set(out);
  for (let i = 0; i < out.length; i++) {
    const parent = byPid.get(out[i]);
    for (const c of kids.get(out[i]) || []) {
      if (seen.has(c.pid)) continue;
      if (parent && parent.born != null && c.born != null && c.born < parent.born) continue;
      seen.add(c.pid);
      out.push(c.pid);
    }
  }
  return out;
}

const WIN_LIST =
  'Get-CimInstance Win32_Process | ForEach-Object { $b = 0; if ($_.CreationDate) { $b = [long]($_.CreationDate.ToFileTimeUtc() / 10000) }; "$($_.ProcessId) $($_.ParentProcessId) $b" }';

/** 列出所有进程（失败返回空表） */
function listProcs() {
  const [cmd, args] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WIN_LIST]]
    : ['ps', ['-A', '-o', 'pid=', '-o', 'ppid=']];
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 10000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => resolve(err && !out ? [] : parseProcs(out)));
  });
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** 结束 pid 和它的整棵子进程树。返回结束了哪些 pid */
async function killTree(pid, { graceMs = 1500 } = {}) {
  if (!pid || pid === process.pid) return [];
  const list = treeOf(await listProcs(), pid).filter((p) => p !== process.pid);
  if (process.platform === 'win32') {
    for (let i = 0; i < list.length; i += 40) {
      spawnSync('taskkill.exe', ['/F', ...list.slice(i, i + 40).flatMap((p) => ['/PID', String(p)])], { windowsHide: true, stdio: 'ignore', timeout: 15000 });
    }
    return list;
  }
  for (const p of list) { try { process.kill(p, 'SIGTERM'); } catch {} }
  const until = Date.now() + graceMs;
  while (Date.now() < until && list.some(alive)) await new Promise((r) => setTimeout(r, 100));
  for (const p of list) { if (alive(p)) { try { process.kill(p, 'SIGKILL'); } catch {} } }
  return list;
}

module.exports = { killTree, treeOf, parseProcs, listProcs };
