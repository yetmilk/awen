// 识别做重的事项（12-23 用户定的）：开事项时和在跑的事项比一遍目标（只算文字，不调模型），相近的返回给 Awen，合并还是另开她定；
// 开好了记在事项上，她之后看这个事项时带着。规则都在这里，不依赖 server 状态；server.ts 只接线。
import type { OverlapLog } from '../../shared/overlap';
import type { TaskInfo, WorkLog } from '../../shared/protocol';

export const OVERLAP = {
  /** 目标相近：同一个项目 / 不同项目，到多少算相近（拿用户真实的 547 个事项校过：做重的那几对都在这上面，不相干的在下面） */
  near: 0.12, nearOther: 0.2,
  /** 这么像的先不开，把那件交回给 Awen 看 */
  same: 0.25,
  /** 一次最多列几个 */
  nearMax: 3,
  /** 快速查询的问题和在跑事项：同一个项目 / 不同项目，到多少先不开（拿用户真实的 294 次查询校过，见 nearQuery） */
  query: 0.18, queryOther: 0.3,
};

/** 电脑端的 quick_query 能带 independent（放行）才比，不然老版本拦下就再也开不了 */
export const QUICK_INDEPENDENT = 'quick_independent';

const one = (s: unknown, n: number) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
type Named = Pick<TaskInfo, 'no' | 'title'>;
const nameOf = (t: Named) => `${t.no ? '#' + t.no : ''}「${one(t.title, 40)}」`;

// ---- 目标像不像 ----

/** 快速查询转成的事项套的那几句、查询结论：不是目标本身 */
const BOILER = /接着(?:用户| Awen 自己开)的快速查询办[：:]|用户原话[：:]|查询结论[：:][\s\S]*/g;
/** 哪个事项里都有的词 */
const STOP = new Set(['事项', '用户', '修复', '上线', '部署', '核对', '排查', '优化', '项目', '完成', '然后', '进行', '需要', '合进', '并核', '目标']);
type Vec = Map<string, number>;

/** 切成词：英文、编号按词，中文按两个字一切 */
function terms(s: unknown): Vec {
  const out: Vec = new Map();
  const add = (k: string) => { if (!STOP.has(k)) out.set(k, (out.get(k) ?? 0) + 1); };
  for (const w of String(s ?? '').replace(BOILER, ' ').toLowerCase().replace(/https?:\/\/\S+|[0-9a-f]{8}-[0-9a-f-]{20,}/g, ' ').match(/#\d+|[a-z][a-z0-9_]+|\p{Script=Han}+/gu) ?? []) {
    if (/\p{Script=Han}/u.test(w)) for (let i = 0; i < w.length - 1; i++) add(w.slice(i, i + 2));
    else add(w);
  }
  return out;
}
type Goalish = Pick<TaskInfo, 'title' | 'goal'>;
/** 标题里的词算两份：长长的目标不把标题淹掉 */
function vec(t: Goalish): Vec {
  const title = terms(t.title), goal = terms(String(t.goal ?? '').slice(0, 600)), v: Vec = new Map();
  for (const k of new Set([...title.keys(), ...goal.keys()])) v.set(k, (title.has(k) ? 2 : 0) + (goal.has(k) ? 1 : 0));
  return v;
}

export interface Near { task: TaskInfo; score: number; same: boolean }
/**
 * 和 target 目标相近的在跑事项，像的在前。少见的词分量重（按这个账号所有事项里有几个用到它算），
 * 大家都写的“只读查一下”之类几乎不算。same：像到该先问一句是不是同一件。
 */
export function nearTasks(target: Goalish & { id?: string }, all: readonly TaskInfo[], sameProject: (t: TaskInfo) => boolean): Near[] {
  return scored(target, all).map(({ task, score, both }) => {
    const mine = sameProject(task);
    return { task, score, same: mine && score >= OVERLAP.same && both >= 5, ok: both >= 2 && score >= (mine ? OVERLAP.near : OVERLAP.nearOther) };
  }).filter(r => r.ok).sort((a, b) => b.score - a.score).slice(0, OVERLAP.nearMax).map(({ ok: _, ...r }) => r);
}
/** 每个在跑事项和 target 有多像；both：有几个词两边都有 */
function scored(target: Goalish & { id?: string }, all: readonly TaskInfo[]): { task: TaskInfo; score: number; both: number }[] {
  const pool = all.filter(t => t.direct && t.status !== 'closed' && t.id !== target.id);
  if (!pool.length) return [];
  const vecs = new Map(all.map(t => [t.id, vec(t)])), df = new Map<string, number>();
  for (const v of vecs.values()) for (const k of v.keys()) df.set(k, (df.get(k) ?? 0) + 1);
  // +60：新账号没几个事项时，两个事项都有的词也不至于被当成“到处都有”
  const weight = (k: string) => Math.log((all.length + 60) / ((df.get(k) ?? 0) + 1));
  const size = (v: Vec) => Math.sqrt([...v].reduce((n, [k, c]) => n + (c * weight(k)) ** 2, 0)) || 1;
  const x = vec(target), nx = size(x);
  return pool.map(task => {
    const y = vecs.get(task.id)!, both = [...x.keys()].filter(k => y.has(k));
    return { task, score: both.reduce((n, k) => n + x.get(k)! * y.get(k)! * weight(k) ** 2, 0) / (nx * size(y)), both: both.length };
  });
}

// ---- 开快速查询前 ----

/** 主要在说哪个单子：只提了一个编号就是它；提了几个的，出现两次以上、又最多的那个。一串编号（挑单时排除的、举例的）不算 */
export function mainTicket(s: string): string | undefined {
  const n = new Map<string, number>();
  for (const [k] of s.matchAll(/#\d+/g)) n.set(k, (n.get(k) ?? 0) + 1);
  const [a, b] = [...n].sort((x, y) => y[1] - x[1]);
  return a && (!b || (a[1] >= 2 && a[1] > b[1])) ? a[0] : undefined;
}
/**
 * 和要查的问题相近的在跑事项，像的在前。两条路：字面像；或者问的那个单子，正是事项的标题、目标或最近一次进度在说的
 * （问题里命令、版本号多，光比文字会漏：问 #2080 上线没有，在跑事项最近报的是“#2080 等同事更新镜像”）。
 * sameProject 返回 undefined：不知道问的是哪个项目，单子编号照认，文字要更像才算。now：事项最近一次进度。
 */
export function nearQuery(question: string, all: readonly TaskInfo[], sameProject: (t: TaskInfo) => boolean | undefined, now: (t: TaskInfo) => string | undefined = t => t.statusText): Near[] {
  const ticket = mainTicket(question);
  return scored({ title: '', goal: question }, all).map(({ task, score, both }) => {
    const mine = sameProject(task);
    const named = !!ticket && mine !== false && [task.title, task.goal, now(task)].some(s => mainTicket(s ?? '') === ticket);
    return { near: { task, score, same: true }, named, ok: named || (both >= 5 && score >= (mine ? OVERLAP.query : OVERLAP.queryOther)) };
  }).filter(r => r.ok).sort((a, b) => Number(b.named) - Number(a.named) || b.near.score - a.near.score).slice(0, OVERLAP.nearMax).map(r => r.near);
}

/** create_task、quick_query 返回给她看的 */
export const similarView = (list: readonly Near[], now?: (t: TaskInfo) => string | undefined) => list.map(({ task: t }) => ({ taskId: t.id, no: t.no, title: t.title, goal: one(t.goal, 200), status: one(now ? now(t) : t.statusText, now ? 200 : 80) || t.status }));

export interface OverlapDeps {
  tasks: { list(acc: string): TaskInfo[]; get(acc: string, id: string): TaskInfo | undefined; lead(acc: string, id: string, patch: { workLog: WorkLog }): unknown };
  /** 哪个项目（同一个仓库在不同电脑上算一个）；普通对话没有 */
  project(acc: string, t: TaskInfo): string | undefined;
  /** 最近一次进度：正在跑的事项 statusText 是空的（一开跑就清掉），要从执行会话里找 */
  now(acc: string, t: TaskInfo): string | undefined;
}

export class Overlap {
  constructor(private d: OverlapDeps) {}

  private save(acc: string, id: string, p: Partial<OverlapLog>) { const w = this.d.tasks.get(acc, id)?.workLog ?? { actions: [] }; this.d.tasks.lead(acc, id, { workLog: { ...w, overlap: { ...w.overlap, ...p } } }); }
  private live(acc: string, id: string) { const t = this.d.tasks.get(acc, id); return t?.direct && t.status !== 'closed' && t.sessionIds[0] ? t : undefined; }

  /** 还没开：和在跑的比一遍 */
  near(acc: string, target: Goalish & { id?: string }, project: string | undefined): Near[] {
    return nearTasks(target, this.d.tasks.list(acc), t => !!project && this.d.project(acc, t) === project);
  }
  /** 还没开查询：问题和在跑的比一遍；project 空着 = 不知道是哪个项目 */
  nearQuery(acc: string, question: string, project: string | undefined): Near[] {
    return nearQuery(question, this.d.tasks.list(acc), t => project ? this.d.project(acc, t) === project : undefined, t => this.d.now(acc, t));
  }
  /** 开好了（不管谁开的）：相近的记在事项上，她之后看这个事项时带着 */
  opened(acc: string, id: string): Near[] {
    const t = this.live(acc, id);
    if (!t) return [];
    const near = this.near(acc, t, this.d.project(acc, t));
    if (near.length) this.save(acc, id, { near: near.map(n => n.task.id) });
    return near;
  }
  /** 她照看这个事项时附上的事实 */
  facts(acc: string, t: TaskInfo): string[] {
    const near = (t.workLog?.overlap?.near ?? []).filter(id => !t.related?.includes(id)).flatMap(id => this.live(acc, id) ?? []);
    return near.length ? [`和它目标相近的在跑事项：${near.map(nameOf).join('、')}`] : [];
  }
}
