// 终端：在会话的工作目录里起一个真正的 shell（伪终端，node-pty），输入输出经 relay 转给网页。
// 终端和网页连接解耦：网页关掉、relay 断线都不影响，输出留在缓冲里（最近约 1 MB），再接上时整段重放。
// 没人看时不往外发输出；没人看超过 terminalIdleHours（默认 24 小时）就结束。会话归档、你手动关掉时也会结束。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { IPty } from 'node-pty';
import type { AgentTermInfo, AgentToRelay } from '../../shared/protocol';
import { workerEnv } from './nodeenv';

type PtyModule = typeof import('node-pty');

const require = createRequire(import.meta.url);

/** 每个终端保留的输出（字符数，约 1 MB） */
const SCROLLBACK = 1024 * 1024;
/** 输出合批：攒 16 毫秒或 64 KB 发一次 */
const FLUSH_MS = 16;
const FLUSH_MAX = 64 * 1024;
/** 连接上积压超过这么多就先暂停 shell 的输出，降到 LOW 以下再继续 */
const HIGH_WATER = 4 * 1024 * 1024;
const LOW_WATER = 1024 * 1024;
/** 一次输入最多这么多字符（relay 也会限制） */
const INPUT_MAX = 64 * 1024;

let ptyMod: PtyModule | null = null;
let loadError = '';

/**
 * 加载 node-pty。它自带 macOS / Windows 的预编译二进制，不需要编译工具；
 * 但 npm 解包时 macOS 的 spawn-helper 会丢掉可执行权限（node-pty 1.1.0 的已知问题），这里补上。
 */
function loadPty(): PtyModule | null {
  if (ptyMod || loadError) return ptyMod;
  try {
    const dir = path.dirname(require.resolve('node-pty/package.json'));
    if (process.platform !== 'win32') {
      for (const helper of [
        path.join(dir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
        path.join(dir, 'build', 'Release', 'spawn-helper'),
      ]) {
        try {
          const st = fs.statSync(helper);
          if (!(st.mode & 0o111)) fs.chmodSync(helper, st.mode | 0o755);
        } catch {}
      }
    }
    ptyMod = require('node-pty') as PtyModule;
  } catch (err) {
    loadError = (err as Error).message;
    console.warn(`[terminal] 加载 node-pty 失败，终端不可用：${loadError}`);
  }
  return ptyMod;
}

/** 这台电脑能不能开终端（hello 里据此声明 terminal 功能） */
export function terminalAvailable(): boolean {
  return !!loadPty();
}

/** 默认 shell：macOS / Linux 用你的登录 shell；Windows 用 PowerShell，打不开再用 cmd */
function shells(): { file: string; args: string[] }[] {
  if (process.platform === 'win32')
    return [
      { file: 'powershell.exe', args: ['-NoLogo'] },
      { file: process.env.COMSPEC || 'cmd.exe', args: [] },
    ];
  let login = '';
  try {
    login = os.userInfo().shell || '';
  } catch {}
  const list = [login, process.env.SHELL || '', '/bin/zsh', '/bin/bash', '/bin/sh'].filter((s, i, a) => s && a.indexOf(s) === i && fs.existsSync(s));
  return list.map((file) => ({ file, args: ['-l'] }));
}

interface Term {
  info: AgentTermInfo;
  pty: IPty;
  /** 最近的输出（总长不超过 SCROLLBACK） */
  chunks: string[];
  size: number;
  /** 还没发出去的输出 */
  out: string;
  flushTimer?: NodeJS.Timeout;
  watching: boolean;
  /** 最后一次有人看着的时间 */
  lastSeen: number;
  paused: boolean;
  exited: boolean;
}

const clampInt = (v: unknown, min: number, max: number, def: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
};

export class Terminals {
  private terms = new Map<string, Term>();
  private titleTimer: NodeJS.Timeout;
  private idleTimer: NodeJS.Timeout;

  /**
   * queued：断线时缓存、重连后补发（结束通知）；live：只在连着时发（输出、标题），断线就丢掉（缓冲里还有）。
   * buffered：连接上还没发出去的字节数（背压用）。
   */
  constructor(
    private queued: (msg: AgentToRelay) => void,
    private live: (msg: AgentToRelay) => boolean,
    private buffered: () => number,
    private opts: { idleMs: number; max: number },
  ) {
    this.titleTimer = setInterval(() => this.pollTitles(), 2000);
    this.titleTimer.unref();
    this.idleTimer = setInterval(() => this.reapIdle(), Math.min(10 * 60_000, Math.max(1000, opts.idleMs / 4)));
    this.idleTimer.unref();
  }

  list(): AgentTermInfo[] {
    return [...this.terms.values()].map((t) => ({ ...t.info }));
  }

  open(termId: string, sessionId: string, cwd: string, cols: number, rows: number): AgentTermInfo {
    const mod = loadPty();
    if (!mod) throw new Error(`这台电脑上的终端组件加载失败：${loadError}`);
    if (!/^[\w-]{8,64}$/.test(termId) || this.terms.has(termId)) throw new Error('终端 id 不对');
    if (this.terms.size >= this.opts.max) throw new Error(`这台电脑最多同时开 ${this.opts.max} 个终端，先关掉几个`);
    cols = clampInt(cols, 2, 500, 80);
    rows = clampInt(rows, 1, 200, 24);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(workerEnv())) if (v != null) env[k] = v;
    Object.assign(env, { TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Awen' });
    if (process.platform !== 'win32' && !env.LANG) env.LANG = 'en_US.UTF-8';
    let p: IPty | null = null;
    let lastErr: unknown;
    let shell = '';
    for (const sh of shells()) {
      try {
        p = mod.spawn(sh.file, sh.args, { name: 'xterm-256color', cols, rows, cwd, env });
        shell = sh.file;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!p) throw new Error(`打不开 shell：${(lastErr as Error)?.message ?? '找不到可用的 shell'}`);
    const info: AgentTermInfo = {
      id: termId,
      sessionId,
      title: path.basename(shell).replace(/\.exe$/i, ''),
      createdAt: Date.now(),
      cols,
      rows,
    };
    const t: Term = { info, pty: p, chunks: [], size: 0, out: '', watching: false, lastSeen: Date.now(), paused: false, exited: false };
    this.terms.set(termId, t);
    p.onData((d) => this.onData(t, d));
    p.onExit(({ exitCode }) => {
      t.exited = true;
      this.flush(t);
      this.drop(t, exitCode, '进程已退出');
    });
    console.log(`[terminal] 打开 ${termId.slice(0, 8)}（会话 ${sessionId.slice(0, 8)}）：${shell} @ ${cwd}`);
    return { ...info };
  }

  replay(termId: string): { data: string; cols: number; rows: number } {
    const t = this.get(termId);
    this.flush(t);
    // 缓冲合成一段，下次少拼一次
    const data = t.chunks.join('');
    t.chunks = data ? [data] : [];
    return { data, cols: t.info.cols, rows: t.info.rows };
  }

  watch(termId: string, watching: boolean) {
    const t = this.terms.get(termId);
    if (!t) return;
    t.watching = !!watching;
    t.lastSeen = Date.now();
    if (!t.watching) {
      // 没人看了：不发了，也不用再为了背压暂停
      t.out = '';
      clearTimeout(t.flushTimer);
      t.flushTimer = undefined;
      this.resume(t);
    }
  }

  input(termId: string, data: string) {
    const t = this.terms.get(termId);
    if (!t || t.exited || typeof data !== 'string') return;
    t.pty.write(data.slice(0, INPUT_MAX));
  }

  resize(termId: string, cols: number, rows: number) {
    const t = this.terms.get(termId);
    if (!t || t.exited) return;
    cols = clampInt(cols, 2, 500, t.info.cols);
    rows = clampInt(rows, 1, 200, t.info.rows);
    if (cols === t.info.cols && rows === t.info.rows) return;
    t.info.cols = cols;
    t.info.rows = rows;
    try {
      t.pty.resize(cols, rows);
    } catch {}
  }

  close(termId: string, reason = '已关闭') {
    const t = this.terms.get(termId);
    if (!t) return;
    this.kill(t);
    this.drop(t, undefined, reason);
  }

  /** 会话的工作目录要清理了：先结束它的终端，等进程退出（Windows 上 shell 停在目录里会删不掉），最多等 3 秒 */
  async closeSession(sessionId: string) {
    const list = [...this.terms.values()].filter((t) => t.info.sessionId === sessionId);
    if (!list.length) return;
    const exited = list.map((t) => new Promise<void>((resolve) => t.pty.onExit(() => resolve())));
    for (const t of list) this.close(t.info.id, '会话已归档');
    await Promise.race([Promise.all(exited), new Promise((r) => setTimeout(r, 3000))]);
  }

  /** 和 relay 断开了：没人看着了（重连后网页会重新接上） */
  /** 在每个开着的终端里打一行提示（例如“电脑端要重启了”），返回终端个数 */
  notice(text: string): number {
    for (const t of this.terms.values()) this.onData(t, `\r\n\x1b[33m[Awen] ${text}\x1b[0m\r\n`);
    return this.terms.size;
  }

  disconnected() {
    for (const t of this.terms.values()) this.watch(t.info.id, false);
  }

  /** agent 退出时结束所有终端 */
  closeAll() {
    for (const t of this.terms.values()) this.kill(t);
  }

  private get(termId: string): Term {
    const t = this.terms.get(termId);
    if (!t) throw new Error('终端已结束');
    return t;
  }

  private kill(t: Term) {
    if (t.exited) return;
    t.exited = true;
    try {
      t.pty.kill();
    } catch {}
  }

  private drop(t: Term, code: number | undefined, reason: string) {
    if (this.terms.get(t.info.id) !== t) return;
    this.terms.delete(t.info.id);
    clearTimeout(t.flushTimer);
    console.log(`[terminal] 结束 ${t.info.id.slice(0, 8)}：${reason}`);
    this.queued({ t: 'term_exit', termId: t.info.id, code, reason });
  }

  private onData(t: Term, d: string) {
    t.chunks.push(d);
    t.size += d.length;
    while (t.size > SCROLLBACK && t.chunks.length > 1) t.size -= t.chunks.shift()!.length;
    if (t.size > SCROLLBACK) {
      const c = t.chunks[0];
      t.chunks[0] = c.slice(c.length - SCROLLBACK);
      t.size = t.chunks[0].length;
    }
    if (!t.watching) return;
    t.out += d;
    if (t.out.length >= FLUSH_MAX) this.flush(t);
    else t.flushTimer ??= setTimeout(() => this.flush(t), FLUSH_MS);
  }

  private flush(t: Term) {
    clearTimeout(t.flushTimer);
    t.flushTimer = undefined;
    if (!t.out || !t.watching) return void (t.out = '');
    const data = t.out;
    t.out = '';
    t.lastSeen = Date.now();
    // 连接断了就丢掉（缓冲里还有，重新接上时整段重放）
    if (!this.live({ t: 'term_data', termId: t.info.id, data })) return;
    if (this.buffered() > HIGH_WATER && !t.paused) {
      t.paused = true;
      try {
        t.pty.pause();
      } catch {}
      const check = () => {
        if (!t.paused) return;
        if (this.buffered() < LOW_WATER || t.exited) this.resume(t);
        else setTimeout(check, 50);
      };
      setTimeout(check, 50);
    }
  }

  private resume(t: Term) {
    if (!t.paused) return;
    t.paused = false;
    try {
      t.pty.resume();
    } catch {}
  }

  private pollTitles() {
    for (const t of this.terms.values()) {
      if (t.exited || process.platform === 'win32') continue;
      let name = '';
      try {
        name = path.basename(String(t.pty.process || '')).replace(/^-/, '');
      } catch {}
      if (name && name !== t.info.title) {
        t.info.title = name.slice(0, 40);
        this.live({ t: 'term_title', termId: t.info.id, title: t.info.title });
      }
    }
  }

  private reapIdle() {
    const now = Date.now();
    const idle = this.opts.idleMs;
    for (const t of [...this.terms.values()])
      if (!t.watching && now - t.lastSeen > idle) {
        this.kill(t);
        this.drop(t, undefined, `没人看超过 ${idle >= 3600_000 ? `${Math.round(idle / 3600_000)} 小时` : `${Math.max(1, Math.round(idle / 60_000))} 分钟`}，自动结束`);
      }
  }
}
