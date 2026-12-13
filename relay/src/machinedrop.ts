// 电脑端断开时，这台电脑上还显示“运行中”的工人怎么办。
// 以前：一直显示运行中，直到这台电脑重新连上（hello 时才标成“电脑端程序重启，任务已中断”）；电脑不回来就一直挂着。
// 现在：
// - 电脑端说了要走（bye：托盘退出、Ctrl+C、一键更新 / 重启，见 agent/src/shutdown.ts）：断开时立刻标成被打断；
// - 没打招呼就断了（崩溃、断电、断网）：等一小会儿（graceMs，网络抖一下马上又连上的不算），还没连回来就标成被打断。
// 标的方式和 hello 时一样（error“……任务已中断” + stopped）：relay 按这句排“电脑端重启”类的自动继续，电脑重新连上后自动接着做。
// 标完之后电脑又连上、hello 里说这个工人其实一直在跑（断网期间电脑端照常干活）：交回给 server.ts 恢复成运行中。
// 纯逻辑（不碰存储和网络），server.ts 只做接线。

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const MACHINE_DROP = {
  /** 没打招呼就断开时，等多久还没连回来就把工人标成被打断 */
  graceMs: num('MACHINE_DROP_GRACE_MS', 30_000),
};

export const DROP_TEXT = {
  bye: (why: string) => `电脑端程序退出（${why || '电脑端退出'}），任务已中断；电脑端再启动、连上后系统会自动让你接着做`,
  lost: '电脑端断开连接，任务已中断；电脑重新连上后系统会自动让你接着做',
  back: '电脑重新连上了：这个工人在断开期间一直在电脑上跑，接着显示运行中',
};

export interface MachineDropDeps {
  /** 这台电脑上 relay 这边还显示运行中的会话 */
  runningOn: (machineKey: string) => string[];
  /** 这台电脑现在连着没有 */
  online: (machineKey: string) => boolean;
  /** 把会话标成被打断（error + stopped） */
  interrupt: (sessionId: string, text: string) => void;
  log?: (line: string) => void;
}

export class MachineDrop {
  private byes = new Map<string, string>();
  private timers = new Map<string, NodeJS.Timeout>();
  /** 被标成打断的会话（按电脑）：重新连上时用来认“其实一直在跑”的 */
  private marked = new Map<string, Set<string>>();

  constructor(
    private d: MachineDropDeps,
    private cfg: { graceMs: number } = MACHINE_DROP,
  ) {}

  /** 电脑端发来 bye：接下来的断开是它自己要走 */
  bye(machineKey: string, reason: string) {
    this.byes.set(machineKey, String(reason ?? '').slice(0, 100));
  }

  /** 连接断开。返回这次是不是电脑端自己说了要走的（是的话不算“掉线”） */
  closed(machineKey: string): boolean {
    this.cancel(machineKey);
    const why = this.byes.get(machineKey);
    this.byes.delete(machineKey);
    if (why != null) {
      this.mark(machineKey, DROP_TEXT.bye(why));
      return true;
    }
    const t = setTimeout(() => {
      this.timers.delete(machineKey);
      this.mark(machineKey, DROP_TEXT.lost);
    }, this.cfg.graceMs);
    t.unref?.();
    this.timers.set(machineKey, t);
    return false;
  }

  /** 电脑连上了（hello）：取消还没到点的标记；返回之前标成打断、其实一直在跑的会话（server.ts 恢复成运行中） */
  hello(machineKey: string, running: string[]): string[] {
    this.cancel(machineKey);
    this.byes.delete(machineKey);
    const marked = this.marked.get(machineKey);
    this.marked.delete(machineKey);
    if (!marked) return [];
    return running.filter((id) => marked.has(id));
  }

  private cancel(machineKey: string) {
    const t = this.timers.get(machineKey);
    if (t) clearTimeout(t);
    this.timers.delete(machineKey);
  }

  private mark(machineKey: string, text: string) {
    if (this.d.online(machineKey)) return; // 已经连回来了
    const ids = this.d.runningOn(machineKey);
    if (!ids.length) return;
    const set = this.marked.get(machineKey) ?? new Set<string>();
    for (const id of ids) {
      try {
        this.d.interrupt(id, text);
        set.add(id);
      } catch (err) {
        this.d.log?.(`[machine-drop] 标记 ${id} 失败：${(err as Error).message}`);
      }
    }
    this.marked.set(machineKey, set);
    this.d.log?.(`[machine-drop] ${machineKey} 断开：${ids.length} 个工人标成被打断`);
  }
}
