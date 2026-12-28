// 新账号默认挂上的两个定时（12-22 用户定的方案 A：早上和每周在聊天里说一次）。
// 怎么看、说什么写在规矩里（rulelayers.ts 的默认条目）；在 设置 › 自动唤醒 里能取消，跟 Awen 说一声就能改时间。
// 没什么可看的那天不叫她（没有待办、这周什么都没发生），不白花额度。
import type { TodoWakes, Wake } from './todowake';

export const MORNING = 'sys-morning', WEEKLY = 'sys-week';
export const STARTER_WAKES: { id: string; daily?: string; cron?: string; kind: 'todo' | 'other'; note: string }[] = [
  { id: MORNING, daily: '09:00', kind: 'todo', note: '早上看一遍待办：排今天的先后，过期的挪到合适的日子' },
  { id: WEEKLY, cron: '0 20 * * 0', kind: 'other', note: '说说这一周：替用户办了什么、问了他几次、哪件办错了，下周想少问哪件' },
];

/** 新账号接上第一台电脑时挂（已经有同名的不动） */
export function starterWakes(w: Pick<TodoWakes, 'list' | 'set'>, acc: string, now: number) {
  for (const x of STARTER_WAKES) if (!w.list(acc).some((y) => y.id === x.id)) w.set(acc, x, now, { system: true });
}

/** 到点了，但没什么可看：这次不叫她 */
export function nothingToSee(w: Pick<Wake, 'id'>, o: { todos: number; week: number }): boolean {
  return (w.id === MORNING && !o.todos) || (w.id === WEEKLY && !o.week);
}
