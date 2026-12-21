// 设置 › 自动唤醒：网页看 / 删会叫醒 Awen 的定时（relay/src/wakeboard.ts）

export interface WakeView {
  /** w:<Awen 挂的 id> / t:<待办 id> / f:<事项 id>:<回头看 id> */
  id: string;
  src: 'awen' | 'todo' | 'follow';
  /** todo 待办 / other 提醒 / follow 事项回头看 */
  kind: 'todo' | 'other' | 'follow';
  /** 每天几点（HH:MM） */
  daily?: string;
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
  | { t: 'wakes'; reqId?: string; op: 'list' }
  | { t: 'wakes'; reqId?: string; op: 'cancel'; id: string }
  /** 撤销刚才那次取消（同一个 id，只留最近一次） */
  | { t: 'wakes'; reqId?: string; op: 'undo'; id: string };
