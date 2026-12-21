// 摩擦记录：系统自动记下“这里不顺”的信号（同一问题反复问你、事项 / 工人很久没动静、合并推送失败、你纠正或打断、关闭时没验收、求助被退回、秘书转话遗漏……）。
// 每条带事项 / 来源（负责 AI、秘书、工人、系统）/ 项目和时间，按账号存在 DATA_DIR/friction/<账号 id>.json（0600），可以按条件查询、按维度汇总。
// 用途：负责 AI 写“这次学到的”时参考（输入里带本事项的摩擦）；以后的定期复盘（第 2 块）直接用 query / summary。
// 这里只有存储和纯函数（方便测试）；在哪里记、什么时候扫“很久没动静”在 server.ts 里。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** 环境变量里的数（测试时调小） */
const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const FRICTION = {
  /** 每个账号最多留多少条（旧的丢掉） */
  maxEntries: 2000,
  /** 最多留多久 */
  keepMs: 90 * 24 * 3600_000,
  /** 同一个 key 多久内只记一次 */
  dedupeMs: num('FRICTION_DEDUPE_MS', 24 * 3600_000),
  /** 负责 AI / 工人问你的问题：多久内问了差不多的算“重复问” */
  repeatAskMs: num('FRICTION_REPEAT_ASK_MS', 6 * 3600_000),
  /** 你在秘书聊天里说的话：多久内说了差不多的算“重复交代” */
  userRepeatMs: num('FRICTION_USER_REPEAT_MS', 24 * 3600_000),
  /** 多像算“差不多”（字的二元组 Dice 系数） */
  similar: 0.6,
  /** 事项多久没有任何动静算卡住 */
  taskStallMs: num('FRICTION_TASK_STALL_MS', 2 * 3600_000),
  /** 工人显示“运行中”但多久没有新事件算卡住 */
  workerStallMs: num('FRICTION_WORKER_STALL_MS', 30 * 60_000),
  /** 多久扫一次“很久没动静” */
  scanMs: num('FRICTION_SCAN_MS', 5 * 60_000),
  /** 一条的文字最多多少字 */
  textMax: 300,
};

/**
 * 信号种类：
 * repeat_ask 同一问题短时间重复问用户 / stall 事项或工人很久没动静 / ship_fail 提交合并推送部署失败或冲突 /
 * user_correct 用户纠正 / user_interrupt 用户打断（停止工人）/ accept_skipped 事项关闭时验收被跳过 /
 * help_rejected 求助被退回或没人接 / secretary_miss 秘书转话遗漏 / user_repeat 用户在秘书聊天里重复交代同一件事
 */
export type FrictionKind =
  | 'repeat_ask'
  | 'stall'
  | 'ship_fail'
  | 'user_correct'
  | 'user_interrupt'
  | 'accept_skipped'
  | 'help_rejected'
  | 'secretary_miss'
  | 'user_repeat'
  /** 负责 AI 一轮里调不动 errand 工具（toolfail.ts） */
  | 'tool_fail';
export const FRICTION_KINDS: FrictionKind[] = ['repeat_ask', 'stall', 'ship_fail', 'user_correct', 'user_interrupt', 'accept_skipped', 'help_rejected', 'secretary_miss', 'user_repeat', 'tool_fail'];

/** 跟谁有关：负责 AI / 秘书 / 工人 / 系统自己 */
export type FrictionSource = 'lead' | 'secretary' | 'worker' | 'system';
export const FRICTION_SOURCES: FrictionSource[] = ['lead', 'secretary', 'worker', 'system'];

export const FRICTION_LABEL: Record<FrictionKind, string> = {
  repeat_ask: '重复问用户',
  stall: '很久没动静',
  ship_fail: '提交 / 合并 / 推送 / 部署失败',
  user_correct: '用户纠正',
  user_interrupt: '用户打断',
  accept_skipped: '关闭时没验收',
  help_rejected: '求助被退回',
  secretary_miss: 'Awen 转话遗漏',
  user_repeat: '用户重复交代',
  tool_fail: '负责 AI 调不动工具',
};
export const SOURCE_LABEL: Record<FrictionSource, string> = { lead: '负责 AI', secretary: 'Awen', worker: '工人', system: '系统' };

export interface FrictionEntry {
  id: string;
  at: number;
  kind: FrictionKind;
  source: FrictionSource;
  /** 一句话（发生了什么） */
  text: string;
  taskId?: string;
  /** 工人会话 id */
  sessionId?: string;
  /** 项目名（教训按项目归类时用） */
  project?: string;
  /** 去重用：同一个 key 在 dedupeMs 内只记一次 */
  key?: string;
}

export type FrictionInput = Omit<FrictionEntry, 'id' | 'at'> & { at?: number };

export interface FrictionQuery {
  since?: number;
  until?: number;
  kinds?: FrictionKind[];
  sources?: FrictionSource[];
  taskId?: string;
  project?: string;
  /** 最多几条（新的在前），默认 100，最多 1000 */
  limit?: number;
}

/** 汇总（给第 2 块定期复盘用）：按种类、来源、事项、项目计数 */
export interface FrictionSummary {
  since?: number;
  until?: number;
  total: number;
  byKind: Partial<Record<FrictionKind, number>>;
  bySource: Partial<Record<FrictionSource, number>>;
  byTask: { taskId: string; count: number; kinds: FrictionKind[] }[];
  byProject: { project: string; count: number }[];
}

const safeId = (acc: string) => {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(acc)) throw new Error('账号 id 不合法');
  return acc;
};

const oneLine = (t: unknown, max: number) =>
  String(t ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export class FrictionStore {
  private dir: string;
  private cache = new Map<string, FrictionEntry[]>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'friction');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  private file(acc: string) {
    return path.join(this.dir, `${safeId(acc)}.json`);
  }

  /** 这个账号的全部记录（旧的在前） */
  list(acc: string): FrictionEntry[] {
    let l = this.cache.get(acc);
    if (!l) {
      try {
        l = JSON.parse(fs.readFileSync(this.file(acc), 'utf8')) as FrictionEntry[];
        if (!Array.isArray(l)) l = [];
      } catch {
        l = [];
      }
      this.cache.set(acc, l);
    }
    return l;
  }

  private save(acc: string, now: number) {
    const f = this.file(acc);
    const l = this.list(acc).filter((e) => now - e.at < FRICTION.keepMs);
    const kept = l.slice(-FRICTION.maxEntries);
    this.cache.set(acc, kept);
    fs.writeFileSync(f + '.tmp', JSON.stringify(kept), { mode: 0o600 });
    fs.renameSync(f + '.tmp', f);
    try {
      fs.chmodSync(f, 0o600);
    } catch {
      /* Windows */
    }
  }

  /** 记一条。有 key 而且 dedupeMs 内记过同一个 key 的就不记，返回 undefined */
  record(acc: string, input: FrictionInput): FrictionEntry | undefined {
    if (!FRICTION_KINDS.includes(input.kind) || !FRICTION_SOURCES.includes(input.source)) return undefined;
    const now = input.at ?? Date.now();
    const l = this.list(acc);
    if (input.key && l.some((e) => e.key === input.key && now - e.at < FRICTION.dedupeMs)) return undefined;
    const e: FrictionEntry = {
      id: crypto.randomUUID(),
      at: now,
      kind: input.kind,
      source: input.source,
      text: oneLine(input.text, FRICTION.textMax) || FRICTION_LABEL[input.kind],
      ...(input.taskId ? { taskId: String(input.taskId) } : {}),
      ...(input.sessionId ? { sessionId: String(input.sessionId) } : {}),
      ...(input.project ? { project: oneLine(input.project, 80) } : {}),
      ...(input.key ? { key: String(input.key).slice(0, 200) } : {}),
    };
    l.push(e);
    this.save(acc, now);
    return e;
  }

  /** 按条件查（新的在前） */
  query(acc: string, q: FrictionQuery = {}): FrictionEntry[] {
    const limit = Math.max(1, Math.min(1000, Math.floor(q.limit ?? 100)));
    const out: FrictionEntry[] = [];
    const l = this.list(acc);
    for (let i = l.length - 1; i >= 0 && out.length < limit; i--) {
      const e = l[i];
      if (q.since != null && e.at < q.since) continue;
      if (q.until != null && e.at >= q.until) continue;
      if (q.kinds?.length && !q.kinds.includes(e.kind)) continue;
      if (q.sources?.length && !q.sources.includes(e.source)) continue;
      if (q.taskId && e.taskId !== q.taskId) continue;
      if (q.project && e.project !== q.project) continue;
      out.push(e);
    }
    return out;
  }

  /** 汇总（since / until 之间的全部记录） */
  summary(acc: string, q: Pick<FrictionQuery, 'since' | 'until'> = {}): FrictionSummary {
    return summarize(this.query(acc, { ...q, limit: 1000 }), q);
  }

  /** 有记录的账号 */
  accounts(): string[] {
    try {
      return fs
        .readdirSync(this.dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5))
        .filter((a) => /^[A-Za-z0-9_-]{1,80}$/.test(a));
    } catch {
      return [];
    }
  }
}

export function summarize(list: FrictionEntry[], q: Pick<FrictionQuery, 'since' | 'until'> = {}): FrictionSummary {
  const byKind: FrictionSummary['byKind'] = {};
  const bySource: FrictionSummary['bySource'] = {};
  const tasks = new Map<string, { count: number; kinds: Set<FrictionKind> }>();
  const projects = new Map<string, number>();
  for (const e of list) {
    byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
    bySource[e.source] = (bySource[e.source] ?? 0) + 1;
    if (e.taskId) {
      const t = tasks.get(e.taskId) ?? { count: 0, kinds: new Set() };
      t.count++;
      t.kinds.add(e.kind);
      tasks.set(e.taskId, t);
    }
    if (e.project) projects.set(e.project, (projects.get(e.project) ?? 0) + 1);
  }
  return {
    ...(q.since != null ? { since: q.since } : {}),
    ...(q.until != null ? { until: q.until } : {}),
    total: list.length,
    byKind,
    bySource,
    byTask: [...tasks].map(([taskId, v]) => ({ taskId, count: v.count, kinds: [...v.kinds] })).sort((a, b) => b.count - a.count),
    byProject: [...projects].map(([project, count]) => ({ project, count })).sort((a, b) => b.count - a.count),
  };
}

// ---------- 判断用的纯函数 ----------

/** 比较用的文字：去掉标点、空白、Markdown 符号，小写 */
export function normText(t: unknown): string {
  return String(t ?? '')
    .toLowerCase()
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** 两段话有多像（0–1）：字的二元组 Dice 系数；太短的（少于 4 个字）只认完全一样 */
export function similarity(a: unknown, b: unknown): number {
  const x = normText(a);
  const y = normText(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 4 || y.length < 4) return 0;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };
  const gx = grams(x);
  const gy = grams(y);
  let both = 0;
  for (const [g, n] of gx) both += Math.min(n, gy.get(g) ?? 0);
  return (2 * both) / (x.length - 1 + (y.length - 1));
}

/** 在 earlier（[时间, 文字]）里找 window 内和 text 差不多的那条（最近的） */
export function findSimilar(text: string, earlier: { at: number; text: string }[], now: number, windowMs: number, min = FRICTION.similar) {
  if (normText(text).length < 6) return undefined; // “好的”“继续”这种短话不算
  for (let i = earlier.length - 1; i >= 0; i--) {
    const e = earlier[i];
    if (now - e.at > windowMs) break;
    if (similarity(text, e.text) >= min) return e;
  }
  return undefined;
}

/**
 * 工人之前几轮问过你的（needs_decision / blocked 的 report）：给“重复问”比对用。
 * 只算这一轮开始之前的——同一轮里工人把 report_status 连调两次（用户只收到一个问题）不算重复问。
 * events 按时间顺序；最后一条 report 是这一轮的，这一轮从它前面最近的 user（你 / 负责 AI 发的话）或 result（上一轮结束）之后算起。
 */
export function earlierTurnAsks(events: { kind: string; ts: number; status?: string; text?: string }[]): { at: number; text: string }[] {
  let last = -1;
  for (let i = events.length - 1; i >= 0; i--) if (events[i].kind === 'report') { last = i; break; }
  if (last < 0) return [];
  let start = 0;
  for (let i = last - 1; i >= 0; i--) if (events[i].kind === 'user' || events[i].kind === 'result') { start = i; break; }
  return events
    .slice(0, start)
    .filter((e) => e.kind === 'report' && (e.status === 'needs_decision' || e.status === 'blocked'))
    .map((e) => ({ at: e.ts, text: String(e.text ?? '') }));
}

/** 用户在纠正（“不对”“我说的是……”“怎么又……”“说过了”） */
const CORRECT_RE =
  /^\s*(不对|不是的?|错了|搞错|弄错)|不是这样|不是这个|搞错了|弄错了|理解错|理解反|我说的是|我是说|我要的是|我说过|说过了|跟你说过|刚才说了|刚说过|之前说过|早就说|怎么又|又(搞|弄|做)错|还是不对|还是错|没听懂|不要这样|别这样|重新(来|做)|你没(转|告诉|带)/;
export function isCorrection(text: unknown): boolean {
  const t = String(text ?? '').trim();
  if (!t || t.length > 2000) return false;
  return CORRECT_RE.test(t.slice(0, 300));
}

/** 用户说秘书没把话带到（“我不是让你告诉 X 了吗”“你没转”“说过了怎么还……”） */
const MISS_RE = /(没(转|告诉|带到|传|说给)|不是让你(转|告诉|跟|带)|让你(转|告诉|跟).{0,20}(了吗|没有|呢)|我(刚|已经|之前)?(说|交代)过|说过了|又忘了|忘了转)/;
export function isRelayMiss(text: unknown): boolean {
  const t = String(text ?? '').trim();
  return !!t && MISS_RE.test(t.slice(0, 300));
}

/** 用户让秘书把话转给某个事项（“告诉登录事项……”“把这个转给它”“跟 A 事项说一声”）；“告诉我”“转给你”不算 */
const RELAY_ASK_RE = /(告诉|转给|转告|转达|传给|带话给|通知)(?![我你])[^。！？?\n]{0,20}(事项|负责\s*AI)|跟(?![我你])[^。！？?\n]{0,20}(事项|负责\s*AI)(说|讲)|把[^。！？?\n]{1,60}(告诉|转给|转告|转达|传给)(?![我你])./;
export function isRelayAsk(text: unknown): boolean {
  const t = String(text ?? '').trim();
  return !!t && RELAY_ASK_RE.test(t.slice(0, 500));
}

/** 一条摩擦给 AI 看的一行（不带 id） */
export function frictionLine(e: FrictionEntry, fmt: (at: number) => string): string {
  return `- ${fmt(e.at)} · ${FRICTION_LABEL[e.kind]}（${SOURCE_LABEL[e.source]}）：${e.text}`;
}
