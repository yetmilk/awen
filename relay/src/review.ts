// 每日复盘提案（持续改进第 2 块）：relay 每天一次（设置里可改 / 关掉）读摩擦记录，用规则和统计汇总出最多 5 条改进提案，发到秘书聊天。
// - 提案按“信号”归类：摩擦种类 + 范围（秘书 / 某个项目 / 系统），同一类信号最近提过的不再提（不管你开了事项、忽略了还是没理）。
// - 每条提案一条消息，带【开事项去改】【忽略】按钮：点开事项就像秘书开事项一样交给负责 AI 去办（秘书类的提案顺手把建议记进秘书规则）。
// - 追踪：记下每条提案对应的信号和提案前的频率，之后的复盘里附一句“这类信号之后平均每天几次，变少了没有”（每条只说一次）。
// 不用模型；没有足够的数据（摩擦太少、没有反复出现的）就不发。这里只有纯函数和小状态（方便测试）；调度、发消息、开事项在 server.ts 里。
import crypto from 'node:crypto';
import { FRICTION_LABEL, SOURCE_LABEL, type FrictionEntry, type FrictionKind, type FrictionSource } from './friction';

/** 环境变量里的数（测试时调小） */
const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

const DAY = 24 * 3600_000;

/** 默认每几天复盘一次（设置页没选过的用它；网页 app.js 的 REVIEW_DEFAULT_DAYS 要和它一致） */
export const DEFAULT_REVIEW_DAYS = 1;
/** 设置页能选的间隔（天）；0 = 关掉 */
export const REVIEW_CHOICES = [0, 1, 2, 3, 7];

export const REVIEW = {
  /** 默认多久复盘一次（设置里没改时）；设置里的 reviewEveryDays 优先 */
  everyMs: num('REVIEW_EVERY_MS', DEFAULT_REVIEW_DAYS * DAY),
  /** 多久看一次到没到时候 */
  checkMs: num('REVIEW_CHECK_MS', 10 * 60_000),
  /** 统计最近多久的摩擦 */
  windowMs: num('REVIEW_WINDOW_MS', 7 * DAY),
  /** 一类信号至少出现几次才算“反复出现”（才值得提） */
  minCount: num('REVIEW_MIN_COUNT', 2),
  /** 窗口里至少有几条摩擦才复盘 */
  minTotal: num('REVIEW_MIN_TOTAL', 3),
  /** 一次最多 / 尽量凑够几条提案 */
  maxProposals: 5,
  minProposals: 3,
  /** 同一类信号提过之后多久内不再提 */
  quietMs: num('REVIEW_QUIET_MS', 30 * DAY),
  /** 提案之后至少过多久才统计“变少了没有” */
  trendMinMs: num('REVIEW_TREND_MIN_MS', 20 * 3600_000),
  /** 提案的按钮多久有效 */
  optionTtlMs: 7 * DAY,
  /** 每个账号最多留几条提案记录 */
  keep: 200,
};

/** 秘书聊天里让 relay 马上复盘的话：“现在复盘”“复盘一下”“立刻跑一次复盘”……（整句只有这个意思才算） */
const REVIEW_CMD = /^(请|帮我)?(现在|立刻|马上|立即)?(就)?(做|跑|来)?(一次|一下|个)?(每日)?复盘(一下|一次)?(吧)?[。.!！~～]*$/;
export function isReviewCommand(text: unknown): boolean {
  return REVIEW_CMD.test(String(text ?? '').replace(/\s+/g, ''));
}

/** 设置里的间隔（天）→ 毫秒；0 = 关掉；不设用默认 */
export function reviewEveryMs(days: number | undefined): number {
  // 默认不发每日复盘提案（不进聊天）；设置里选了间隔才发
  if (days == null || !Number.isFinite(days)) return 0;
  return Math.max(0, Math.round(days)) * DAY;
}

// ---------- 信号：摩擦种类 + 范围 ----------

/** 改哪里：秘书（秘书的规则 / 提示）/ 某个项目 / 系统（没有项目的负责 AI、工人流程） */
export type ProposalScope = 'secretary' | 'project' | 'system';

export interface Signal {
  /** 信号签名（kind|范围），同一类信号同一个签名 */
  sig: string;
  kind: FrictionKind;
  scope: ProposalScope;
  project?: string;
}

/** 一条摩擦属于哪类信号：秘书那边的（来源是秘书）归秘书；有项目的归项目；其余归系统 */
export function signalOf(e: Pick<FrictionEntry, 'kind' | 'source' | 'project'>): Signal {
  if (e.source === 'secretary' || e.kind === 'secretary_miss' || e.kind === 'user_repeat') return { sig: `${e.kind}|secretary`, kind: e.kind, scope: 'secretary' };
  const p = String(e.project ?? '').trim();
  if (p) return { sig: `${e.kind}|project:${p.toLowerCase()}`, kind: e.kind, scope: 'project', project: p };
  return { sig: `${e.kind}|system`, kind: e.kind, scope: 'system' };
}

// ---------- 提案的写法（规则） ----------

/** 每种信号：标题（{P} 换成项目名 / 范围）和建议 */
const RULES: Record<FrictionKind, { title: string; fix: string; secretaryTitle?: string; secretaryFix?: string }> = {
  repeat_ask: {
    title: '{P}短时间重复问你同一个问题',
    secretaryTitle: 'Awen 短时间重复问你同一个问题',
    fix: '问用户之前先翻事项聊天和现状，答过的不再问；把用户已经拍板的决定写进项目规则，后来的工人直接照做',
    secretaryFix: '问用户之前先翻 Awen 聊天，答过的不再问；用户拍板的事记进记忆',
  },
  stall: {
    title: '{P}的事项 / 工人经常很久没动静',
    fix: '查清卡在哪（工人卡在某一步、电脑离线、在等别的事项）；负责 AI 发现工人久没动静要主动看一眼、必要时停掉重开，大任务拆成小步骤',
  },
  ship_fail: {
    title: '{P}提交 / 合并 / 推送 / 部署经常失败',
    fix: '合并前先把目标分支的最新代码合进工人分支并跑测试；查一下冲突集中在哪些文件、失败在哪一步，把对应的做法写进项目规则',
  },
  user_correct: {
    title: '你经常要纠正{P}的 AI',
    secretaryTitle: '你经常要纠正 Awen',
    fix: '把被纠正的点整理成项目规则；动手前先用一两句复述理解，没把握的先问清楚',
    secretaryFix: '用户交代的事先复述要点再执行；被纠正过的理解记进 Awen 规则，下次照做',
  },
  user_interrupt: {
    title: '你经常打断{P}的工人',
    fix: '工人动手前先说计划，大改动先让负责 AI / 用户确认；查清被打断的几次是方向错了还是太慢',
  },
  accept_skipped: {
    title: '{P}的事项经常没验收就关',
    fix: '负责 AI 关事项前先 mark_done 写清做完了什么、怎么验证的，系统核对后收尾关闭（核对不了的请用户看一眼）；有没合并的改动先处理掉',
  },
  help_rejected: {
    title: '{P}的求助经常被退回 / 没人接',
    fix: '求助时写清要什么、给谁、做完怎么回报；Awen 及时把求助分派给能办的事项或开新事项',
  },
  secretary_miss: {
    title: 'Awen 转话有遗漏',
    fix: '用户说“告诉 / 转给某个事项”时当场 relay_to_task，回复里说清转到了哪个事项；转不了的如实说',
  },
  user_repeat: {
    title: '你在 Awen 聊天里重复交代同一件事',
    fix: '收到交代当场执行（开事项 / 转给事项 / 记进记忆）并回一句办到了哪；用户又说一遍时先查上次为什么没办成',
  },
  tool_fail: {
    title: '负责 AI 经常调不动工具',
    fix: '查电脑端日志（agent-error.log 里 [supervisor] 工具 … 失败 的原文）和对应时间的负责 AI 轮次，找出工具丢失 / 发不到服务器的原因；必要时重启电脑端',
  },
};

export function proposalTitle(s: Signal): string {
  const r = RULES[s.kind];
  if (s.scope === 'project') return r.title.replace('{P}', `「${s.project}」`);
  const t = r.title.replace(/\{P\}的?/, '');
  if (s.scope === 'system') return t;
  // 秘书那边的：标题点明是秘书
  return r.secretaryTitle ?? (t.includes('Awen') ? t : `Awen：${t}`);
}

export function proposalFix(s: Signal): string {
  const r = RULES[s.kind];
  return s.scope === 'secretary' && r.secretaryFix ? r.secretaryFix : r.fix;
}

// ---------- 汇总出提案 ----------

export interface Candidate extends Signal {
  title: string;
  fix: string;
  /** 窗口里这类信号的次数 */
  count: number;
  /** 窗口里平均每天几次（追踪用的基线） */
  perDay: number;
  /** 涉及的来源 / 事项数 */
  sources: FrictionSource[];
  tasks: number;
  /** 最近几条的原话（新的在前） */
  examples: string[];
}

export interface Proposal {
  id: string;
  sig: string;
  kind: FrictionKind;
  scope: ProposalScope;
  project?: string;
  title: string;
  fix: string;
  count: number;
  perDay: number;
  /** 发出的时间、那条消息的 seq */
  at: number;
  seq?: number;
  /** pending 还没处理 / opened 开了事项 / ignored 忽略了 */
  status: 'pending' | 'opened' | 'ignored';
  actedAt?: number;
  taskId?: string;
  /** 已经在复盘里说过“变少了没有” */
  trendAt?: number;
}

const days = (ms: number) => Math.max(ms / DAY, 1 / 24);
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * 从摩擦记录汇总候选提案：按信号归类计数，最近提过的（quiet 里的签名）跳过；
 * 出现够 minCount 次的按次数排，最多 maxProposals 条；不够 minProposals 条时用只出现一次的补（前提是至少有一条反复出现的）。
 * 摩擦太少（少于 minTotal 条）或者没有反复出现的：返回空（不发）。
 */
export function buildCandidates(entries: FrictionEntry[], opts: { now: number; windowMs?: number; quiet?: Set<string> }): Candidate[] {
  const windowMs = opts.windowMs ?? REVIEW.windowMs;
  const list = entries.filter((e) => e.at >= opts.now - windowMs && e.at <= opts.now);
  if (list.length < REVIEW.minTotal) return [];
  const groups = new Map<string, { s: Signal; es: FrictionEntry[] }>();
  for (const e of list) {
    const s = signalOf(e);
    const g = groups.get(s.sig) ?? { s, es: [] };
    g.es.push(e);
    groups.set(s.sig, g);
  }
  const all = [...groups.values()]
    .filter((g) => !opts.quiet?.has(g.s.sig))
    .map(({ s, es }): Candidate => {
      const sorted = [...es].sort((a, b) => b.at - a.at);
      return {
        ...s,
        title: proposalTitle(s),
        fix: proposalFix(s),
        count: es.length,
        perDay: round1(es.length / days(windowMs)),
        sources: [...new Set(es.map((e) => e.source))],
        tasks: new Set(es.map((e) => e.taskId).filter(Boolean)).size,
        examples: [...new Set(sorted.map((e) => e.text))].slice(0, 3),
      };
    })
    // 次数多的在前；一样多的，最近发生的在前
    .sort((a, b) => b.count - a.count || latest(groups, b.sig) - latest(groups, a.sig));
  const strong = all.filter((c) => c.count >= REVIEW.minCount);
  if (!strong.length) return [];
  const out = strong.slice(0, REVIEW.maxProposals);
  for (const c of all) {
    if (out.length >= REVIEW.minProposals) break;
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

const latest = (groups: Map<string, { es: FrictionEntry[] }>, sig: string) => Math.max(0, ...(groups.get(sig)?.es.map((e) => e.at) ?? []));

// ---------- 追踪：这类信号之后变少了没有 ----------

export interface Trend {
  id: string;
  title: string;
  status: Proposal['status'];
  before: number;
  after: number;
  verdict: 'down' | 'same' | 'up';
}

/** 提案之后够久了、还没说过的：统计这类信号之后平均每天几次，和提案前比 */
export function trends(proposals: Proposal[], entries: FrictionEntry[], now: number, minMs = REVIEW.trendMinMs): Trend[] {
  const out: Trend[] = [];
  for (const p of proposals) {
    if (p.trendAt || now - p.at < minMs) continue;
    const since = p.at;
    const n = entries.filter((e) => e.at >= since && e.at <= now && signalOf(e).sig === p.sig).length;
    const after = round1(n / days(now - since));
    const verdict = after < p.perDay * 0.8 ? 'down' : after > p.perDay * 1.2 ? 'up' : 'same';
    out.push({ id: p.id, title: p.title, status: p.status, before: p.perDay, after, verdict });
  }
  return out;
}

const STATUS_LABEL: Record<Proposal['status'], string> = { pending: '没处理', opened: '开了事项', ignored: '忽略了' };
const VERDICT_LABEL: Record<Trend['verdict'], string> = { down: '变少了 👍', same: '差不多', up: '变多了 ⚠️' };

export function trendLine(t: Trend): string {
  return `- 「${t.title}」（${STATUS_LABEL[t.status]}）：之前平均每天 ${t.before} 次，之后 ${t.after} 次，${VERDICT_LABEL[t.verdict]}`;
}

// ---------- 状态（落盘） ----------

export interface ReviewRec {
  /** 上次复盘的时间（发没发都算） */
  at?: number;
  proposals?: Proposal[];
}
export type ReviewStateJSON = Record<string, ReviewRec>;

/** 每个账号上次复盘的时间、发过的提案（落盘：重启后不重复发、能接着追踪） */
export class ReviewState {
  private recs: ReviewStateJSON;
  dirty = false;
  constructor(state?: ReviewStateJSON) {
    this.recs = state && typeof state === 'object' && !Array.isArray(state) ? { ...state } : {};
  }
  get(acc: string): ReviewRec {
    return this.recs[acc] ?? {};
  }
  proposals(acc: string): Proposal[] {
    return this.get(acc).proposals ?? [];
  }
  /** 到没到复盘的时候 */
  due(acc: string, everyMs: number, now = Date.now()): boolean {
    if (everyMs <= 0) return false;
    const at = this.get(acc).at;
    return !at || now - at >= everyMs;
  }
  mark(acc: string, now = Date.now()) {
    this.recs[acc] = { ...this.get(acc), at: now };
    this.dirty = true;
  }
  /** 最近提过的信号（quietMs 内），这次不再提 */
  quiet(acc: string, now = Date.now(), quietMs = REVIEW.quietMs): Set<string> {
    return new Set(this.proposals(acc).filter((p) => now - p.at < quietMs).map((p) => p.sig));
  }
  add(acc: string, c: Candidate, now = Date.now()): Proposal {
    const p: Proposal = {
      id: crypto.randomUUID().slice(0, 12),
      sig: c.sig,
      kind: c.kind,
      scope: c.scope,
      ...(c.project ? { project: c.project } : {}),
      title: c.title,
      fix: c.fix,
      count: c.count,
      perDay: c.perDay,
      at: now,
      status: 'pending',
    };
    const r = this.get(acc);
    this.recs[acc] = { ...r, proposals: [...(r.proposals ?? []), p].slice(-REVIEW.keep) };
    this.dirty = true;
    return p;
  }
  find(acc: string, id: string): Proposal | undefined {
    return this.proposals(acc).find((p) => p.id === id);
  }
  update(acc: string, id: string, patch: Partial<Proposal>) {
    const p = this.find(acc, id);
    if (!p) return;
    Object.assign(p, patch);
    this.dirty = true;
  }
  toJSON(): ReviewStateJSON {
    return this.recs;
  }
}

// ---------- 消息怎么写 ----------

const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

/** 开头那条：这次有几条提案、过去几天的摩擦概况、上次提案之后的变化 */
export function headerText(p: { candidates: Candidate[]; entries: FrictionEntry[]; now: number; windowMs?: number; trends: Trend[] }): { title: string; detail: string } {
  const windowMs = p.windowMs ?? REVIEW.windowMs;
  const list = p.entries.filter((e) => e.at >= p.now - windowMs && e.at <= p.now);
  const byKind = new Map<FrictionKind, number>();
  for (const e of list) byKind.set(e.kind, (byKind.get(e.kind) ?? 0) + 1);
  const top = [...byKind]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([k, n]) => `${FRICTION_LABEL[k]} ${n}`)
    .join('、');
  const d = Math.max(1, Math.round(windowMs / DAY));
  const lines: string[] = [];
  if (p.candidates.length) lines.push(`过去 ${d} 天记下 ${list.length} 条摩擦（${top}）。下面每条点【开事项去改】就开一个事项交给负责 AI 去办，不想改的点【忽略】。`);
  if (p.trends.length) lines.push(`上次提案之后：\n${p.trends.map(trendLine).join('\n')}`);
  const title = p.candidates.length ? `每日复盘：${p.candidates.length} 条改进提案` : '每日复盘：上次提案之后的变化';
  return { title, detail: lines.join('\n\n') };
}

/** 一条提案的正文（标题另给） */
export function proposalDetail(c: Candidate, windowMs = REVIEW.windowMs): string {
  const d = Math.max(1, Math.round(windowMs / DAY));
  const who = c.sources.map((s) => SOURCE_LABEL[s]).join(' / ');
  const ex = c.examples.map((x) => `> ${clip(x, 80)}`).join('\n');
  return `${FRICTION_LABEL[c.kind]}：过去 ${d} 天 ${c.count} 次（${who}${c.tasks ? `，涉及 ${c.tasks} 个事项` : ''}）\n${ex}\n\n**建议**：${c.fix}${c.scope === 'secretary' ? '\n（开事项时会顺手把这条建议记进 Awen 规则）' : ''}`;
}

/** 点【开事项去改】时交给负责 AI 的说明 */
export function proposalBrief(p: Proposal, examples: string[]): string {
  const where =
    p.scope === 'secretary'
      ? '改的是 Awen：Awen 的提示词 / 工具（relay 的 secretary.ts、server.ts 里 Awen 相关的部分），以及 Awen 规则'
      : p.scope === 'project'
        ? `改的是项目「${p.project}」：它的代码、流程或项目规则`
        : '改的是 Awen 本身（负责 AI / 工人的流程）';
  return [
    `每日复盘提案：${p.title}`,
    `信号：${FRICTION_LABEL[p.kind]}，提案前平均每天 ${p.perDay} 次（统计窗口里共 ${p.count} 次）。`,
    examples.length ? `最近的例子：\n${examples.map((x) => `- ${x}`).join('\n')}` : '',
    `建议：${p.fix}`,
    `${where}。先查清原因，再动手改；做完说明改了什么。之后的复盘会统计这类信号有没有变少。`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
