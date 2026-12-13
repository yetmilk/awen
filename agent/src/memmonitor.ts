// 电脑端内存上报（资源保护用）：每分钟报一次总内存和可用内存（加上整机内存保护的分级和谁在吃内存，见 memguard.ts），relay 据此决定负责 AI 新开的工人是马上开始还是先排队。
// 可用内存：macOS 的 os.freemem() 只算完全空闲的页（通常很小，不准），按 vm_stat 的空闲 + 不活跃 + 可清除 + 推测页算；
// Linux 用 /proc/meminfo 的 MemAvailable；其他系统（Windows）用 os.freemem()。

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type { AgentToRelay, MemStatus } from '../../shared/protocol';

const EVERY_MS = 60_000;

/** 解析 macOS vm_stat 的输出：可用 = (free + inactive + purgeable + speculative) × 页大小；读不到返回 undefined */
export function parseVmStat(out: string): number | undefined {
  const size = Number(/page size of (\d+) bytes/.exec(out)?.[1]);
  if (!size) return undefined;
  const pages = (name: string) => Number(new RegExp(`^Pages ${name}:\\s+(\\d+)`, 'm').exec(out)?.[1] ?? 0);
  const n = pages('free') + pages('inactive') + pages('purgeable') + pages('speculative');
  return n > 0 ? n * size : undefined;
}

/** 解析 /proc/meminfo 的 MemAvailable（kB）；没有返回 undefined */
export function parseMemInfo(text: string): number | undefined {
  const kb = Number(/^MemAvailable:\s+(\d+)\s*kB/m.exec(text)?.[1]);
  return kb > 0 ? kb * 1024 : undefined;
}

function vmStat(): Promise<string> {
  return new Promise((resolve) => {
    execFile('vm_stat', { timeout: 5000 }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

export async function readMem(): Promise<MemStatus> {
  const total = os.totalmem();
  let avail: number | undefined;
  try {
    if (process.platform === 'darwin') avail = parseVmStat(await vmStat());
    else if (process.platform === 'linux') avail = parseMemInfo(fs.readFileSync('/proc/meminfo', 'utf8'));
  } catch {}
  return { total, avail: Math.min(total, avail ?? os.freemem()), at: Date.now() };
}

export class MemMonitor {
  private timer?: NodeJS.Timeout;
  constructor(
    private send: (msg: AgentToRelay) => void,
    /** 读内存状态：main.ts 传 memGuard.check（整机内存保护：分级、占内存最多的进程、各工人占用，见 memguard.ts） */
    private read: () => Promise<MemStatus> = readMem,
  ) {}

  start() {
    clearInterval(this.timer);
    this.timer = setInterval(() => void this.tick(), EVERY_MS);
    this.timer.unref?.();
  }

  async tick() {
    try {
      this.send({ t: 'mem', mem: await this.read() });
    } catch (err) {
      console.warn(`[mem] 读取内存失败：${(err as Error).message}`);
    }
  }
}
