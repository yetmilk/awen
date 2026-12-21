// 升级兼容（12-21 去掉“待关闭”）：旧版留下的“做完了，待关闭”（t.done）和“你说了关闭事项、等你确认”（t.closeRequest）。
// 启动时一次性处理：还开着、标着做完待关闭的直接收尾关掉（结果记成那次做完的结论），只剩确认关闭卡的清掉标记。
// 纯函数，接线在 server.ts（closeLegacyDone）。
import type { TaskInfo } from '../../shared/protocol';

export interface LegacyClosing {
  /** 要收尾关掉的事项（还开着、没暂停、标着做完待关闭） */
  close: TaskInfo[];
  /** 只要清掉旧标记的（暂停了的、确认关闭卡） */
  clear: TaskInfo[];
}

export function legacyClosing(list: TaskInfo[]): LegacyClosing {
  const close: TaskInfo[] = [];
  const clear: TaskInfo[] = [];
  for (const t of list) {
    if (!t.done && !t.closeRequest) continue;
    if (t.status !== 'closed' && t.done && !t.pauseState && t.direct) close.push(t);
    else clear.push(t);
  }
  return { close, clear };
}

/** 升级时收尾关掉的几件：在 Awen 聊天里说一条（一件就单说，几件合成一条），附事项卡片 */
export function legacyClosedNote(ts: Pick<TaskInfo, 'id' | 'title'>[]): { title: string; text: string; taskCards: string[] } | undefined {
  if (!ts.length) return undefined;
  const name = (t: Pick<TaskInfo, 'title'>) => `「${t.title.length > 24 ? t.title.slice(0, 23) + '…' : t.title}」`;
  const title = ts.length === 1 ? `${name(ts[0])}已经做完，帮你收尾关掉了` : `${ts.length} 件做完的事项帮你收尾关掉了`;
  const body = '“待关闭”这一栏去掉了：做完的事项以后直接收尾关掉、在这里跟你交差，要你看的放进“待你处理”。' +
    (ts.length > 1 ? '\n\n' + ts.slice(0, 12).map(t => '- ' + name(t)).join('\n') : '') +
    '\n\n有问题进事项说一句就会重新打开。';
  return { title, text: `${title}\n\n${body}`, taskCards: ts.slice(0, 8).map(t => t.id) };
}
