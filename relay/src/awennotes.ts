// 执行 AI 用 ask_awen 的 note（awenasks.ts）给 Awen 的提醒：每条和它的着落记在事项上（workLog.awenNotes），交差时带上。
import type { TaskInfo, WorkLog } from '../../shared/protocol';
import { similarity } from './friction';

export const NOTES = {
  /** 每个事项记最近几条；交差时带最近几条 */
  keep: 20,
  show: 3,
};

const one = (s: unknown, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};

/** 记一条（同一个 id 是更新：重新等着落） */
export function noteAdd(w: WorkLog, n: { id: string; text: string }, now = Date.now()): WorkLog {
  return { ...w, awenNotes: [...(w.awenNotes ?? []).filter(x => x.id !== n.id), { id: n.id, text: one(n.text, 1500), at: now }].slice(-NOTES.keep) };
}
/** 有着落了：怎么处理的（没接上、没办成也照实写） */
export function noteDone(w: WorkLog, id: string, how: string, now = Date.now()): WorkLog {
  return { ...w, awenNotes: (w.awenNotes ?? []).map(x => x.id === id ? { ...x, how: one(how.replace(/\*\*/g, ''), 160), doneAt: now } : x) };
}
/** to_awen 说的是哪一条提醒（她换了说法，要求放低，取最像的）；都不像返回 undefined */
export const sameMatter = <T>(list: T[], text: (x: T) => string, todo: string): T | undefined =>
  list.map(x => ({ x, n: similarity(text(x), todo) })).filter(y => y.n >= 0.25).sort((a, b) => b.n - a.n)[0]?.x;
/** 交差消息里系统附的几行：执行 AI 提醒过她什么、她怎么处理的 */
export function notesTold(t: Pick<TaskInfo, 'workLog' | 'reopened'>): string {
  const list = (t.workLog?.awenNotes ?? []).filter(x => x.at >= (t.reopened?.at ?? 0)).slice(-NOTES.show);
  return list.length ? `事项里顺带提醒过我：\n${list.map(x => `- ${one(x.text, 60)} → ${x.how ? one(x.how, 80) : '还在看'}`).join('\n')}` : '';
}
