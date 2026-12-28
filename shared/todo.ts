// 待办：用户自己的清单和备忘（12-21 用户选的电脑 A + 手机 A，稿子见 docs/proposals/awen-todo/）。
// 和“事项”（交给 AI 在跑的活）、“待你处理”（AI 等你授权 / 拍板 / 验收）分开：这里是你自己要办、要盯的事，
// 随时增删改、勾完成、到点提醒，也能一键“转成事项”交给 AI。存储和提醒在 relay/src/usertodos.ts。

export interface TodoItem {
  id: string;
  title: string;
  note?: string;
  /** 项目名（可选） */
  project?: string;
  /** 时间（毫秒时间戳）；hasTime=false 时只看日期 */
  at?: number;
  hasTime?: boolean;
  /** 到点提醒（要有时间） */
  remind?: boolean;
  /** 已经提醒过的那个时间点（改了时间会再提醒） */
  remindedAt?: number;
  /** 别人负责（写名字）；不写就是自己 */
  who?: string;
  /** 来源（例如“周一例会”） */
  from?: string;
  /** 关联的事项 id（转成事项后） */
  taskId?: string;
  /** 点了“转成事项”的时间（交给 Awen 了、还没关联上事项时显示“已交给 Awen”） */
  convertAt?: number;
  done?: boolean;
  doneAt?: number;
  /** 因为关联的这个事项关了自动勾过（只勾一次：你改回没做就不再勾） */
  autoDoneFor?: string;
  createdAt: number;
  updatedAt: number;
  // ---- 智能排期（12-21 用户选的电脑 C + 手机 C，稿子见 docs/proposals/awen-todo-plan/） ----
  /** 谁来干：ai AI 先跑 / ok 要你拍板 / me 你自己做 / other 等别人（who 写人名） */
  lane?: TodoLane;
  /** 前置：这些做完才能开始（待办 id，或 task:<事项 id>） */
  after?: string[];
  /** 排在哪天、第几个、为什么（by user = 你自己定的，Awen 的 plan_todos 不改它） */
  plan?: TodoPlan;
  /** 预估多少分钟 */
  est?: number;
  /** 催办话术（等别人的，Awen 备好，你复制去发） */
  chase?: string;
  /** 到点叫醒 Awen 提前准备（不是只推送一下） */
  wake?: { at: number; note?: string; firedAt?: number };
  /** 从哪条聊天来的（Awen 聊天的 seq），点了跳回去 */
  chatSeq?: number;
  /** 和 Awen 聊过这条的消息（seq，最近几条） */
  talkSeqs?: number[];
}

export type TodoLane = 'ai' | 'ok' | 'me' | 'other';
export const TODO_LANES: TodoLane[] = ['ai', 'ok', 'me', 'other'];

export interface TodoPlan {
  /** 哪天（账号时区的日期 YYYY-MM-DD） */
  day: string;
  /** 那天里的先后（小的在前） */
  order?: number;
  /** 为什么这么排（一句话） */
  why?: string;
  by: 'awen' | 'user';
  at: number;
}

/** 账号级的排期信息（网页显示用） */
export interface TodoPlanMeta {
  /** 一天排几件（Awen 按你的规矩设，承载量条用；没设按 5） */
  capacity?: number;
  /** 上一次 Awen 排期：改了哪些（能撤销）、什么时候 */
  last?: { at: number; note?: string; changes: { id: string; title: string; from?: string; to?: string; why?: string }[]; undone?: boolean };
  /** Awen 挂着的叫醒（给网页“Awen 什么时候来看”列出来） */
  wakes?: { id: string; daily?: string; at?: number; todoId?: string; note: string; taskId?: string; kind?: 'todo' | 'other' | 'watch' }[];
}

/** 网页 → relay：增删改、勾选、转成事项（回 reply） */
export type TodoOp =
  | { t: 'todo'; reqId?: string; op: 'add'; item: Partial<TodoItem> }
  | { t: 'todo'; reqId?: string; op: 'update'; id: string; patch: Partial<TodoItem> }
  | { t: 'todo'; reqId?: string; op: 'done'; id: string; done: boolean }
  | { t: 'todo'; reqId?: string; op: 'delete'; id: string }
  | { t: 'todo'; reqId?: string; op: 'restore'; item: TodoItem }
  | { t: 'todo'; reqId?: string; op: 'snooze'; id: string; minutes: number }
  /** 转成事项：text 作为你的话发给 Awen，她开事项去办 */
  | { t: 'todo'; reqId?: string; op: 'convert'; id: string; text: string; project?: string }
  /** 你把它排到某天（day 空 = 不排）：算你定的，Awen 重排时不挪 */
  | { t: 'todo'; reqId?: string; op: 'pin'; id: string; day: string | null; order?: number }
  /** 撤销 Awen 上一次排期 */
  | { t: 'todo'; reqId?: string; op: 'undo_plan' }
  /** 让 Awen 重新排：作为你的话发给 Awen */
  | { t: 'todo'; reqId?: string; op: 'replan'; text?: string };
