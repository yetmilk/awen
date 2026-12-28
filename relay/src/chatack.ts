// Awen 聊天降噪（docs/chat-quiet-plan.md）：开事项、转话、开查询，聊天里只留她的一句短话（post_message 的 title），全文写进事项页。
//  - 系统核对：她标了 progress，这一轮又真的开了 / 转了 / 查了，或在看的事项还没办完，才只留短话；
//    带按钮、文件、交差、语音、用户在问进度、还有别的话没去向的，照常整条发进聊天。拿不准一律整条发：宁可多几句，不能把回答藏起来。
// server.ts 只做接线。
import { msgKind } from './userturn';

type Said = { seq: number; text: string };

/** 这件事是用户哪句话说的：intent 在哪条里就是哪条；没写或对不上的算最后一条 */
export function ackSeq(items: readonly Said[], part = ''): number | undefined {
  return ((part && items.find((x) => x.text.includes(part))) || [...items].sort((a, b) => a.seq - b.seq).at(-1))?.seq;
}

/** 要有着落的只有一句时就是它（记规矩的那种，工具不说是哪句） */
export function normalOnly(items: readonly Said[]): number[] {
  const n = items.filter((x) => msgKind(x) !== 'ack');
  return n.length === 1 ? [n[0].seq] : [];
}

/** 用户在问进度（“#550 什么进度了”“办完了吗”）：她说的进度就是回答 */
const ASKS = /进度|进展|咋样|怎么样了|怎样了|到哪(?:了|一?步)|(?:好|完|行|成|上线|搞定|解决|修好|办完|做完|查完|发)了(?:吗|么|没)|还(?:要|需要?)多久|啥情况|什么情况/;

/** 她标了 progress 的这条，能不能只留短话 */
export function foldable(o: {
  /** 这一轮记过去向的用户消息（开了事项 / 转了话 / 开了查询 / 记了规矩） */
  acked: readonly number[];
  /** 这一轮用户的新消息 */
  items: readonly Said[];
  /** 这一轮在消化的事项里还没办完的有几件 */
  openTasks: number;
  /** 就一段话：没带按钮、文件、卡片，不是交差，不在语音通话里 */
  plain: boolean;
}): boolean {
  if (!o.plain) return false;
  if (!o.items.length) return o.acked.length > 0 || o.openTasks > 0;
  if (!o.acked.length) return false;
  if (o.items.some((x) => ASKS.test(x.text))) return false;
  return o.items.every((x) => o.acked.includes(x.seq) || msgKind(x) === 'ack');
}

/** 先扣着的那句进度话（“在查，马上说”）过时了：它说的那几句，这一轮后来都正式回答过。带详情的、说不清回哪句的不算，照常发 */
export function outdated(o: { to?: readonly number[]; detail?: string }, replied: readonly number[] = []): boolean {
  return !o.detail && !!o.to?.length && o.to.every((x) => replied.includes(x));
}

/** 短回执下面带哪几张事项卡片：她写了的照带，再补上这一轮给用户这几句话开了 / 转给了的。
 *  to：这条说的是用户哪几句；说不清时只有 all（一轮只留这一句短话，去向都归它）才全带。她自己起的不在 gone 里 */
export function receiptCards(o: { cited?: readonly string[]; gone?: readonly { task: string; seq: number }[]; to?: readonly number[]; all?: boolean }): string[] {
  const mine = (o.gone ?? []).filter((x) => o.all || o.to?.includes(x.seq)).map((x) => x.task);
  return [...new Set([...(o.cited ?? []), ...mine])].slice(0, 8);
}
