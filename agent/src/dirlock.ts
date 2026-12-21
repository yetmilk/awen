// 删“占着的”残留目录：建 worktree 被打断 / 超时留下的半成品，可能还有进程拿着里面的文件
// （以前超时只杀了 git worktree add 本身，它拉起的 git reset --hard 成了孤儿继续检出；Windows 上删的时候报 EPERM / EBUSY）。
// 做法：先找出占着这个目录的 git 进程（命令行里有这个目录，或工作目录在里面；Windows 拿不到别的进程的工作目录，
// 另外认“父进程已经没了的 git 检出进程”）结束掉，再删；删不掉（EPERM / EBUSY / EACCES / ENOTEMPTY）带退避重试几次，
// 还不行报一句人看得懂的话，不只甩 EPERM 原文。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { descendants, killPids, listProcs } from './proctree';
import { removeExternalLinks } from './worktreelinks';

export interface Holder {
  pid: number;
  cmd: string;
  why: 'cmdline' | 'cwd' | 'orphan';
}

const LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']);

function run(cmd: string, args: string[], timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve) =>
    execFile(cmd, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (_err, out) => resolve(String(out ?? ''))),
  );
}

const canon = (p: string) => {
  let r = path.resolve(p);
  try {
    r = fs.realpathSync.native(r);
  } catch {}
  r = r.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? r.toLowerCase() : r;
};

const under = (p: string, dir: string) => {
  const a = canon(p);
  const b = canon(dir);
  return a === b || a.startsWith(b + path.sep);
};

/** 命令行里提到了这个目录（正反斜杠都认，Windows 不分大小写） */
export function mentions(cmd: string, dir: string): boolean {
  const variants = new Set([path.resolve(dir), canon(dir)].flatMap((d) => [d, d.replace(/\\/g, '/'), d.replace(/\//g, '\\')]));
  const hay = process.platform === 'win32' ? cmd.toLowerCase() : cmd;
  for (const v of variants) if (hay.includes(process.platform === 'win32' ? v.toLowerCase() : v)) return true;
  return false;
}

const isGitCmd = (cmd: string) => /(^|[\\/\s"])git(\.exe)?["]?(\s|$)/i.test(cmd) || /git-core[\\/]git/i.test(cmd);
/** 检出类的 git 子命令（git worktree add 拉起来的就是这些） */
const CHECKOUT_RE = /\s(reset\s+--hard|checkout|read-tree|checkout-index|worktree\s+add)\b/;

/** Mac / Linux：git 进程的工作目录 */
async function cwdsOf(pids: number[]): Promise<Map<number, string>> {
  const res = new Map<number, string>();
  if (!pids.length) return res;
  if (process.platform === 'linux') {
    for (const p of pids) {
      try {
        res.set(p, fs.readlinkSync(`/proc/${p}/cwd`));
      } catch {}
    }
    return res;
  }
  // Mac 的 lsof 在 /usr/sbin（电脑端的 PATH 里不一定有）
  const lsof = fs.existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof';
  const out = await run(lsof, ['-a', '-p', pids.join(','), '-d', 'cwd', '-Fn']);
  let cur = 0;
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) cur = Number(line.slice(1));
    else if (line.startsWith('n') && cur) res.set(cur, line.slice(1));
  }
  return res;
}

/** 找出占着 dir 的进程（只认 git；不会动别的程序，Unity / 资源管理器之类只能提示用户关掉） */
export async function findDirHolders(dir: string): Promise<Holder[]> {
  const out: Holder[] = [];
  if (process.platform === 'win32') {
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const cmd =
      "$all = @{}; Get-CimInstance Win32_Process | ForEach-Object { $all[[int]$_.ProcessId] = 1 }; " +
      "Get-CimInstance Win32_Process -Filter \"Name='git.exe'\" | ForEach-Object { [pscustomobject]@{ p = $_.ProcessId; pp = $_.ParentProcessId; o = (-not $all.ContainsKey([int]$_.ParentProcessId)); c = $_.CommandLine } } | ConvertTo-Json -Compress";
    const raw = (await run(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], 20_000)).trim();
    let rows: { p: number; pp: number; o: boolean; c: string | null }[] = [];
    try {
      const v = JSON.parse(raw || '[]');
      rows = Array.isArray(v) ? v : [v];
    } catch {}
    for (const r of rows) {
      const c = String(r.c ?? '');
      if (!r.p || r.p === process.pid) continue;
      if (mentions(c, dir)) out.push({ pid: r.p, cmd: c, why: 'cmdline' });
      else if (r.o && CHECKOUT_RE.test(c)) out.push({ pid: r.p, cmd: c, why: 'orphan' });
    }
    return out;
  }
  const ps = await run('ps', ['-A', '-o', 'pid=', '-o', 'command=']);
  const gits: { pid: number; cmd: string }[] = [];
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    if (pid === process.pid || !isGitCmd(m[2])) continue;
    if (mentions(m[2], dir)) out.push({ pid, cmd: m[2], why: 'cmdline' });
    else gits.push({ pid, cmd: m[2] });
  }
  const cwds = await cwdsOf(gits.map((g) => g.pid));
  for (const g of gits) {
    const c = cwds.get(g.pid);
    if (c && under(c, dir)) out.push({ pid: g.pid, cmd: g.cmd, why: 'cwd' });
  }
  return out;
}

/** 结束这些进程和它们的子进程 */
async function killHolders(holders: Holder[]) {
  if (!holders.length) return;
  const rows = await listProcs();
  const pids = holders.flatMap((h) => [h.pid, ...descendants(rows, h.pid)]);
  await killPids(pids);
}

export interface RemoveHardOpts {
  /** 删不掉时最多重试几次（默认 4，退避 0.5 / 1 / 2 / 4 秒） */
  attempts?: number;
  baseDelayMs?: number;
  /** 测试用：换掉找进程 / 结束进程 / 删目录 */
  findHolders?: (dir: string) => Promise<Holder[]>;
  kill?: (holders: Holder[]) => Promise<void>;
  rm?: (dir: string) => Promise<void>;
  /** 结束了哪些（写日志 / 提示用） */
  onKilled?: (holders: Holder[]) => void;
}

/** 删掉一个残留目录：先结束占着它的 git，再删；删不掉带退避重试，最后报清楚的错。目录本来就不存在直接返回 */
export async function removeDirHard(dir: string, o: RemoveHardOpts = {}): Promise<void> {
  if (!fs.existsSync(dir)) return;
  const find = o.findHolders ?? findDirHolders;
  const kill = o.kill ?? killHolders;
  const rm = o.rm ?? ((d: string) => fsp.rm(d, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 }));
  const attempts = o.attempts ?? 4;
  const base = o.baseDelayMs ?? 500;
  const killAll = async () => {
    const hs = await find(dir).catch(() => [] as Holder[]);
    if (!hs.length) return 0;
    console.warn(`[worktree] 结束占着 ${dir} 的进程：${hs.map((h) => `${h.pid}（${h.why}：${h.cmd.slice(0, 120)}）`).join('；')}`);
    await kill(hs).catch(() => {});
    o.onKilled?.(hs);
    return hs.length;
  };
  // 先结束还在往里写的 git（Mac / Linux 上删得掉，但孤儿 git 会接着把文件写回来）
  await killAll();
  let last: NodeJS.ErrnoException | undefined;
  for (let i = 0; i <= attempts; i++) {
    try {
      removeExternalLinks(dir);
    } catch {}
    try {
      await rm(dir);
      if (!fs.existsSync(dir)) return;
      last = Object.assign(new Error(`ENOTEMPTY: ${dir}`), { code: 'ENOTEMPTY' });
    } catch (err) {
      last = err as NodeJS.ErrnoException;
      if (!LOCK_CODES.has(String(last.code))) throw err;
    }
    if (i === attempts) break;
    await killAll();
    await new Promise((r) => setTimeout(r, base * 2 ** i));
  }
  const code = last?.code || 'EPERM';
  throw Object.assign(
    new Error(
      `有进程占着 ${dir}（${code}），删不掉。请关掉打开着这个目录的程序（Unity、资源管理器、杀毒软件扫描），或重启电脑后再试；` +
        `重启后也可以到 设置 → 电脑 → 选择电脑 → 硬盘和文件位置 点“清理没建完的工作目录”`,
    ),
    { code, locked: true },
  );
}
