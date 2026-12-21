// 观察中：旧流程（负责 AI）标做完时可以带观察期（TaskInfo.watch）。新流程不再开观察期，这里只留显示用的几个小函数：
// 旧事项上还没结束的观察期照样在看板、秘书输入里显示（到期了显示“到期核对中”，你关掉事项就结束）。
import type { TaskInfo, TaskWatch } from '../../shared/protocol';

/** 环境变量里的数（测试时调小） */
const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v > 0 ? v : def;
};

export const WATCH = {
  /** 一天多长（测试时调小） */
  dayMs: num('WATCH_DAY_MS', 24 * 3600_000),
};

/** 事项现在是不是“观察中” */
export const watchActive = (t: TaskInfo | undefined): t is TaskInfo & { watch: TaskWatch } => !!t?.watch && t.status !== 'closed' && !t.watch.endedAt;

/** 还剩几天（不足一天算一天；到期了是 0） */
export const watchDaysLeft = (w: TaskWatch, now: number) => Math.max(0, Math.ceil((w.until - now) / WATCH.dayMs));

/** 事项列表、看板上的一句：“观察中 · 还剩2天 · 复发1次” */
export function watchLabel(w: TaskWatch, now: number): string {
  const left = w.checkAt || w.until <= now ? '到期核对中' : `还剩${watchDaysLeft(w, now)}天`;
  return `观察中 · ${left} · 复发${w.relapses}次`;
}

/**
 * 给人看的现状：观察中的事项，观察开始以前写的现状（“部署中，等部署完核对”）早就过时了，换成观察的结果；
 * 观察开始后写的照常用。
 */
export function liveStatusText(t: TaskInfo): string | undefined {
  if (watchActive(t) && (t.statusAt ?? 0) < t.watch.since) return `观察中：${t.watch.result}`;
  return t.statusText;
}
