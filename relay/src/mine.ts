// “我替你定了什么”：两处用同一份决策日志（decisions.ts）。
//  - Awen 判断事项时，把这个项目里用户最近几次怎么选的摆给她（要不要问、以后能不能直接办，由她照用户的规矩判断）；
//  - 跟着事项走（12-23 用户定的，不再每周回顾）：验收卡、结项消息、事项页里列出这件事里替他定了什么，点一条跳到会话里当时做决定的位置
//    （问的那句、当时的交互稿都在那儿，能点开），觉得不对当场改。
// 收尾关闭（via=close）、重启电脑端（machine）、改设置（config）、执行 AI 卡住时给它补的信息（stuck 没带选项的）是推进的过程，不算“替你定的”。
import { splitQuoted, type QuoteRef } from '../../shared/quote';
import type { SessionEvent } from '../../shared/protocol';
import { mentionedOption, scrub, type Decision, type MineCtx } from './decisions';

const DAY = 86400_000;
export const MINE = { max: 20, picks: 6, picksDays: 30, /** 点开一次最多补几条大白话、每条最多试几次 */ fillOnce: 5, fillTries: 2 };
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);

/** 这个项目里用户最近点过 / 回过的几次：问了什么、推荐哪个、他选了哪个 */
export function pickFacts(list: Decision[], projects: readonly (string | undefined)[], now: number, day: (ts: number) => string): string[] {
  const names = new Set(projects.filter(Boolean));
  const rows = list.filter((r) => r.who === 'user' && !!r.project && names.has(r.project) && (r.kind === 'decision' || r.kind === 'accept') &&
    (r.result === 'picked' || r.result === 'replied') && r.choice && now - (r.doneAt ?? r.at) < MINE.picksDays * DAY).slice(-MINE.picks);
  if (!rows.length) return [];
  return [`这个项目里用户最近的 ${rows.length} 次拍板（旧的在前）：` + rows.map((r) =>
    `${day(r.doneAt ?? r.at)} 问「${clip(r.question, 60)}」${r.recommend ? `，推荐「${r.recommend}」` : ''}，用户${r.result === 'picked' ? '点了' : '回'}「${clip(r.choice!, 40)}」${r.recommend && r.choice === r.recommend ? '（照推荐）' : ''}`).join('；')];
}

export interface MineItem { id: string; at: number; question: string; chosen: string; basis?: string; taskId?: string; taskNo?: number; task?: string; changed?: boolean;
  /** 会话里当时做决定的位置：那条消息的编号；是工具调用的（ask_awen）带上它的 id */ sessionId?: string; seq?: number; toolId?: string;
  /** 当时看的交互稿（同一次交的几份） */ drafts?: { id: string; v?: number; title?: string }[];
  /** 他改成了什么（在弹层里写的那句） */ changedTo?: string; options?: string[]; recommend?: string; pick?: string; did?: string; why?: string; context?: string; tradeoffs?: string[]; said?: string;
  /** 这类事还没放给她、等他看过才结项：类名 */ open?: string;
  /** 那件事项现在怎样 */ state?: 'doing' | 'done' | 'paused' }

const CHANGED = '用户改主意：';
const FOR_USER = new Set<Decision['kind']>(['decision', 'accept', 'act', 'auth']);
/** 这个事项里 Awen 替他定的（按先后）。同一个问题她回了几次的只留最后一次（执行 AI 会拿同一个 id 问别的事，所以问题也要一样） */
export function mineRows(list: Decision[], taskId: string): Decision[] {
  const rows = list.filter((r) => r.who === 'awen' && r.taskId === taskId && (r.via === 'ask' || r.via === 'pending') && r.outcome !== 'replaced' &&
    (FOR_USER.has(r.kind) || (r.kind === 'stuck' && (r.options?.length ?? 0) > 1)));
  return rows.filter((r, i) => !r.ref || !rows.slice(i + 1).some((x) => x.ref === r.ref && x.question === r.question)).slice(-MINE.max);
}
/** 一句话：定了什么（没有大白话的用选项 / 当时问的） */
export const didOf = (r: Pick<Decision, 'plain' | 'pick' | 'question'>) => r.plain?.did ?? (r.pick ? `按「${r.pick}」办` : clip(r.question, 60));
/** 结项消息下面列的：told 以前的他已经看过（验收卡上 / 上一条结项消息里）不再列；他改过的也不算替他定的了 */
export const mineSince = (rows: Decision[], told = 0) =>
  rows.filter((r) => r.at > told && r.outcome !== 'overturned').map((r) => ({ taskId: r.taskId!, id: r.id, did: didOf(r) }));
/** 替他定了、那类事还没放给她、他也还没看过的：默认规矩（P10）要他验收过再结项。没归类的不算（多半是技术细节） */
const isOpen = (r: Decision, given: (cls: string) => boolean, told = 0) => !!r.cls && !given(r.cls) && r.at > told && r.outcome !== 'overturned' && r.outcome !== 'confirmed';
export const openRows = (rows: Decision[], given: (cls: string) => boolean, told = 0) => rows.filter((r) => isOpen(r, given, told));
/** 判断要不要他验收时给 Awen 看的事实：这件事里替他定过什么、最近一共定了几件、被推翻几件（怎么用照他的规矩） */
export function mineFacts(list: Decision[], taskId: string, now: number, given?: (cls: string) => boolean, told = 0) {
  const recent = [...new Set(list.map((r) => r.taskId))].flatMap((id) => (id ? mineRows(list, id) : [])).filter((r) => now - r.at < MINE.picksDays * DAY);
  return { decided: mineRows(list, taskId).map((r) => ({ question: clip(r.question, 120), did: r.plain?.did ?? clip(r.chosen ?? '', 120), ...(r.outcome === 'overturned' ? { overturned: true } : {}),
    ...(r.cls && given ? { class: r.cls.slice(r.cls.indexOf('｜') + 1), owner: given(r.cls) ? '这类用户已经放给你定' : isOpen(r, given, told) ? '这类还没放给你' : '这类还没放给你，这件用户已经看过' } : {}) })),
    recent: { days: MINE.picksDays, decided: recent.length, overturned: recent.filter((r) => r.outcome === 'overturned').length } };
}

/** 当时做决定的位置：执行 AI 问的那句（汇报 / ask_awen）；同一次交了成品的，落在成品上（交互稿就在那儿，问的那句紧跟在下面） */
export function whereOf(events: SessionEvent[], r: Pick<Decision, 'at' | 'question' | 'ref'>): Pick<MineItem, 'seq' | 'toolId' | 'drafts'> {
  const past = events.filter((e) => e.ts <= r.at);
  const askId = r.ref?.startsWith('ua:') ? r.ref.split(':').slice(2).join(':') : undefined;
  const last = (ok: (e: SessionEvent) => boolean) => past.map(ok).lastIndexOf(true);
  let i = last((e) => askId ? e.kind === 'tool' && e.name.endsWith('ask_awen') && e.input?.id === askId
    : e.kind === 'report' && (e.status === 'needs_decision' || e.status === 'blocked') && scrub(e.text, 300) === r.question);
  // 对不上（老记录、问题改写过）：定之前执行 AI 最后说的那句
  if (i < 0) i = last((e) => e.kind === 'report' || e.kind === 'text');
  if (i < 0) return {};
  const at = past[i], prev = past[i - 1];
  const htmlOf = (e: SessionEvent | undefined) => (e?.kind === 'deliver' ? e.items.flatMap((x) => (x.kind === 'html' && x.id ? [{ id: x.id, v: x.version, title: x.title }] : [])) : []);
  // 只算这一轮交的（他上一次说话之后）：更早的稿子不是这次问的那份
  const from = past.slice(0, i).map((e) => e.kind === 'user').lastIndexOf(true) + 1;
  const drafts = past.slice(from, i + 1).map((e) => htmlOf(e)).filter((x) => x.length).at(-1) ?? [];
  return { seq: prev?.kind === 'deliver' ? prev.seq : at.seq, ...(at.kind === 'tool' ? { toolId: at.id } : {}), ...(drafts.length ? { drafts } : {}) };
}

export function mineItems(rows: Decision[], state: (taskId: string) => MineItem['state'] = () => undefined, events: (sessionId: string) => SessionEvent[] = () => [], open: Decision[] = []): MineItem[] {
  return rows.map((r) => {
    const pick = r.pick ?? (r.plain ? undefined : mentionedOption(r.chosen ?? '', r.options)); // 老记录：照现在的认法再认一次
    const st = r.taskId ? state(r.taskId) : undefined;
    return { id: r.id, at: r.at, question: r.question, chosen: r.chosen ?? '', ...(r.basis ? { basis: r.basis } : {}),
      ...(r.sessionId ? { sessionId: r.sessionId, ...whereOf(events(r.sessionId), r) } : {}),
      ...(r.taskId ? { taskId: r.taskId } : {}), ...(r.taskNo ? { taskNo: r.taskNo } : {}), ...(r.task ? { task: r.task } : {}),
      ...(r.outcome === 'overturned' ? { changed: true, ...(r.outcomeWhy?.startsWith(CHANGED) ? { changedTo: r.outcomeWhy.slice(CHANGED.length) } : {}) } : {}),
      ...(r.options ? { options: r.options } : {}), ...(r.recommend ? { recommend: r.recommend } : {}), ...(pick ? { pick } : {}),
      ...(r.plain ?? {}), ...(r.ctx ?? {}), ...(open.includes(r) ? { open: r.cls!.slice(r.cls!.indexOf('｜') + 1) } : {}), ...(st ? { state: st } : {}) };
  });
}

// ---------------- 当时的上下文 ----------------

/** 他亲口说的：去掉排队合并时加的抬头、Awen 补的背景、附件；合并了几条的都留 */
export function saidOf(text: string): string {
  const parts = text.split(/(?:^|\n\n)【\d+】[^\n]*来自([^\n]*)：\n/);
  const mine = parts.length < 3 ? [text] : parts.flatMap((x, i) => i % 2 === 0 && i && (parts[i - 1] === 'Awen' || parts[i - 1] === '用户') ? [x] : []);
  return mine.map((x) => splitQuoted(x).body.split('\n\n📎 附件：')[0].split(/\n\n(?:Awen |秘书)补充背景/)[0].trim()).filter(Boolean).join('；');
}
/** 点卡片、填卡片的不算：可能是授权码、密码，也看不出他的想法 */
const OWN = new Set(['user', 'secretary']);
export const lastSaid = (events: SessionEvent[]): string | undefined => {
  const e = [...events].reverse().find((x) => x.kind === 'user' && !x.coordination && OWN.has(x.source ?? 'user'));
  return e?.kind === 'user' ? saidOf(e.text) : undefined;
};
/** 老记录没存上下文的：从那个会话当时的记录里找（执行 AI 问的那次汇报、在那之前他说的话） */
export function ctxFrom(events: SessionEvent[], r: Pick<Decision, 'at' | 'question'>): MineCtx {
  const past = events.filter((e) => e.ts <= r.at);
  const i = past.map((e) => e.kind === 'report' && e.status === 'needs_decision' && scrub(e.text, 300) === r.question).lastIndexOf(true);
  const rep = past[i];
  const said = lastSaid(i < 0 ? past : past.slice(0, i));
  return { ...(rep?.kind === 'report' && rep.brief ? { context: rep.brief.context, tradeoffs: rep.brief.tradeoffs } : {}), ...(said ? { said } : {}) };
}
/** 没写给用户看的那句（老记录、旧版电脑端）：交给“替她说话”那一轮（低档型号）补一次的输入 */
export const plainNews = (r: Decision) => ({
  title: '你替用户定了一件事，写给他看：title 用大白话说清你替他定了什么（带上说的是哪件东西，30 字内；其实还等他定的照实说），text 说为什么这么定（一句，40 字内）。不写提交号和内部词，不要 skip',
  full: [`执行 AI 问的：${r.question}`, r.ctx?.context && `当时的背景：${r.ctx.context}`, r.options?.length && `选项：${r.options.join(' / ')}`, `你回执行 AI 的：${r.chosen}`, r.basis && `你的理由：${r.basis}`].filter(Boolean).join('\n'),
});

/** 他改主意：正文只有他自己打的字（正文会被当成他的授权依据），改的是哪件放进引用 */
export const changeText = (text: string) => `改主意：${text}`;
export const changeQuote = (m: Pick<MineItem, 'question' | 'chosen' | 'at' | 'seq'>, no?: number): QuoteRef =>
  ({ seq: m.seq ?? 0, role: 'awen', ts: m.at, text: `${no ? `事项 #${no} 里` : ''}替用户定的：「${clip(m.question, 100)}」→「${clip(m.chosen, 100)}」` });
