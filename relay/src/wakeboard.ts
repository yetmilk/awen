// 设置 › 自动唤醒（12-21 用户选方案 A，稿子见 docs/proposals/awen-wakes/）：
// 把三处会叫醒 Awen 的定时并成一张表给网页看、给网页删：
//  - Awen 挂的定时（todowake.ts 的 wakes，分 todo / other / watch）；
//  - 待办上设的叫醒（usertodos 的 wake，还没叫过的）；
//  - 事项上的回头看（follow_up，WorkLog.followUps）。
// 只放视图和取消的规则（接线在 server.ts）。
import type { WakeView } from '../../shared/wake';
import type { Wake } from './todowake';
import { nextAt, repeatText, wakeKindOf } from './todowake';

export interface WakeBoardSrc {
  /** 账号时区、现在：算重复的下一次 */
  tz?: string;
  now?: number;
  wakes: Wake[];
  todos: { id: string; title: string; done?: boolean; wake?: { at: number; note?: string; firedAt?: number } }[];
  tasks: { id: string; no?: number; title: string; status: string; followUps?: { id: string; at: number; note: string; after: 'restart' | 'minutes'; due: number; machineName?: string }[] }[];
}

/** 网页那张表：每天的在前（按钟点），再 cron 的（按下一次），再按时间 */
export function wakeBoard(src: WakeBoardSrc): WakeView[] {
  const title = (id?: string) => (id ? src.todos.find((x) => x.id === id)?.title : undefined);
  const tasks = new Map(src.tasks.map(t => [t.id, t]));
  const out: WakeView[] = [
    ...src.wakes.map((w): WakeView => ({
      id: 'w:' + w.id, src: 'awen', ...(w.source ? { source: w.source } : {}), kind: wakeKindOf(w), note: w.note,
      ...(w.taskId ? { taskId: w.taskId, taskTitle: tasks.get(w.taskId)?.title, taskNo: tasks.get(w.taskId)?.no } : {}),
      ...(w.daily ? { daily: w.daily } : w.cron ? { cron: w.cron } : { at: w.at }),
      ...(w.daily || w.cron ? { repeat: repeatText(w), ...(src.tz ? { next: nextAt(w, src.now ?? Date.now(), src.tz) } : {}) } : {}),
      ...(w.todoId ? { todoId: w.todoId, ...(title(w.todoId) ? { todoTitle: title(w.todoId) } : {}) } : {}),
    })),
    ...src.todos.filter((x) => !x.done && x.wake && x.wake.firedAt !== x.wake.at).map((x): WakeView => ({
      id: 't:' + x.id, src: 'todo', kind: 'todo', at: x.wake!.at, note: x.wake!.note ?? '', todoId: x.id, todoTitle: x.title,
    })),
    ...src.tasks.filter((t) => t.status !== 'closed').flatMap((t) => (t.followUps ?? []).map((f): WakeView => ({
      id: `f:${t.id}:${f.id}`, src: 'follow', kind: 'follow', note: f.note, taskId: t.id, taskTitle: t.title, ...(t.no ? { taskNo: t.no } : {}),
      ...(f.after === 'restart' ? { after: 'restart', machineName: f.machineName ?? '', at: f.due } : { at: f.due }),
    }))),
  ];
  const rank = (x: WakeView) => (x.daily ? 0 : x.cron ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || (a.daily && b.daily ? a.daily.localeCompare(b.daily) : (a.next ?? a.at ?? 0) - (b.next ?? b.at ?? 0)));
}

/** 网页删一个：拆开 id 交给对应那处去取消 */
export function wakeCancel(id: string, d: { awen: (id: string) => boolean; todo: (todoId: string) => boolean; follow: (taskId: string, fid: string) => boolean }): boolean {
  const s = String(id ?? '');
  if (s.startsWith('w:')) return d.awen(s.slice(2));
  if (s.startsWith('t:')) return d.todo(s.slice(2));
  if (s.startsWith('f:')) {
    const i = s.indexOf(':', 2);
    if (i > 2) return d.follow(s.slice(2, i), s.slice(i + 1));
  }
  throw new Error(`认不出这个唤醒：${s}`);
}
