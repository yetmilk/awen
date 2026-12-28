// Awen 的事项账本（你 2026-12-17 定的）：聊天里的秘书和盯事项的经理是同一个 Awen，读写同一本账。
// 记几类：你在聊天里转进事项的话、你直接在事项页说的话（page，见 pageasks.ts）——都欠你一个回音（open）；Awen 对事项做过什么（推、找你、验收）、系统的节点。
// 经理判断时读它（知道你在聊天里说过什么），秘书 read_task 读它（知道经理推过几次、在等什么）。
// 转过去的话要有回音：事项下一轮结束时在聊天里回一句；做完的由结果消息回；巡查时太久没回音就先说一声在办。
import type { LedgerEntry, WorkLog } from '../../shared/protocol';
import { SUP_TITLE_MAX } from '../../shared/protocol';

export const LEDGER = {
  /** 每个事项最多留几条 */
  max: 30,
  /** 给 Awen 看最近几条 */
  view: 12,
  /** 转过去的话多久没回音，巡查时先在聊天里说一声在办 */
  nudgeMs: Number(process.env.AWEN_LEDGER_NUDGE_MS) || 2 * 3600_000,
};

const one = (s: string, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};

/** said：你让转话的那条消息的编号（卡片上引用它，chatasks.ts） */
export function ledgerAdd(w: WorkLog, e: Omit<LedgerEntry, 'at'> & { at?: number; said?: number }): WorkLog {
  const entry: LedgerEntry = { ...e, at: e.at ?? Date.now(), text: one(e.text, 300) };
  return { ...w, ledger: trim([...(w.ledger ?? []), entry]) };
}
/** 满了先挤掉最早的、已经了结的；还欠着回音的留着 */
function trim(list: LedgerEntry[]): LedgerEntry[] {
  let over = list.length - LEDGER.max;
  return over > 0 ? list.filter(e => e.open || over-- <= 0).slice(-LEDGER.max) : list;
}

/** 还欠你回音的（你在聊天里转进来的话） */
export function openAsks(w: WorkLog | undefined, before = Infinity): LedgerEntry[] {
  return (w?.ledger ?? []).filter(e => e.by === 'chat' && e.open && e.at <= before);
}

/** 回过音了：把 before 之前转进来的都标成已回 */
export function closeAsks(w: WorkLog, at: number, before = Infinity): WorkLog {
  return { ...w, ledger: (w.ledger ?? []).map(e => e.by === 'chat' && e.open && e.at <= before ? { ...e, open: false, closedAt: at } : e) };
}

/** 巡查说过“在办”的标一下（同一句只说一次） */
export function markNudged(w: WorkLog, at: number): WorkLog {
  return { ...w, ledger: (w.ledger ?? []).map(e => e.by === 'chat' && e.open && !e.nudgedAt ? { ...e, nudgedAt: at } : e) };
}

/** 该说一声“在办”的：转过去太久、还没回音、还没说过 */
export function dueNudge(w: WorkLog | undefined, now: number): LedgerEntry | undefined {
  return openAsks(w).find(e => !e.nudgedAt && now - e.at >= LEDGER.nudgeMs);
}

const WHO: Record<LedgerEntry['by'], string> = { chat: '你在聊天里说', awen: 'Awen', system: '系统', page: '用户在事项页说' };

/** 给 Awen（经理 / 秘书）看的几行：时间 · 谁 · 什么（欠回音的标出来） */
export function ledgerLines(w: WorkLog | undefined, fmt: (ts: number) => string, n = LEDGER.view): string[] {
  // 事项页里说的、已经回过的，对话记录里本来就有，不占这几行
  return (w?.ledger ?? []).filter(e => e.by !== 'page' || e.open).slice(-n).map(e => `${fmt(e.at)} ${WHO[e.by]}：${e.text}${e.by === 'chat' || e.by === 'page' ? e.open ? e.seen ? '（Awen 接住了，执行 AI 在办）' : '（还没回你）' : '（已回）' : ''}`);
}

/** 聊天里回你的那一句：事项这一轮的结果 */
export function replyText(title: string, summary: string, still = false): { title: string; text: string } {
  const name = one(title, SUP_TITLE_MAX - 8);
  const head = still ? `「${name}」还在办` : `「${name}」回你`;
  return { title: head, text: `${head}：${one(summary, 300)}` };
}
