// 用户「待你处理」页上现在有哪些（Awen 的 list_asks 用）。
// 以前 list_asks 只列挂的卡片（userasks.ts），执行 AI 收尾时直接问用户的（会话的 pending）、系统确认卡这些页面上有、她查不到（12-24）。
// 哪些算、哪些不算和网页 relay/public/app.js 的 needsItems 一致，改一边要改另一边；needslist.test.ts 拿网页的原代码对着跑。
// 只有一处对不上：电脑更新失败的卡，用户在某台设备上点了“知道了”只记在那台设备上，这里仍然会列。
import type { MachineInfo, PendingInfo, SessionEvent, SessionMeta, SupervisorInfo, TaskInfo } from '../../shared/protocol';
import type { PeerView } from '../../shared/collaboration';
import type { ClassView } from '../../shared/together';
import type { UserAsk } from '../../shared/userask';
import { timedAsk } from './askdedup';
import { awenOwnsUnclear } from './unclear';

const OPTION_TTL = 24 * 3600_000;
const UPDATE_BUSY = ['fetching', 'merging', 'waiting_idle', 'restarting', 'installing'];

export interface NeedsInput {
  sessions: SessionMeta[];
  tasks: TaskInfo[];
  asks: UserAsk[];
  machines: MachineInfo[];
  reviews: PeerView['reviews'];
  confirm?: SupervisorInfo['confirm'];
  /** Awen 聊天的记录 */
  chat: SessionEvent[];
  classes: ClassView[];
}

type SupMsg = Extract<SessionEvent, { kind: 'sup_msg' }>;
export type NeedsItem =
  | { kind: 'session'; key: string; s: SessionMeta; p: PendingInfo; taskId?: string }
  | { kind: 'uask'; key: string; a: UserAsk; taskId?: string }
  | { kind: 'peer-review'; key: string; s: SessionMeta; list: PeerView['reviews']; taskId?: string }
  | { kind: 'sup-confirm'; key: string; c: NonNullable<SupervisorInfo['confirm']> }
  | { kind: 'ask'; key: string; ev: SupMsg }
  | { kind: 'update'; key: string; ms: MachineInfo[] }
  | { kind: 'update-fail'; key: string; m: MachineInfo };

/** 会自动继续的、额度还没恢复的：只是状态，不用用户管（网页 sysWaiting） */
function sysWaiting(s: SessionMeta, machines: MachineInfo[], now: number): boolean {
  const p = s.pending!;
  if (p.kind === 'failed' && s.autoResume && !s.autoResume.off) return true;
  if (p.sys !== 'quota') return false;
  if (p.until) return p.until > now;
  const ps = machines.find(m => m.id === s.projectId.split('/')[0])?.claudeAccounts?.profiles ?? [];
  return ps.length > 0 && ps.every(x => (x.limitedUntil ?? 0) > now);
}

/** Awen 在聊天里带按钮问、用户还没点也没回话的（网页 supQuestionOpen）：只会在用户最后一句话之后 */
function openQuestions(chat: SessionEvent[], now: number): SupMsg[] {
  const out: SupMsg[] = [], chosen = new Set<number>();
  for (let i = chat.length - 1; i >= 0; i--) {
    const e = chat[i];
    if (e.kind === 'user') break;
    if (e.kind === 'sup_choice' && !e.watchTask) chosen.add(e.of);
    if (e.kind !== 'sup_msg' || !e.options?.length || now - e.ts > OPTION_TTL) continue;
    const old = e as { plan?: unknown; ask?: unknown; confirm?: unknown; firstRun?: unknown };
    if (old.plan || old.ask || old.confirm || old.firstRun || chosen.has(e.seq)) continue;
    if (e.options.some(o => o.together || o.sessionId || o.sessionIds?.length)) continue;
    if (e.quick && e.quick.state !== 'needs_task' && !e.options.some(o => o.next)) continue;
    out.unshift(e);
  }
  return out;
}

/** 页面上的每一件；off 是卡片还挂着、但页面上不单列的，和不列的原因 */
export function needsItems(d: NeedsInput, now: number): { items: NeedsItem[]; off: { a: UserAsk; why: string }[] } {
  const owner = new Map<string, TaskInfo>();
  for (const t of d.tasks) for (const id of t.sessionIds) if (!owner.has(id)) owner.set(id, t);
  const items: NeedsItem[] = [], off: { a: UserAsk; why: string }[] = [];
  const asking = new Set<string>();
  const waiting = d.sessions.filter(s => s.pending && !s.archivedAt).sort((a, b) => b.pending!.since - a.pending!.since);
  for (const s of waiting) {
    const p = s.pending!, t = owner.get(s.id);
    if (p.held || awenOwnsUnclear(p, t) || sysWaiting(s, d.machines, now)) continue;
    if (t?.direct && (t.pauseState || t.status === 'closed')) continue;
    if (!p.sys) asking.add(s.id);
    if (!p.chatKey) items.push({ kind: 'session', key: 's:' + s.id, s, p, taskId: t?.id });
  }
  for (const a of d.asks) {
    if (asking.has(a.sessionId) && (a.by === 'awen' || a.by === 'direct') && !timedAsk(a)) off.push({ a, why: '同一事项的执行 AI 已经在等用户，页面上只显示那一张' });
    else if (a.chatKey) off.push({ a, why: '卡片在你们的聊天里' });
    else items.push({ kind: 'uask', key: 'ua:' + a.id, a, taskId: a.taskId });
  }
  const byId = new Map(d.sessions.map(s => [s.id, s]));
  const peer = new Map<string, Extract<NeedsItem, { kind: 'peer-review' }>>();
  for (const r of d.reviews) {
    const s = byId.get(r.sessionId);
    if (!s?.peer) continue;
    if (!peer.has(s.id)) peer.set(s.id, { kind: 'peer-review', key: 'pr:' + s.id, s, list: [], taskId: owner.get(s.id)?.id });
    peer.get(s.id)!.list.push(r);
  }
  items.push(...peer.values());
  if (d.confirm) items.push({ kind: 'sup-confirm', key: 'sc:' + d.confirm.at, c: d.confirm });
  for (const ev of openQuestions(d.chat, now)) items.push({ kind: 'ask', key: 'q:' + ev.seq, ev });
  const behind = d.machines.filter(m => m.online && m.outdated && m.selfUpdate && !(m.update && UPDATE_BUSY.includes(m.update.phase)));
  if (behind.length) items.push({ kind: 'update', key: 'u:all', ms: behind });
  for (const m of d.machines) if (m.update && ['failed', 'manual_restart'].includes(m.update.phase)) items.push({ kind: 'update-fail', key: 'uf:' + m.id, m });
  return { items, off };
}

const cut = (x: unknown, n: number) => { const s = String(x ?? '').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
/** 第一行当标题，剩下的当说明 */
function split(x: string): { title: string; text?: string } {
  const [head, ...rest] = x.trim().split('\n'), body = rest.join('\n').trim();
  return head.length > 200 ? { title: cut(head, 200), text: cut(x, 1500) } : { title: head, ...(body ? { text: cut(body, 1500) } : {}) };
}

/** list_asks 的结果。order：按页面上的顺序排（needsorder.ts） */
export function listAsks(d: NeedsInput, now: number, fmt: (ms: number) => string, order = (items: NeedsItem[]) => items) {
  const names = new Map(d.tasks.map(t => [t.id, (t.no ? '#' + t.no + ' ' : '') + t.title]));
  const taskOf = (id?: string) => (id && names.has(id) ? { task: names.get(id)! } : {});
  const card = (a: UserAsk) => ({
    id: a.id, ...taskOf(a.taskId), by: a.by === 'awen' ? '你挂的' : a.by === 'direct' ? '系统原样转的（你没接上）' : '执行 AI 直接登记的',
    kind: a.kind as string, title: a.title, ...(a.text ? { text: a.text } : {}), ...(a.url ? { url: a.url } : {}), ...(a.code ? { code: a.code } : {}),
    ...(a.options?.length ? { options: a.options } : {}), since: fmt(a.since), ...(a.expiresAt ? { expires: fmt(a.expiresAt) } : {}), state: a.state === 'expired' ? '已过期' : '在等用户',
  });
  const plain = (id: string, by: string, kind: string, title: string, more: object = {}) => ({ id, by, kind, title, state: '在等用户', ...more });
  const { items: found, off } = needsItems(d, now), items = order(found);
  const asks = items.map(it => {
    switch (it.kind) {
      case 'uask': return card(it.a);
      case 'session': {
        const { p, s } = it, { title, text } = split(p.resume ?? p.text);
        return plain(it.key, p.kind === 'failed' ? '执行 AI 出错停下了' : p.by === 'supervisor' ? '执行 AI 停下来等用户（经过你）' : '执行 AI 停下来直接问用户的', p.kind, p.resume != null ? '要不要恢复并发送：' + title : title, {
          ...(it.taskId ? taskOf(it.taskId) : { session: s.title }), ...(text ? { text } : {}), ...(p.brief?.context ? { context: cut(p.brief.context, 600) } : {}),
          ...(p.resume != null ? { options: ['恢复并发送', '取消'] } : p.options?.length ? { options: p.options } : p.kind === 'failed' ? { options: ['继续'] } : {}),
          ...(p.brief?.recommend ? { recommend: p.brief.recommend } : {}), since: fmt(p.shownAt ?? p.since), ...(p.expiresAt ? { expires: fmt(p.expiresAt), ...(p.expiresAt <= now ? { state: '已过期' } : {}) } : {}),
        });
      }
      case 'peer-review': return plain(it.key, '借来的型号在等允许', 'auth', `${it.s.peer!.owner} 共享的 ${it.s.peer!.model} 要用 ${it.list[0].tool}${it.list.length > 1 ? `（后面还有 ${it.list.length - 1} 个）` : ''}`,
        { ...(it.taskId ? taskOf(it.taskId) : { session: it.s.title }), text: cut(JSON.stringify(it.list[0].args), 300), ...(it.list[0].until ? { expires: fmt(it.list[0].until) } : {}) });
      case 'sup-confirm': return plain(it.key, '系统确认卡', 'decision', it.c.label, { since: fmt(it.c.at) });
      case 'ask': return plain(it.key, '你在聊天里带按钮问的', 'decision', it.ev.title || split(it.ev.text).title, { text: cut(it.ev.text, 1500), options: it.ev.options!.map(o => o.label), since: fmt(it.ev.ts) });
      case 'update': return plain(it.key, '系统', 'machine', `电脑端要更新：${it.ms.map(m => m.name).join('、')}`);
      case 'update-fail': return plain(it.key, '系统', 'machine', `${it.m.name} 更新${it.m.update!.phase === 'failed' ? '失败' : '后要手动重启'}：${it.m.update!.text}`, { since: fmt(it.m.update!.at) });
    }
  });
  // 够次数了，页面顶上问“这类事以后你直接定？”的，不算件数
  const offers = d.classes.filter(c => c.offer).map(c => `${c.project ? `项目：${c.project}` : '通用'} · ${c.name}`);
  return {
    ok: true, count: asks.length, asks,
    ...(off.length ? { notOnPage: off.map(({ a, why }) => ({ ...card(a), why })) } : {}),
    ...(offers.length ? { offers } : {}),
  };
}

/** 页面上有、但不是挂的卡片（update_ask / resolve_ask 改不了、撤不了的）：说明它是什么；不认得返回空 */
export function notCard(id: string): string {
  const what = /^s:/.test(id) ? '执行 AI 停下来直接问用户的，事项有了回话才消掉' : /^pr:/.test(id) ? '借来的型号在等用户允许' : /^sc:/.test(id) ? '系统确认卡' : /^q:/.test(id) ? '你在聊天里问的那条消息，用户点了或回了话就消掉' : /^(u|uf):/.test(id) ? '电脑端更新的提示' : '';
  return what && `${id} 不是挂的卡片，是${what}：这里改不了、撤不了`;
}
