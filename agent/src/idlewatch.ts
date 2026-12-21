// “多久没有进展”看门狗：定时看一次进展（探针的值变没变、期间有没有 bump），连续 idleMs 没进展就 onIdle。
// 电脑睡眠的那段不算：两次检查之间隔得远大于检查间隔（笔记本合盖一夜），只按两个间隔记，醒来不会立刻判超时。
// 用在：新建 worktree 的 git（检出目录里的文件数 / 大小在涨就不算卡住，见 workspace.ts）。

export interface IdleWatchOpts {
  /** 连续多久没进展算卡住 */
  idleMs: number;
  /** 多久看一次（默认 30 秒） */
  everyMs?: number;
  /** 进展探针：值变了算有进展；抛错 / 返回 NaN 当作没变 */
  probe?: () => number | Promise<number>;
  /** 有进展（每次检查最多回调一次） */
  onProgress?: () => void;
  /** 卡住了（只回调一次，之后自动停） */
  onIdle: () => void;
  /** 测试用 */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export class IdleWatch {
  private idleFor = 0;
  private lastTick: number;
  private lastValue: number | undefined;
  private bumped = false;
  private stopped = false;
  private timer: unknown;
  private readonly every: number;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  constructor(private o: IdleWatchOpts) {
    this.every = Math.max(10, o.everyMs ?? 30_000);
    this.now = o.now ?? Date.now;
    this.setTimer =
      o.setTimer ??
      ((fn, ms) => {
        const t = setTimeout(fn, ms);
        t.unref?.();
        return t;
      });
    this.clearTimer = o.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
    this.lastTick = this.now();
    // 先取一次基准值（不算进展）
    void this.read().then((v) => {
      if (this.lastValue === undefined && v !== undefined) this.lastValue = v;
    });
    this.arm();
  }

  /** 有进展了（例如 git 有输出） */
  bump() {
    this.bumped = true;
  }

  stop() {
    this.stopped = true;
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
  }

  /** 已经连续多久没进展（毫秒，睡眠不算） */
  get idle() {
    return this.idleFor;
  }

  private arm() {
    if (this.stopped) return;
    this.timer = this.setTimer(() => void this.tick(), this.every);
  }

  private async read(): Promise<number | undefined> {
    if (!this.o.probe) return undefined;
    try {
      const v = Number(await this.o.probe());
      return Number.isFinite(v) ? v : undefined;
    } catch {
      return undefined;
    }
  }

  /** 检查一次（测试里也直接调） */
  async tick() {
    if (this.stopped) return;
    const now = this.now();
    const gap = Math.max(0, now - this.lastTick);
    this.lastTick = now;
    // 隔得太久 = 中间睡眠了：只按两个间隔记
    const awake = Math.min(gap, this.every * 2);
    const v = await this.read();
    if (this.stopped) return;
    let progressed = this.bumped;
    this.bumped = false;
    if (v !== undefined) {
      if (this.lastValue !== undefined && v !== this.lastValue) progressed = true;
      this.lastValue = v;
    }
    if (progressed) {
      this.idleFor = 0;
      try {
        this.o.onProgress?.();
      } catch {}
    } else {
      this.idleFor += awake;
      if (this.idleFor >= this.o.idleMs) {
        this.stop();
        this.o.onIdle();
        return;
      }
    }
    this.arm();
  }
}

/** 数一个目录下有多少项（文件 + 目录，不跟链接、不读内容）：检出进度的探针。目录不存在 = 0 */
export async function countEntries(dir: string): Promise<number> {
  const { readdir } = await import('node:fs/promises');
  const { join } = await import('node:path');
  let n = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      n++;
      if (e.isDirectory()) stack.push(join(d, e.name));
    }
  }
  return n;
}
