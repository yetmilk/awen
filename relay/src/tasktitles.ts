// 事项曾用名（TaskInfo.prevTitles，tasks.ts 改标题时留下）：Awen 的 list_tasks 按旧名也能找到，结果里标出命中的原名。
import type { TaskInfo } from '../../shared/protocol';

/** 关键词 q（已转小写）命中的曾用名；当前标题已经命中、或都没命中就是 undefined */
export function prevTitleHit(t: Pick<TaskInfo, 'title' | 'prevTitles'>, q: string): string | undefined {
  if (!q || t.title.toLowerCase().includes(q)) return;
  return (t.prevTitles ?? []).find((p) => typeof p === 'string' && p.toLowerCase().includes(q));
}

/** list_tasks 一行后面补的说明：按曾用名找到的标出原名；改过名的列出曾用名 */
export function prevHitNote(t: Pick<TaskInfo, 'title' | 'prevTitles'>, q: string): string {
  const hit = prevTitleHit(t, q);
  if (hit) return `\n  按原名找到：原名“${hit}”，现在叫“${t.title}”`;
  return t.prevTitles?.length ? `\n  曾用名：${t.prevTitles.map((p) => `“${p}”`).join('、')}` : '';
}
