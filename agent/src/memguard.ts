// 整机内存保护：不设固定阈值（以前是 8 / 4 / 2GB），按这台电脑的总内存算兜底线（shared/resfloor.ts 的 memFloorBytes），分 ok / warn / pause / critical。
// - warn（兜底线的 TIGHT_FACTOR 倍以下）：只是界面上标“偏紧”，什么都不拦；
// - pause（低于兜底线，内存真的快耗尽）：新会话先排队，同时自动关掉空闲的 Unity 腾内存，内存回来后自动开始（不拒绝、不找用户）；relay 那边负责 AI 开工人也按这条线排队；
// - critical（低于兜底线的一半）：同上，另外给正在跑的会话发一条说明（系统已自动处理了什么）。
// 每次检查都统计所有进程：占内存最多的程序（Top N，同名进程合在一起）和各工人（会话）的占用（Claude Code 进程树 + 它开的 Unity），
// 随内存状态（t: 'mem'）上报，排队提示里也带上。Unity 的启动排队 / 空闲回收在 unityguard.ts。

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { MemLevel, MemProcGroup, MemStatus, MemWorker } from '../../shared/protocol';
import { readMem } from './memmonitor';
import { unityGate } from './unityguard';
import { TIGHT_FACTOR, memFloorBytes } from '../../shared/resfloor';

const GB = 1024 ** 3;

/** config.json 里的 "memory"（可以不写）。以前的 warnFreeGB / pauseFreeGB / criticalFreeGB / maxWaitMinutes 已经不用了（阈值按总内存自动算，排队不超时） */
export interface MemConfig {
  /** 列出占内存最多的前几个程序（默认 5） */
  topN?: number;
}

export interface MemSettings {
  topN: number;
}

/** 合并默认值、config.json、环境变量 ERRAND_MEM_TOP（环境变量优先）；不合法的值忽略 */
export function memSettings(cfg: MemConfig | undefined, env: NodeJS.ProcessEnv = process.env): MemSettings {
  for (const raw of [env.ERRAND_MEM_TOP, cfg?.topN]) {
    if (raw === undefined || raw === null || raw === '') continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return { topN: Math.min(20, Math.floor(n)) };
  }
  return { topN: 5 };
}

/** 按总内存算的各级线：pause = 兜底线，critical = 一半，warn = TIGHT_FACTOR 倍（只显示） */
export function memThresholds(total: number): { warnBytes: number; pauseBytes: number; criticalBytes: number } {
  const floor = memFloorBytes(total);
  return { warnBytes: floor * TIGHT_FACTOR, pauseBytes: floor, criticalBytes: Math.round(floor / 2) };
}

let settings: MemSettings = memSettings(undefined);
export const getMemSettings = () => settings;
export function setMemSettings(s: MemSettings) {
  settings = s;
}

export const fmtMem = (bytes: number) => `${(bytes / GB).toFixed(1)}GB`;

const RANK: Record<MemLevel, number> = { ok: 0, warn: 1, pause: 2, critical: 3 };
export const levelAtLeast = (l: MemLevel | undefined, min: MemLevel) => RANK[l ?? 'ok'] >= RANK[min];

/** 可用内存的级别（某一级阈值填 0 就不算那一级） */
export function memLevel(avail: number, s: { warnBytes: number; pauseBytes: number; criticalBytes: number }): MemLevel {
  if (s.criticalBytes > 0 && avail < s.criticalBytes) return 'critical';
  if (s.pauseBytes > 0 && avail < s.pauseBytes) return 'pause';
  if (s.warnBytes > 0 && avail < s.warnBytes) return 'warn';
  return 'ok';
}

// ---------- 进程列表 ----------

export interface ProcInfo {
  pid: number;
  ppid: number;
  /** 常驻内存（字节） */
  rss: number;
  /** 可执行文件（macOS 是完整路径，Linux 是进程名，Windows 是 xxx.exe） */
  comm: string;
}

/** `ps -axo pid=,ppid=,rss=,comm=` 的输出（rss 单位 KB；comm 可能带空格） */
export function parsePs(out: string): ProcInfo[] {
  const procs: ProcInfo[] = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) procs.push({ pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]) * 1024, comm: m[4] });
  }
  return procs;
}

/** Windows：每行 “pid ppid 工作集字节数 名字” */
export function parseWinProcs(out: string): ProcInfo[] {
  const procs: ProcInfo[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) procs.push({ pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]), comm: m[4] });
  }
  return procs;
}

/** 给人看的程序名：macOS 的 .app 里的进程算到那个 App（Chrome 的一堆 Helper 合成一个 Google Chrome），其余取文件名、去掉 .exe */
export function appName(comm: string): string {
  const app = /([^/\\]+)\.app[/\\]/.exec(comm);
  if (app) return app[1];
  return path.basename(comm.replace(/\\/g, '/')).replace(/\.exe$/i, '') || comm;
}

/** 按程序名合并，取占用最多的前 n 个 */
export function topProcs(procs: ProcInfo[], n: number): MemProcGroup[] {
  if (n <= 0) return [];
  const groups = new Map<string, MemProcGroup>();
  for (const p of procs) {
    if (!(p.rss > 0)) continue;
    const name = appName(p.comm);
    const g = groups.get(name) ?? { name, bytes: 0, count: 0 };
    g.bytes += p.rss;
    g.count++;
    groups.set(name, g);
  }
  return [...groups.values()].sort((a, b) => b.bytes - a.bytes).slice(0, n);
}

/** 以 roots 为根的进程树（含根）里的所有 pid */
export function subtree(procs: ProcInfo[], roots: Iterable<number>): Set<number> {
  const kids = new Map<number, number[]>();
  for (const p of procs) {
    if (p.pid === p.ppid) continue;
    const list = kids.get(p.ppid) ?? [];
    list.push(p.pid);
    kids.set(p.ppid, list);
  }
  const alive = new Set(procs.map((p) => p.pid));
  const out = new Set<number>();
  const stack = [...roots].filter((r) => alive.has(r));
  while (stack.length) {
    const pid = stack.pop()!;
    if (out.has(pid)) continue;
    out.add(pid);
    stack.push(...(kids.get(pid) ?? []));
  }
  return out;
}

/** 电脑上所有进程（读不到返回空） */
export function listProcs(): Promise<ProcInfo[]> {
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        'powershell',
        ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize) $($_.Name)" }'],
        { timeout: 20_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        (err, stdout) => resolve(err ? [] : parseWinProcs(String(stdout))),
      );
    });
  }
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'pid=,ppid=,rss=,comm='], { timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 }, (err, stdout) =>
      resolve(err ? [] : parsePs(String(stdout))),
    );
  });
}

/** lsof -Fpn 的输出：pid → 当前目录 */
export function parseLsofCwd(out: string): Map<number, string> {
  const res = new Map<number, string>();
  let pid = 0;
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid) res.set(pid, line.slice(1));
  }
  return res;
}

/** 一批进程的当前目录（macOS 用 lsof，Linux 读 /proc；Windows 读不到，返回空） */
export function procCwds(pids: number[]): Promise<Map<number, string>> {
  if (!pids.length || process.platform === 'win32') return Promise.resolve(new Map());
  if (process.platform === 'linux') {
    const res = new Map<number, string>();
    for (const pid of pids) {
      try {
        res.set(pid, fs.readlinkSync(`/proc/${pid}/cwd`));
      } catch {}
    }
    return Promise.resolve(res);
  }
  return new Promise((resolve) => {
    // SIGKILL：macOS 上 lsof 偶尔卡在内核调用里，SIGTERM 杀不掉，回调就一直不来（开新工人前的内存检查会跟着卡住）
    execFile('lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn'], { timeout: 5000, killSignal: 'SIGKILL' },(_err, stdout) => resolve(parseLsofCwd(String(stdout ?? ''))));
  });
}

// ---------- 整机内存保护 ----------

const isInside = (p: string, dir: string) => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

interface Tracked {
  cwd: string;
  label: string;
  /** 认出来是这个会话的 Claude Code 进程（电脑端的直接子进程） */
  pids: Set<number>;
}

export interface MemGuardDeps {
  readMem: () => Promise<Pick<MemStatus, 'total' | 'avail'>>;
  listProcs: () => Promise<ProcInfo[]>;
  procCwds: (pids: number[]) => Promise<Map<number, string>>;
  /** Unity 排队里认出来是工人开的 Unity 进程：pid → 会话（见 unityguard.ts） */
  unityOwners: () => Map<number, { sessionId: string; label: string }>;
  /** 内存快耗尽时先自动关掉空闲的 Unity（见 unityguard.ts 的 reclaimIdle），返回关掉的说明 */
  freeIdle: () => Promise<string[]>;
  settings: () => MemSettings;
  now: () => number;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  selfPid: number;
}

export interface WaitArgs {
  signal?: AbortSignal;
  /** 排队状态变化时发给会话的提示 */
  notify: (text: string) => void;
}

/** 状态多久内算新的（排队轮询时不用每次都列进程） */
const FRESH_MS = 10_000;
const POLL_MS = 15_000;

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

/** 谁在吃内存：一句话（占用最多的程序 + 工人） */
export function hogsText(st: Pick<MemStatus, 'top' | 'workers'>): string {
  const parts: string[] = [];
  if (st.top?.length) parts.push(`占内存最多：${st.top.map((g) => `${g.name}${g.count > 1 ? `（${g.count} 个进程）` : ''} ${fmtMem(g.bytes)}`).join('、')}`);
  if (st.workers?.length) parts.push(`事项占用：${st.workers.map((w) => `「${w.label}」${fmtMem(w.bytes)}`).join('、')}`);
  return parts.join('；');
}

/** 内存状态一句话 */
export function memStatusText(st: MemStatus): string {
  const base = `可用内存 ${fmtMem(st.avail)} / 共 ${fmtMem(st.total)}`;
  const lv = st.level ?? 'ok';
  const head =
    lv === 'critical'
      ? `内存严重不足：${base}（低于 ${fmtMem(st.criticalBytes ?? 0)}），新开的事项排队、自动回收空闲 Unity`
      : lv === 'pause'
        ? `内存快耗尽：${base}（低于兜底线 ${fmtMem(st.pauseBytes ?? 0)}），新开的事项排队、自动回收空闲 Unity`
        : lv === 'warn'
          ? `内存偏紧：${base}`
          : base;
  const hogs = hogsText(st);
  return hogs ? `${head}。${hogs}` : head;
}

export class MemGuard {
  private tracked = new Map<string, Tracked>();
  private last?: MemStatus;
  private lastAlerted: MemLevel = 'ok';
  private deps: MemGuardDeps;
  /** 级别变严重时调用（pause / critical），main.ts 用来给正在跑的会话发说明（freed：系统自动关掉的空闲 Unity） */
  onAlert?: (level: MemLevel, st: MemStatus, freed: string[]) => void;

  constructor(deps: Partial<MemGuardDeps> = {}) {
    this.deps = {
      readMem,
      listProcs,
      procCwds,
      unityOwners: () => unityGate.owners(),
      freeIdle: () => unityGate.reclaimIdle('内存快耗尽'),
      settings: getMemSettings,
      now: Date.now,
      sleep: defaultSleep,
      selfPid: process.pid,
      ...deps,
    };
  }

  /** 会话开始跑（runner 调）：之后按它的工作目录 / 先后认它的 Claude Code 进程 */
  track(sessionId: string, cwd: string, label: string) {
    this.tracked.set(sessionId, { cwd: path.resolve(cwd), label, pids: new Set() });
  }

  untrack(sessionId: string) {
    this.tracked.delete(sessionId);
  }

  /** 认出每个会话的 Claude Code 进程（电脑端的直接子进程）：先按当前目录，读不到当前目录（Windows）时按排除法 */
  private async attribute(procs: ProcInfo[]) {
    const alive = new Set(procs.map((p) => p.pid));
    const owned = new Set<number>();
    for (const t of this.tracked.values()) {
      for (const pid of t.pids) if (!alive.has(pid)) t.pids.delete(pid);
      for (const pid of t.pids) owned.add(pid);
    }
    const free = procs.filter((p) => p.ppid === this.deps.selfPid && !owned.has(p.pid));
    if (!free.length || !this.tracked.size) return;
    const cwds = await this.deps.procCwds(free.map((p) => p.pid));
    const unknown: ProcInfo[] = [];
    for (const p of free) {
      const cwd = cwds.get(p.pid);
      if (!cwd) {
        unknown.push(p);
        continue;
      }
      // 目录嵌套时取最深的那个会话
      let best: Tracked | undefined;
      for (const t of this.tracked.values()) if (isInside(path.resolve(cwd), t.cwd) && (!best || t.cwd.length > best.cwd.length)) best = t;
      best?.pids.add(p.pid);
    }
    // 排除法：只剩一个没认出进程的会话、一个像 Claude Code 的进程时，就是它
    const claudeLike = unknown.filter((p) => /claude|node/i.test(appName(p.comm)));
    const lonely = [...this.tracked.values()].filter((t) => !t.pids.size);
    if (lonely.length === 1 && claudeLike.length === 1) lonely[0].pids.add(claudeLike[0].pid);
  }

  /** 各工人占用：Claude Code 进程树 + 它开的 Unity（Unity 是 open -a 开的话不在进程树里，按 Unity 排队的记录认） */
  private workers(procs: ProcInfo[]): MemWorker[] {
    const rss = new Map(procs.map((p) => [p.pid, p.rss]));
    const by = new Map<string, { label: string; pids: Set<number> }>();
    for (const [id, t] of this.tracked) by.set(id, { label: t.label, pids: subtree(procs, t.pids) });
    for (const [pid, o] of this.deps.unityOwners()) {
      const w = by.get(o.sessionId) ?? { label: o.label, pids: new Set<number>() };
      for (const x of subtree(procs, [pid])) w.pids.add(x);
      by.set(o.sessionId, w);
    }
    const out: MemWorker[] = [];
    for (const [sessionId, w] of by) {
      let bytes = 0;
      for (const pid of w.pids) bytes += rss.get(pid) ?? 0;
      if (bytes > 0) out.push({ sessionId, label: w.label, bytes });
    }
    return out.sort((a, b) => b.bytes - a.bytes);
  }

  /** 读一次整机内存、统计进程，返回要上报的状态；内存快耗尽时先自动关空闲的 Unity；级别变严重时调 onAlert */
  async check(): Promise<MemStatus> {
    const s = this.deps.settings();
    let mem = await this.deps.readMem();
    let th = memThresholds(mem.total);
    let level = memLevel(mem.avail, th);
    let freed: string[] = [];
    if (levelAtLeast(level, 'pause')) {
      try {
        freed = await this.deps.freeIdle();
      } catch {}
      if (freed.length) {
        console.log(`[mem] 内存快耗尽，自动关掉空闲的 Unity：${freed.join('、')}`);
        mem = await this.deps.readMem();
        th = memThresholds(mem.total);
        level = memLevel(mem.avail, th);
      }
    }
    const procs = await this.deps.listProcs();
    await this.attribute(procs);
    const top = topProcs(procs, s.topN);
    const workers = this.workers(procs);
    const st: MemStatus = {
      total: mem.total,
      avail: mem.avail,
      at: this.deps.now(),
      level,
      ...th,
      ...(top.length ? { top } : {}),
      ...(workers.length ? { workers } : {}),
    };
    if (level !== this.last?.level) console.log(`[mem] ${memStatusText(st)}`);
    this.last = st;
    // 只在变严重（到 pause / critical）时说明一次；回到 warn / ok 以下才重新计
    if (RANK[level] > RANK[this.lastAlerted] && levelAtLeast(level, 'pause')) {
      this.lastAlerted = level;
      try {
        this.onAlert?.(level, st, freed);
      } catch {}
    } else if (!levelAtLeast(level, 'pause')) this.lastAlerted = 'ok';
    return st;
  }

  /** 最近一次的状态（太旧就重新查） */
  async current(): Promise<MemStatus> {
    if (this.last && this.deps.now() - this.last.at < FRESH_MS) return this.last;
    return this.check();
  }

  /**
   * 开新工人前排队：可用内存低于兜底线时等着（check 里会先自动关空闲的 Unity 腾内存），够了自动开始。
   * 不超时、不拒绝：返回 undefined 表示可以开始；返回字符串只有会话停了这一种。
   */
  async waitForNewWorker(a: WaitArgs): Promise<string | undefined> {
    let told = false;
    for (;;) {
      if (a.signal?.aborted) return '会话已停止';
      let st: MemStatus;
      try {
        st = await this.current();
      } catch {
        return undefined; // 读不到内存时不拦
      }
      if (!levelAtLeast(st.level, 'pause')) {
        if (told) a.notify(`内存够了（可用 ${fmtMem(st.avail)}），开始干活`);
        return undefined;
      }
      if (!told) {
        const hogs = hogsText(st);
        a.notify(
          `排队中：这台电脑可用内存只剩 ${fmtMem(st.avail)}（快耗尽了，兜底线 ${fmtMem(st.pauseBytes ?? 0)}），系统先自动关空闲的 Unity 腾内存，` +
            `内存回来后自动开始，不用处理${hogs ? `。${hogs}` : ''}`,
        );
        told = true;
      }
      await this.deps.sleep(POLL_MS, a.signal);
    }
  }
}

/** 这台电脑上所有会话共用的一个 */
export const memGuard = new MemGuard();

/** 内存快耗尽时发给正在跑的会话的说明（系统已经自动处理了什么；不用工人去关程序） */
export function alertText(level: MemLevel, st: MemStatus, freed: string[] = []): string {
  const hogs = hogsText(st);
  const head = `整机内存快耗尽：可用只剩 ${fmtMem(st.avail)}（兜底线 ${fmtMem(st.pauseBytes ?? 0)}${level === 'critical' ? '，已经很危险' : ''}）`;
  const did = freed.length ? `系统已自动关掉空闲的 Unity：${freed.join('、')}；` : '';
  return `${head}。${did}新开的事项先排队，内存回来后自动开始。资源由系统自动管理，你照常干活，不用自己去关程序或查内存${hogs ? `（${hogs}）` : ''}`;
}
