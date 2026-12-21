// Awen 判断事项时（manager 那一轮不带工具）要用工具才办得成的事：转话给别的事项、更新 / 切换电脑和模型账号、记规矩、挂回头看……
// 她在决定里写 to_awen，系统记在事项上、叫醒聊天里的她（带工具的那一轮）去办；以前只能写进 continue 的话里，
// 执行 AI 交来的 ask_awen 被当成办完了，其实没人办（12-20）。
//
// 这里只放规则（接线在 server.ts）：
//  - 记一件：同一句不重复记，一个事项最多挂几件（防失控）。
//  - 回执：聊天里的她那一轮正常结束、调过动手的工具（不只是读）才算办了；没动手的再交一轮，还不行就挂进“待你处理”（点了交给 Awen），不悄悄丢。
//  - 交出去太久一直没轮到她（电脑不在线等），同样挂进“待你处理”。
import type { WorkLog } from '../../shared/protocol';

export type AwenTodo = NonNullable<WorkLog['awenTodos']>[number];

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v > 0 ? v : def;
};

export const TODO = {
  /** 一个事项同时挂几件 */
  max: 3,
  /** 她那一轮没动手，最多交几轮 */
  tries: 2,
  /** 交出去这么久还没办（一直没轮到她），挂进待你处理 */
  staleMs: num('AWEN_TODO_STALE_MS', 30 * 60_000),
  textMax: 300,
};

/** 记一件（同一句不重复；超过上限挤掉最早的） */
export function todoAdd(list: AwenTodo[] | undefined, t: Omit<AwenTodo, 'tries'>): AwenTodo[] {
  const text = t.text.replace(/\s+/g, ' ').trim().slice(0, TODO.textMax);
  const cur = list ?? [];
  if (!text || cur.some(x => x.text === text)) return cur;
  return [...cur, { ...t, text, tries: 0 }].slice(-TODO.max);
}

/** 读过的工具不算动手（和电脑端 supervisor.ts 里一样） */
export const READ_TOOLS = new Set(['list_workers', 'read_worker', 'list_tasks', 'read_task', 'read_chat']);

/** 带着这几件的那一轮结束了：办了 / 再交一轮 / 挂进待你处理 */
export function todoVerdict(r: { ok: boolean; acted: boolean }, tries: number): 'done' | 'retry' | 'fallback' {
  if (r.ok && r.acted) return 'done';
  return tries + 1 < TODO.tries ? 'retry' : 'fallback';
}

/** 聊天轮输入里的那一节 */
export function todoSection(items: { taskId: string; no?: number; title: string; text: string; at: string; ask?: string }[], D: (x: unknown) => string): string {
  if (!items.length) return '';
  return [`## 你判断事项时交给自己用工具办的事（${items.length} 件）`,
    '你在后台判断事项时没有工具，下面是你那时写在 to_awen 里的；这一轮用工具办掉，办不成就跟用户说清楚卡在哪。',
    ...items.map(x => `- [${x.at}] 事项 [task:${x.taskId}]${x.no ? ` #${x.no}` : ''}「${D(x.title)}」：${D(x.text)}${x.ask ? `（执行 AI 交来的：${D(x.ask)}）` : ''}`)].join('\n');
}
