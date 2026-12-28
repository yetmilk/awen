// 收件箱每条的处理过程（12-22 用户选的「按时间一步步」，稿子 docs/proposals/inbox-trace/）：
// Awen 的工具都经过 relay，系统在她调用时记下用了什么、对着谁、结果怎样，页面照记录翻成大白话；不让她事后写，没记到的如实说。
import type { InboxOutcome, InboxStep, InboxTrace } from '../../shared/inbox';

export const TRACE = { perRound: 60, perItem: 40, textMax: 160, resultMax: 400 };

const one = (v: unknown, max: number) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > max ? s.slice(0, max - 1) + '…' : s; };
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const n = (v: unknown) => Number(v) || 0;

/** 这些不算步骤：看收件箱本身、写去向、说话、记账 */
const SKIP = new Set(['list_inbox', 'read_inbox', 'mark_inbox', 'delete_inbox', 'post_message', 'mark_handled', 'list_wakes', 'read_wakes']);
type Made = { k: 'look' | 'do'; t: string; r?: string; ref?: InboxStep['ref']; fail?: boolean };
/** name：事项 id / 编号 → 标题和真正的 id */
export type TaskName = (id: unknown) => { id: string; title: string } | undefined;

const MAP: Record<string, (a: Obj, d: Obj, name: TaskName) => Made> = {
  list_workers: () => ({ k: 'look', t: '看了各个会话' }),
  read_worker: (_a, d) => ({ k: 'look', t: `看了会话「${one(d.title, 60) || '没有标题'}」` }),
  list_tasks: (a, d) => ({ k: 'look', t: one(a.query, 40) ? `找事项，搜“${one(a.query, 40)}”` : '看了事项清单', r: n(d.total) ? `${n(d.total)} 件` : '没找到' }),
  read_task: (_a, d) => ({ k: 'look', t: `看了事项「${one(d.title, 60)}」`, r: String(d.result ?? d.status ?? d.state ?? ''), ref: { kind: 'task', id: String(d.id ?? '') } }),
  read_chat: (a, d) => one(a.query, 40)
    ? { k: 'look', t: `翻了聊天记录，找“${one(a.query, 40)}”`, r: n(d.matches) ? `${n(d.matches)} 处` : '没找到' } : { k: 'look', t: '翻了最近的聊天记录' },
  read_decisions: () => ({ k: 'look', t: '看了以前是怎么定的' }),
  list_asks: () => ({ k: 'look', t: '看了「待你处理」' }),
  list_todos: (a, d) => ({ k: 'look', t: one(a.query, 40) ? `找待办，搜“${one(a.query, 40)}”` : '看了待办', r: n(d.total) ? `${n(d.total)} 条` : '没有' }),
  quick_query: (a, d) => d.created === false ? { k: 'look', t: `想让电脑查：${one(a.question, 100)}`, r: '有相近的事项在办，先没开' } : ({ k: 'look', t: `让电脑${one(d.project, 30) ? `在「${one(d.project, 30)}」里` : ''}查：${one(a.question, 100)}`, ...(d.id ? { ref: { kind: 'quick', id: String(d.id) } } : {}) }),
  web_search: (a) => ({ k: 'look', t: `上网搜了“${one(a.query, 100)}”` }),
  open_page: (a) => ({ k: 'look', t: `打开网页 ${one(a.url, 120)}` }),
  open_file: (a) => ({ k: 'look', t: `看了文件 ${one(a.path, 120)}` }),
  run_readonly: (a) => ({ k: 'look', t: `在电脑上查了一下：${one(a.command, 120)}` }),
  save_file: (a) => ({ k: 'do', t: `存了文件${one(a.name, 60) ? `「${one(a.name, 60)}」` : ''}` }),
  create_task: (a, d) => ({ k: 'do', t: `开了事项「${one(d.title ?? a.title, 60)}」`, ref: { kind: 'task', id: String(d.taskId ?? '') } }),
  relay_to_task: (a, d, name) => relayed(a, d, name),
  transfer_task: (a, d, name) => relayed(a, d, name),
  send_to_worker: (a) => ({ k: 'do', t: '把话转给了一个会话', r: String(a.text ?? '') }),
  update_task: (a, d, name) => ({ k: 'do', t: `改了事项「${one(d.title ?? name(a.taskId)?.title, 60)}」`, ...taskRef(a, name) }),
  close_task: (a, _d, name) => ({ k: 'do', t: `关了事项「${one(name(a.taskId)?.title, 60)}」`, r: String(a.reason ?? ''), ...taskRef(a, name) }),
  hand_over_task: (a, _d, name) => ({ k: 'do', t: `把事项「${one(name(a.taskId)?.title, 60)}」记成${a.undo === true ? '没被接手' : '被别的事项接手'}`, r: String(a.reason ?? ''), ...taskRef(a, name) }),
  follow_up: (a) => ({ k: 'do', t: '定了回头再看', r: String(a.note ?? '') }),
  link_session: () => ({ k: 'do', t: '把会话归进了事项' }),
  ask_user: (a, d) => ({ k: 'do', t: d.already ? '事项里已经有等你处理的卡，没再挂' : '挂了张卡请你定', r: String(a.title ?? ''), ...(d.id ? { ref: { kind: 'ask', id: String(d.id) } } : {}) }),
  update_ask: (a) => ({ k: 'do', t: '改了请你定的那张卡', ref: { kind: 'ask', id: String(a.id ?? '') } }),
  resolve_ask: (a) => ({ k: 'do', t: '把请你定的卡撤了', r: String(a.reason ?? ''), ref: { kind: 'ask', id: String(a.id ?? '') } }),
  add_todo: (a, d) => ({ k: 'do', t: `记了待办「${one(obj(d.todo).title ?? a.title, 60)}」`, ref: { kind: 'todo', id: String(obj(d.todo).id ?? '') } }),
  update_todo: (a, d) => ({ k: 'do', t: `改了待办「${one(obj(d.todo).title, 60)}」`, ref: { kind: 'todo', id: String(a.id ?? '') } }),
  done_todo: (a, d) => ({ k: 'do', t: `${a.done === false ? '重新打开了' : '勾掉了'}待办「${one(obj(d.todo).title, 60)}」`, ref: { kind: 'todo', id: String(a.id ?? '') } }),
  delete_todo: (a) => ({ k: 'do', t: '删了一条待办', ref: { kind: 'todo', id: String(a.id ?? '') } }),
  plan_todos: (_a, d) => ({ k: 'do', t: '排了待办的日子', r: `动了 ${n(d.changed)} 条` }),
  remember: (a) => ({ k: 'do', t: '记进了你的规矩', r: String(a.text ?? '') }),
  edit_rule: (_a, d) => ({ k: 'do', t: d.after ? '改了你的一条规矩' : '删了你的一条规矩', r: String(d.after ?? d.before ?? '') }),
  rules_review: (a) => ({ k: a.action === 'status' ? 'look' : 'do', t: a.action === 'status' ? '看了攒着要一起过的规矩' : '和你过规矩' }),
  set_wake: () => ({ k: 'do', t: '定了提醒' }),
  cancel_wake: () => ({ k: 'do', t: '取消了提醒' }),
  update_agents: () => ({ k: 'do', t: '更新了电脑端' }),
  restart_agent: () => ({ k: 'do', t: '重启了电脑端' }),
  report_errand_issue: () => ({ k: 'do', t: '起草了一份反馈' }),
};
const taskRef = (a: Obj, name: TaskName) => { const t = name(a.taskId); return t ? { ref: { kind: 'task' as const, id: t.id } } : {}; };
function relayed(a: Obj, d: Obj, name: TaskName): Made {
  const t = `事项「${one(d.title ?? name(a.taskId)?.title, 60)}」`;
  return d.delivered === true ? { k: 'do', t: `把话转给了${t}`, r: String(a.text ?? a.message ?? ''), ...taskRef(a, name) }
    : d.delivered === false ? { k: 'do', t: `想把话转给${t}，没转成`, r: String(d.note ?? ''), fail: true, ...taskRef(a, name) }
      : { k: 'do', t: `接着办${t}`, r: String(d.note ?? ''), ...taskRef(a, name) };
}
/** 没成的时候怎么说 */
const TRY: Record<string, string> = { create_task: '想开事项', relay_to_task: '想把话转给事项', transfer_task: '想交接事项', add_todo: '想记待办', ask_user: '想挂张卡请你定', quick_query: '想让电脑去查',
  read_task: '想看一个事项', close_task: '想关事项', update_task: '想改事项', remember: '想记进你的规矩', restart_agent: '想重启电脑端', update_agents: '想更新电脑端', send_to_worker: '想把话转给会话' };

/** 她用了一次工具 → 一步；不算步骤的是 undefined */
export function stepOf(tool: string, args: unknown, res: { data?: unknown; error?: string; blocked?: boolean }, at: number, name: TaskName = () => undefined): InboxStep | undefined {
  if (SKIP.has(tool)) return undefined;
  const look = /^(list|read|open)_|^(quick_query|run_readonly|web_search)$/.test(tool);
  if (res.error !== undefined) return { at, k: look ? 'look' : 'do', fail: true, t: `${TRY[tool] ?? (look ? '想查一下' : '想办一步')}，${res.blocked ? '系统拦下了' : look ? '没查成' : '没办成'}`,
    r: res.blocked ? '外部来的消息，要你点头才能办' : one(res.error, TRACE.resultMax) };
  let m: Made;
  try { m = MAP[tool]?.(obj(args), obj(res.data), name) ?? { k: look ? 'look' : 'do', t: look ? '查了一下' : `办了一步（${tool}）` }; } catch { m = { k: look ? 'look' : 'do', t: look ? '查了一下' : '办了一步' }; }
  const r = one(m.r, TRACE.resultMax);
  return { at, k: m.k, t: one(m.t, TRACE.textMax), ...(r ? { r } : {}), ...(m.ref?.id ? { ref: m.ref } : {}), ...(m.fail ? { fail: true } : {}) };
}

/** 一轮里给哪几条写了去向；detail：备好的全文 */
export interface TraceMark { id: string; ref?: string; detail?: string; at: number }
export interface TraceRound { steps: InboxStep[]; marks: TraceMark[]; /** 这一轮交给她看的 */ inbox: string[]; /** 你从收件箱点「和 Awen 聊」带着的 */ talk: string[]; /** 你这一轮说的话 */ said?: string; at: number }

/**
 * 这一轮的步骤分给各条。对得上编号的只归那一条；只看一条的全归它；
 * 几条一起看、对不上是为哪条查的，每条都写上，标明是一起的（宁可说一起，不猜）。
 * 你在聊天里说别的事时顺手改了某条去向：只留对得上编号的，别的事不算进来。
 */
export function splitRound(r: TraceRound, refsOf: (id: string) => string[]): Map<string, InboxStep[]> {
  const direct = [...new Set([...r.inbox, ...r.talk])];
  const ids = [...new Set([...direct, ...r.marks.map((m) => m.id)])];
  const refs = new Map(ids.map((id) => [id, new Set([...refsOf(id), ...r.marks.filter((m) => m.id === id && m.ref).map((m) => m.ref!)])]));
  const out = new Map<string, InboxStep[]>();
  for (const id of ids) {
    const mine: InboxStep[] = [];
    if (r.said?.trim() && !r.inbox.includes(id)) mine.push({ at: r.at, k: 'say', t: '你说', r: one(r.said, TRACE.resultMax) });
    for (const s of r.steps) {
      const owners = s.ref ? ids.filter((i) => refs.get(i)!.has(s.ref!.id)) : [];
      if (owners.length) { if (owners.includes(id)) mine.push(s); continue; }
      if (!direct.includes(id)) continue;
      mine.push(ids.length > 1 ? { ...s, with: ids.length } : s);
    }
    for (const m of r.marks) if (m.id === id && m.detail?.trim()) mine.push({ at: m.at, k: 'do', t: '写好了全文，没发出去', r: one(m.detail, TRACE.resultMax) });
    out.set(id, mine);
  }
  return out;
}

const WROTE: Record<InboxOutcome['kind'], string> = { suggest: '给了你建议', question: '问了你', done: '写了结果', hold: '先放着', todo: '转成了待办', task: '转成了事项', ask: '请你在「待你处理」里定', archive: '归档了', note: '记了一句', query: '让电脑去查了' };
/** 办出去了、可能已经替你回过话的步骤：有这些就不写“没回复” */
const OUT = /^(开了事项|把话转给|接着办事项)/;

/** 网页看的过程：步骤 + 你的话 + 她之前写过的，按时间排；还差什么按状态算 */
export function traceView(x: { trace?: InboxStep[]; traceAt?: number; outcomes: (InboxOutcome & { handed?: boolean })[]; from?: string; external: boolean; status: string; decide?: string }, now?: (ref: NonNullable<InboxStep['ref']>, s: InboxStep) => string | undefined): InboxTrace | undefined {
  // 摆在最上面的那一句（inbox.js lastOut 同一条）不再重复
  const own = x.outcomes.filter((o) => o.by !== 'system');
  const last = x.status === 'nod' ? undefined : own.length && x.status !== 'seen' ? own.at(-1) : x.outcomes.at(-1);
  const wrote = x.outcomes.some((o) => o.by === 'awen');
  if ((!x.trace && !wrote) || x.status === 'run') return undefined;
  const rec = (x.trace ?? []).map((s) => { const r = s.ref && !s.fail ? now?.(s.ref, s) : undefined; return r ? { ...s, r: one(r, TRACE.resultMax) } : s; });
  const steps: InboxStep[] = [...rec];
  for (const o of x.outcomes) {
    if (o === last) continue;
    if (o.by === 'awen' && o.ref && rec.some((s) => s.ref?.id === o.ref)) continue;
    steps.push(o.by === 'awen' ? { at: o.at, k: 'do', t: o.handed ? '转给了事项' : WROTE[o.kind], r: o.text } : { at: o.at, k: 'say', t: o.text });
  }
  const worked = rec.some((s) => s.k !== 'say');
  if (x.trace && !worked && x.traceAt) steps.push({ at: x.traceAt, k: 'none', t: '没查，也没办', r: '只看了这条消息' });
  steps.sort((a, b) => a.at - b.at);
  const first = x.outcomes.find((o) => o.by === 'awen')?.at;
  const early = !x.trace ? 'all' : first !== undefined && x.traceAt !== undefined && first < x.traceAt ? 'early' : undefined;
  const who = x.external && x.from && !rec.some((s) => !s.fail && OUT.test(s.t)) ? x.from : '';
  const left = ({
    decide: x.decide === 'question' ? '等你在聊天里回答' : '等你在聊天里确认', ask: '等你在「待你处理」里定', nod: '她还在办', doing: '还没办完',
    hold: who ? `没办，也没回复${who}` : '没办', note: who ? `没办，也没回复${who}` : '没办', done: who ? `没回复${who}` : '',
  } as Record<string, string>)[x.status];
  return { steps, ...(early ? { gap: early } : {}), ...(left ? { left } : {}) };
}
