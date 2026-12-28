// Awen 借别人共享的型号回话（docs/onboard-models-plan.md 第三节；server.ts 只接线，跑一轮见 collaboration.ts awenStart）。
// - 手动选（设置里 Awen 的模型选了“来自 XX”的那个，SupervisorSettings.peerModel）：能用就每轮都用它；用不了先用自己的，自己的也没有再借别的。
// - 自动（没手动选、没关“自己的用不了时借”）：自己的电脑都选不出能跑 Awen 的型号时，才借一份能用的；同一家优先（想要 Claude 的先挑 Claude 的）。
// - 哪几类借：跟你聊天、事项有动静时看一眼、判断要不要你验收、替系统转告你、回看你的话改规矩；整理记忆、提炼偏好不借。
// - 带出去的数据少一点：最近的聊天只带 20 条（事项列表、规矩照常，Awen 要靠它们办事）。
import type { Borrowable } from './collaboration';
import type { SessionEvent } from '../../shared/protocol';

export type AwenPeerPick = { id: string; owner: string; model: string; machine: string; manual: boolean };

/** 哪几类 Awen 的活能借 */
export const AWEN_PEER_JOBS = new Set(['user', 'manager', 'accept', 'voice', 'habits']);
/** 借用时聊天带几条 */
export const AWEN_PEER_CHAT = 20;

const family = (id: string) => (/^(claude|opus|sonnet|haiku)/i.test(id) ? 'claude' : /^(gemini|gemma)-/i.test(id) ? 'google' : 'openai');

/** 手动选的那份：能用就返回它；用不了返回原因（授权没了也算） */
export function pinnedPeer(list: Borrowable[], pinned: string | undefined): { pick?: AwenPeerPick; why?: string } {
  if (!pinned) return {};
  const b = list.find((x) => x.id === pinned);
  if (!b) return { why: '这份共享已经没了（对方撤销或到期了）' };
  if (b.awenProblem) return { why: b.awenProblem };
  return { pick: { id: b.id, owner: b.owner, model: b.model, machine: b.machine, manual: true } };
}

/** 自己的用不了时借哪份：只挑现在能用的，同一家优先，再按授权的先后 */
export function autoPeer(list: Borrowable[], want: string): AwenPeerPick | undefined {
  const fam = family(want);
  const ok = list.filter((b) => !b.awenProblem);
  const b = ok.find((x) => family(x.model) === fam) ?? ok[0];
  return b && { id: b.id, owner: b.owner, model: b.model, machine: b.machine, manual: false };
}

/** 借来回的话底下那行小字 */
export const awenViaText = (p: { owner: string; model: string }) => `用 ${p.owner} 共享的 ${p.model} 回的`;

/** 手动选的共享用不了、这一轮改用别的：聊天里说一句（同一个原因只说一次） */
export function pinnedFallbackText(owner: string | undefined, model: string | undefined, why: string, now: { own?: string; peer?: AwenPeerPick }): string {
  const what = owner && model ? `${owner} 共享的 ${model}` : '你选的共享模型';
  const then = now.peer ? `这轮先借 ${now.peer.owner} 共享的 ${now.peer.model}` : now.own ? `这轮先用你自己的 ${now.own}` : '你自己的现在也用不了，消息先留着';
  return `${what}现在用不了：${why}。${then}，对方好了会自动换回去。`;
}

/** 都用不了时补在“Awen 回不了”后面：别人共享给你的为什么也借不了 */
export function peerOfflineNote(list: Borrowable[]): string {
  if (!list.length) return '';
  const rows = list.slice(0, 3).map((b) => `${b.owner} 的 ${b.model}（${b.awenProblem ?? '能用'}）`);
  return `别人共享给你的也借不了：${rows.join('；')}${list.length > 3 ? ` 等 ${list.length} 份` : ''}。`;
}

/** 借用时聊天只带最近 AWEN_PEER_CHAT 条（你的话、Awen 的话算条数）；这一轮要处理的新消息（seq > after）一定带上 */
export function trimChat(chat: SessionEvent[], after: number, n = AWEN_PEER_CHAT): SessionEvent[] {
  let count = 0, from = 0;
  for (let i = chat.length - 1; i >= 0; i--) {
    const k = chat[i].kind;
    if ((k === 'user' || k === 'sup_msg') && ++count > n) { from = i + 1; break; }
  }
  const fresh = chat.findIndex((e) => e.seq > after);
  return chat.slice(fresh >= 0 ? Math.min(from, fresh) : from);
}
