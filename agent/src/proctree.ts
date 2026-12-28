// 结束本进程开出来的整棵进程树（Claude Code 工人、它开的 shell / npm / 开发服务器、终端、ffmpeg……），电脑端彻底退出时用（见 shutdown.ts）。
// 只按父子关系从本进程往下找，不碰别的进程。
// - Windows：Get-CimInstance 列出所有进程的 pid / 父 pid / 创建时间（父 pid 可能被复用，子进程必须比父进程晚创建才算），
//   再用 taskkill /F 按名单结束（不用 /T：它不核对创建时间）。Windows 没有进程组，父进程一死子进程就找不到了，所以要在杀之前先把整棵树列出来。
// - Mac / Linux：ps 列出 pid / 父 pid，先 SIGTERM，等一会儿还活着的 SIGKILL（名单是开头列好的，中途被改挂到 init 下的也照杀）。
import { execFile, spawnSync } from 'node:child_process';

export interface ProcRow {
  pid: number;
  ppid: number;
  /** 创建时间（毫秒，可比较即可）；拿不到时为 undefined */
  born?: number;
}

/** 解析“pid ppid [创建时间]”每行一个的输出 */
export function parseProcs(text: string): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)(?:\s+(\d+))?\s*$/.exec(line);
    if (!m) continue;
    const born = m[3] != null ? Number(m[3]) : undefined;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), ...(born ? { born } : {}) });
  }
  return rows;
}

/** root 的所有后代（不含 root），父在前子在后。父 pid 被复用的（子进程比“父进程”早创建）不算 */
export function descendants(rows: ProcRow[], root: number): number[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const kids = new Map<number, ProcRow[]>();
  for (const r of rows) {
    if (r.pid === r.ppid) continue;
    const list = kids.get(r.ppid) ?? [];
    list.push(r);
    kids.set(r.ppid, list);
  }
  const out: number[] = [];
  const seen = new Set<number>([root]);
  const queue = [root];
  while (queue.length) {
    const p = queue.shift()!;
    const parent = byPid.get(p);
    for (const c of kids.get(p) ?? []) {
      if (seen.has(c.pid)) continue;
      if (parent?.born != null && c.born != null && c.born < parent.born) continue; // 父 pid 是被复用的
      seen.add(c.pid);
      out.push(c.pid);
      queue.push(c.pid);
    }
  }
  return out;
}

/** 以前记下的那些进程（可能已经退出）和它们后来开的，现在还在跑的有哪些。pid 换了主人的不算 */
export function leftovers(known: ProcRow[], now: ProcRow[]): number[] {
  const out = new Set<number>();
  for (const k of known) {
    const cur = now.find((x) => x.pid === k.pid);
    if (cur && cur.born !== k.born) continue;
    if (cur) out.add(cur.pid);
    for (const pid of descendants(cur ? now : [...now, k], k.pid)) out.add(pid);
  }
  return [...out];
}

const WIN_LIST =
  'Get-CimInstance Win32_Process | ForEach-Object { $b = 0; if ($_.CreationDate) { $b = [long]($_.CreationDate.ToFileTimeUtc() / 10000) }; "$($_.ProcessId) $($_.ParentProcessId) $b" }';

/** 列出所有进程（失败返回空表） */
export function listProcs(timeoutMs = 10_000): Promise<ProcRow[]> {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WIN_LIST]]
      : ['ps', ['-A', '-o', 'pid=', '-o', 'ppid=']];
  return new Promise((resolve) => {
    execFile(cmd, args as string[], { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      resolve(err && !stdout ? [] : parseProcs(String(stdout)));
    });
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 结束给定的进程（Windows 连同子树）。返回实际发出结束命令的 pid */
export async function killPids(pids: number[], graceMs = 1500): Promise<number[]> {
  const list = [...new Set(pids)].filter((p) => p > 0 && p !== process.pid);
  if (!list.length) return [];
  if (process.platform === 'win32') {
    // 不带 /T：名单已经是按创建时间核对过的整棵树。/T 只看父 pid，父 pid 被复用时会顺着找到早就不相干的进程（实测碰到过一次挂了 199 个）
    // 一次最多带几十个 /PID，避免命令行过长
    for (let i = 0; i < list.length; i += 40) {
      spawnSync('taskkill.exe', ['/F', ...list.slice(i, i + 40).flatMap((p) => ['/PID', String(p)])], { windowsHide: true, stdio: 'ignore', timeout: 15_000 });
    }
    return list;
  }
  for (const p of list) {
    try {
      process.kill(p, 'SIGTERM');
    } catch {}
  }
  const until = Date.now() + graceMs;
  while (Date.now() < until && list.some(alive)) await new Promise((r) => setTimeout(r, 100));
  for (const p of list) {
    if (!alive(p)) continue;
    try {
      process.kill(p, 'SIGKILL');
    } catch {}
  }
  return list;
}

/** 结束本进程（或 root）的所有后代进程。返回结束了哪些 pid */
export async function killDescendants(root = process.pid, opts: { graceMs?: number; list?: () => Promise<ProcRow[]> } = {}): Promise<number[]> {
  const rows = await (opts.list ?? listProcs)();
  return killPids(descendants(rows, root), opts.graceMs);
}
