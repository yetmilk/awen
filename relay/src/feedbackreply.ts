// Awen 按编号回告反馈人（reply_feedback 工具，12-23）：以前“标记修好并回告”只有反馈池页面上的按钮能用，
// 用户在“待你处理”点了「发出去」，Awen 手里没有工具，还得让他再跑一趟反馈池。
//
// 修好了 Awen 直接回告，不用问（12-23 用户定的）：反馈转成的事项一关，系统就交给聊天里带工具的她。
// 回告是发给别人的，收不回来，所以没修完之前系统不让后台自己发：要么转成的事项已经关了，要么用户本人这一轮发了话、或点过写着这个编号和回告的卡片。
// 挂在事项上的卡片，点了只发给执行 AI；这里把点头记在那条反馈上，server.ts 再交给聊天里带工具的 Awen 去发。
import type { UserAsk } from '../../shared/userask';
import { FEEDBACK } from './feedback';
import type { FeedbackHub } from './feedbackhub';

/** 点头多久内有效 */
export const REPLY_OK_MS = 24 * 3600_000;

const CODE = /FB-\d{4}-[0-9a-f]{4}/gi;
const codesIn = (s: string) => [...new Set((s.match(CODE) ?? []).map((c) => c.toUpperCase()))];

/** 选的是“发”：认不出来的当没点头（再问一次，不会错发） */
export function saysSend(choice: string): boolean {
  return /发|回告|回复|通知|告诉|可以|同意|确认|好|行/.test(choice) && !/不|别|先|暂|等|改|取消|自己|弄好|发版|发布/.test(choice);
}

/** 用户处理了一张卡：是回告反馈人的，记下点头（选了不发的，去掉以前的点头）；返回点了头的编号 */
export function replyCard(hub: FeedbackHub, acc: string, a: UserAsk, act: string, choice: unknown, task?: { id: string; title: string }, now = Date.now()): string[] {
  const card = [a.title, a.text].filter(Boolean).join('\n');
  if (act === 'retry' || !/回告|回复|反馈人|告诉|通知/.test(card)) return [];
  // 卡上没写编号的，看它挂在哪个事项上（反馈转成的事项 / 标题里带编号）
  const codes = codesIn(card).length ? codesIn(card) : task ? [...new Set([...hub.store.byLinkedTask(task.id).map((r) => r.code!.toUpperCase()), ...codesIn(task.title)])] : [];
  const recs = codes.map((c) => hub.store.byCode(c)).filter((x) => x.length === 1).map((x) => x[0]).filter((r) => r.poolStatus !== 'resolved');
  if (!recs.length) return [];
  try { hub.checkAdmin(acc); } catch { return []; }
  const picked = (typeof choice === 'string' && choice.trim()) || a.options?.[0] || '';
  const ok = act === 'choice' && saysSend(picked);
  for (const r of recs) hub.store.mark(r.id, { replyOk: ok ? { acc, at: now, card: card.slice(0, 1700) } : undefined });
  return ok ? recs.map((r) => r.code!) : [];
}

/** 交给聊天里的 Awen 的那句（卡上的原话在 replyFacts 里） */
export const replyApproved = (codes: string[]) => `用户点头了，按编号回告反馈人：${codes.join('、')}（reply_feedback，照用户点头的那张卡上的话发）`;

/** 系统排给她的“去回告”，而且只说这一条 */
export const isReplyTodo = (text: string, code: string) => text.includes('reply_feedback') && codesIn(text).join() === code.toUpperCase();

/** 点过头、还没发的：卡上写的话交给 Awen（点按钮发回来的只有标题） */
export function replyFacts(hub: FeedbackHub, acc: string, now = Date.now()): string[] {
  return hub.store.replyOks(acc).filter((r) => now - r.replyOk!.at < REPLY_OK_MS)
    .map((r) => `用户点头要回告反馈 ${r.code}，还没发。那张卡上写的：${r.replyOk!.card.replace(/\s+/g, ' ')}`);
}

/** reply_feedback 工具。spoke：用户本人这一轮发了话 / 点了按钮 */
export function replyFeedback(hub: FeedbackHub, acc: string, a: Record<string, unknown>, spoke: boolean, now = Date.now()) {
  hub.checkAdmin(acc);
  const code = String(a.code ?? '').trim();
  const reply = String(a.reply ?? '').replace(/\s+/g, ' ').trim();
  if (!code) throw new Error('code 不能为空：写反馈编号，例如 FB-1223-5eba');
  if (!reply) throw new Error('reply 不能为空：写发给反馈人的话');
  if (reply.length > FEEDBACK.replyMax) throw new Error(`reply 最多 ${FEEDBACK.replyMax} 字，现在 ${reply.length} 字，没有发`);
  const hits = hub.store.byCode(code);
  if (!hits.length) throw new Error(`反馈池里没有编号 ${code} 的反馈，没有发`);
  if (hits.length > 1) throw new Error(`编号 ${code} 对上了 ${hits.length} 条反馈，分不清是哪条，没有发；要到反馈池里选`);
  const r = hits[0];
  if (r.poolStatus === 'resolved') return { ok: true, already: true, code: r.code, reply: r.replyNote, note: '这条以前已经回告过，这次没有再发' };
  const nod = r.replyOk && r.replyOk.acc === acc && now - r.replyOk.at < REPLY_OK_MS;
  if (!spoke && !nod && !hub.taskState(r)?.closed) throw new Error(`反馈 ${r.code} 转成的事项还没关（或没转成事项），用户也没说要发，没有发。事项关了系统会再叫你回告`);
  const { told } = hub.adminResolve(acc, r.id, reply);
  hub.store.mark(r.id, { replyOk: undefined });
  return told
    ? { ok: true, code: r.code, reply, note: '已标记修好，回告已发到反馈人的 Awen 聊天' }
    : { ok: false, code: r.code, note: '已标记修好，但回告没送到反馈人的聊天（写入失败）' };
}
