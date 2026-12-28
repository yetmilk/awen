// 设置 › 自动唤醒：网页看 / 删会叫醒 Awen 的定时（relay/src/wakeboard.ts）

export type CloseWatch = { reason: string; baseline: string; check: string } & ({ minutes: number } | { at: number });

export interface WatchCard {
  taskId: string;
  plan: CloseWatch;
  at: number;
  wakeId?: string;
  line: string;
  failed?: boolean;
}

export interface WakeView {
  /** w:<Awen 挂的 id> / t:<待办 id> / f:<事项 id>:<回头看 id> */
  id: string;
  src: 'awen' | 'todo' | 'follow';
  /** Awen 挂的定时来源：user 用户 / awen 自主 / system 系统 / legacy 旧定时待核实 */
  source?: 'user' | 'awen' | 'system' | 'legacy';
  /** todo 待办 / other 提醒 / watch 事项复查 / follow 事项回头看 */
  kind: 'todo' | 'other' | 'watch' | 'follow';
  /** 每天几点（HH:MM） */
  daily?: string;
  /** 标准 5 段 cron（分 时 日 月 周，账号时区） */
  cron?: string;
  /** 重复的周期，给人看的（每天 09:00 / 每周一 18:00 / 每 2 小时） */
  repeat?: string;
  /** 重复的下一次（毫秒） */
  next?: number;
  /** 某个时间（毫秒）；回头看等重启时是最晚叫的时间 */
  at?: number;
  /** 回头看：等电脑端重启 */
  after?: 'restart';
  machineName?: string;
  note: string;
  todoId?: string;
  todoTitle?: string;
  taskId?: string;
  taskNo?: number;
  taskTitle?: string;
}

/** 网页 → relay（回 reply：list 回 { wakes }，cancel 回 { ok }） */
export type WakeOp =
  | { t: 'mine'; reqId?: string; op: 'list' | 'open'; taskId: string }
  | { t: 'mine'; reqId?: string; op: 'change'; taskId: string; id: string; text: string }
  | { t: 'mine'; reqId?: string; op: 'like'; taskId: string; id: string; on: boolean }
  | { t: 'wakes'; reqId?: string; op: 'list' }
  | { t: 'wakes'; reqId?: string; op: 'cancel'; id: string }
  /** 撤销刚才那次取消（同一个 id，只留最近一次） */
  | { t: 'wakes'; reqId?: string; op: 'undo'; id: string }
  /** 改归属：把旧定时 / 自主回查确认为「我的定时」（不占自主名额），或改回自主回查 */
  | { t: 'wakes'; reqId?: string; op: 'source'; id: string; source: 'user' | 'awen' };
