// 叫醒 Awen 看待办（12-21 待办智能排期，方案见 docs/proposals/awen-todo-plan/）：
// 以前待办到点只推送手机，Awen 只有“回头看”（挂在事项上）能定时醒来。这里管三种叫醒：
//  - 定时：Awen 用 set_wake 挂的（每天几点 / 某个时间），节奏写在用户的规矩里，系统不替她定；
//  - 待办到点：待办上设的 wake（usertodos.ts 的 tick 报上来）；
//  - 有变化：前置做完、关联事项做完待关闭 / 关闭、用户改了截止时间……攒一会儿合成一次。
// 叫醒 = 记一件“要 Awen 看”的事，server.ts 叫醒她跑一轮带工具的聊天轮（和 awentodo.ts 一样的路），
// 这一轮不算用户说的话。这一轮正常结束就算看过了；出错再交一轮，还不行就丢掉（下次定时还会来）。
//
// 只放规则和表（接线在 server.ts）。防失控上限：Awen 自主定时最多 maxWakes 个；“有变化”一天最多叫 eventMax 次。
import { MORNING, WEEKLY } from './starterwakes';
import { REVIEW_WAKE } from './together';
import fs from 'node:fs';
import path from 'node:path';
import { ASK_WAKE_HELP } from './askwake';
import { CRON, cronAt, cronDaily, cronText, parseCron, type CronSpec } from './cron';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v > 0 ? v : def;
};

export const WAKE = {
  maxWakes: 20,
  /** 自主回查达到这个数时，在 set_wake 返回里附带已有周期定时候选，提醒合并/复用 */
  nearMax: 16,
  /** “有变化”攒多久合成一次 */
  eventDelayMs: num('TODO_EVENT_DELAY_MS', 5 * 60_000),
  /** “有变化”一天最多叫几次 */
  eventMax: 6,
  /** 用户自己刚加的待办：攒几秒（他可能连着加几条）就叫她来排，一天最多叫几次（超了照“有变化”攒） */
  addDelayMs: num('TODO_ADD_DELAY_MS', 12_000),
  addMax: 30,
  /** 一次最多带几条变化 */
  eventLines: 10,
  /** 到点后这么久才发现（relay 停过）就不补叫 */
  lateMs: 2 * 3600_000,
  /** 出错再交几轮 */
  tries: 2,
  noteMax: 300,
};

/** 定时的归属：todo 跟待办有关（待办页弹窗也列）；watch 事项复查；other 其他提醒（只在设置 › 自动唤醒里列） */
export type WakeKind = 'todo' | 'other' | 'watch';
/** 旧数据没写 kind：挂在待办上的、备注里说待办的算 todo，其他算 other（只给 12-21 之前挂的用） */
export const wakeKindOf = (w: { kind?: WakeKind; todoId?: string; note?: string }): WakeKind =>
  w.kind === 'todo' || w.kind === 'other' || w.kind === 'watch' ? w.kind : w.todoId || /待办/.test(w.note ?? '') ? 'todo' : 'other';

export type WakeSource = 'user' | 'awen' | 'system' | 'legacy';
export interface WakeMergeCandidate {
  id: string;
  source: WakeSource;
  repeat: string;
  note: string;
}
export interface WakeQuotaInfo {
  used: number;
  max: number;
  legacy: number;
  near: boolean;
  full: boolean;
  mergeCandidates: WakeMergeCandidate[];
}
export class WakeQuotaError extends Error {
  constructor(msg: string) { super(msg); this.name = 'WakeQuotaError'; }
}
// 只在读旧存档时认系统固定 id。旧记录的展示分类、周期和消息去向都不能证明是谁要求的。
function storedSource(w: Wake): WakeSource {
  if (w.source === 'user' || w.source === 'system' || w.source === 'awen') return w.source;
  return [MORNING, WEEKLY, REVIEW_WAKE].includes(w.id) ? 'system' : 'legacy';
}
export const isCountedWake = (w: Pick<Wake, 'source' | 'daily' | 'cron' | 'at' | 'lastFired'>) =>
  w.source !== 'system' && w.source !== 'user' && (!!w.daily || !!w.cron || (w.at != null && w.lastFired == null));
const counted = isCountedWake;
function checkCapacity(wakes: Wake[], incoming: Wake, old?: Wake) {
  if (counted(incoming) && !(old && counted(old)) && wakes.filter(counted).length >= WAKE.maxWakes)
    throw new WakeQuotaError(`Awen 自主回查最多挂 ${WAKE.maxWakes} 个（含来源未核实的旧定时），可先并入已有周期定时、清理过期回查，或带用户明确要求的 user_request 原话`);
}
/** 当前自主名额统计 + 可复用/合并的周期定时精简候选（占名额的周期定时优先） */
export function wakeQuotaInfo(wakes: Wake[]): WakeQuotaInfo {
  const used = wakes.filter(counted).length;
  const legacy = wakes.filter(w => w.source === 'legacy').length;
  const mergeCandidates: WakeMergeCandidate[] = wakes
    .filter(w => (w.daily || w.cron) && counted(w))
    .sort((a, b) => (a.source === 'legacy' ? 1 : 0) - (b.source === 'legacy' ? 1 : 0))
    .map(w => ({ id: w.id, source: w.source ?? 'awen', repeat: repeatText(w), note: str(w.note, 50) }));
  return { used, max: WAKE.maxWakes, legacy, near: used >= WAKE.nearMax, full: used >= WAKE.maxWakes, mergeCandidates };
}

export interface Wake {
  source?: WakeSource;
  id: string;
  kind?: WakeKind;
  /** 每天几点（HH:MM，账号时区） */
  daily?: string;
  /** 标准 5 段 cron（分 时 日 月 周，账号时区）；“每天某个钟点”的存成 daily */
  cron?: string;
  /** 某个时间（毫秒） */
  at?: number;
  /** 挂在哪条待办上（只是记着，醒来时带上） */
  todoId?: string;
  taskId?: string;
  note: string;
  /** 上次叫的那个时间点 */
  lastFired?: number;
  createdAt: number;
  /** 最近一次挂 / 改的时间：重复的不补这之前已经过了的那次（旧数据没有就按 createdAt） */
  setAt?: number;
  /** 12-24 以前的：给用户看的半句（现在不写，找是哪个事项时还看一眼） */
  say?: string;
  /** 用户让她到点告诉他的：到点后说的话进聊天（chatprocess.ts） */
  user?: boolean;
}


/** 要 Awen 看的一件 */
export interface WakeDue {
  id: string;
  /** ask：「待你处理」的卡片到点还没处理 / 系统直接挂的要她看一眼（askwake.ts） */
  kind: 'timer' | 'todo' | 'change' | 'now' | 'ask';
  /** ask 时：哪张卡（AskCard.key） */
  ask?: string;
  /** 几点该叫的 */
  at: number;
  note: string;
  todoId?: string;
  taskId?: string;
  tries: number;
  /** timer 的归属（todo / change 都是待办） */
  about?: WakeKind;
  say?: string;
  user?: boolean;
}

type Acc = { wakes: Wake[]; due: WakeDue[]; changes: { text: string; at: number; add?: string }[]; events: { day: string; n: number; adds?: number }; seq: number };

const str = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** 账号时区里 ts 这一刻的日期和分钟 */
function wall(ts: number, tz: string): { day: string; min: number } {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(new Date(ts)).map(x => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, min: (+p.hour % 24) * 60 + +p.minute };
  } catch {
    const d = new Date(ts);
    return { day: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
}

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;

/** 重复的定时（每天 / cron）的规则 */
const specs = new Map<string, CronSpec | undefined>();
function specOf(w: { daily?: string; cron?: string }): CronSpec | undefined {
  const expr = w.cron ? w.cron : w.daily ? (([h, m]) => `${m} ${h} * * *`)(w.daily.split(':').map(Number)) : '';
  if (!expr) return undefined;
  if (!specs.has(expr)) {
    let c: CronSpec | undefined;
    try { c = parseCron(expr); } catch {}
    if (specs.size > 500) specs.clear();
    specs.set(expr, c);
  }
  return specs.get(expr);
}

/** 重复的定时在 now 附近的那一次：dir -1 是 now 及之前最近的，+1 是 now 之后最近的 */
export function repeatAt(w: { daily?: string; cron?: string }, now: number, tz: string, dir: -1 | 1, maxDays?: number): number | undefined {
  const c = specOf(w);
  return c ? cronAt(c, now, tz, dir, maxDays) : undefined;
}

/** 每天 HH:MM 在 now 之前最近的那一次（毫秒）：今天的到了就是今天的，没到就是昨天的 */
export function lastDaily(hhmm: string, now: number, tz: string): number {
  return repeatAt({ daily: hhmm }, now, tz, -1)!;
}

/** 下一次叫的时间（毫秒）：重复的算下一次，某个时间的就是它 */
export function nextAt(w: { daily?: string; cron?: string; at?: number }, now: number, tz: string): number | undefined {
  return w.daily || w.cron ? repeatAt(w, now, tz, 1) : w.at;
}

/** 给人看的周期：每天 09:00 / 每周一 18:00 / 工作日 09:30 / 每月 1 号 10:00 / 每 2 小时 */
export function repeatText(w: { daily?: string; cron?: string }): string {
  if (w.daily) return `每天 ${w.daily}`;
  const c = specOf(w);
  return c ? cronText(c) : w.cron ? `按 cron「${w.cron}」` : '';
}

export class TodoWakes {
  private by = new Map<string, Acc>();
  constructor(private dir: string | null) {}

  private load(acc: string): Acc {
    let a = this.by.get(acc);
    if (a) return a;
    a = { wakes: [], due: [], changes: [], events: { day: '', n: 0 }, seq: 0 };
    if (this.dir) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(this.dir, acc + '.json'), 'utf8'));
        if (Array.isArray(j.wakes)) a = { wakes: j.wakes.filter((w: Wake) => w && (w.daily || w.cron || (w.at != null && w.lastFired == null))).map((w: Wake) => ({ ...w, source: storedSource(w), kind: wakeKindOf(w) })), due: Array.isArray(j.due) ? j.due : [], changes: Array.isArray(j.changes) ? j.changes : [], events: j.events ?? { day: '', n: 0 }, seq: Number(j.seq) || 0 };
      } catch {}
    }
    this.by.set(acc, a);
    return a;
  }
  private save(acc: string) {
    if (!this.dir) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const f = path.join(this.dir, acc + '.json');
      fs.writeFileSync(f + '.tmp', JSON.stringify(this.load(acc)));
      fs.renameSync(f + '.tmp', f);
    } catch (err) {
      console.warn('[todowake] 存盘失败', err);
    }
  }
  accounts(): string[] {
    if (this.dir) {
      try {
        for (const f of fs.readdirSync(this.dir)) if (f.endsWith('.json')) this.load(f.slice(0, -5));
      } catch {}
    }
    return [...this.by.keys()];
  }

  list(acc: string): Wake[] {
    return this.load(acc).wakes;
  }

  /** 挂一个定时（daily 每天几点 / at 某个时间）；同一个 id 再挂是改 */
  set(acc: string, w: { id?: string; daily?: string; cron?: string; at?: number; todoId?: string; taskId?: string; kind?: string; note: string; user?: boolean }, now: number, o: { system?: true; source?: 'user' | 'awen' } = {}): Wake {
    const a = this.load(acc);
    const note = str(w.note, WAKE.noteMax);
    if (!note) throw new Error('note 不能为空：写醒来要看什么');
    let daily = w.daily ? String(w.daily).trim() : undefined;
    if (daily != null && !HHMM.test(daily)) throw new Error(`daily 写成 HH:MM（例如 09:00）：${daily}`);
    const spec = w.cron != null && String(w.cron).trim() !== '' ? parseCron(String(w.cron)) : undefined;
    let cron = spec?.expr;
    const at = Number(w.at) > 0 ? Number(w.at) : undefined;
    if ([daily, cron, at].filter(x => x != null).length > 1) throw new Error('daily、cron、at 只能写一个');
    if (!daily && !cron && !at) throw new Error('要写 daily（每天几点）、cron（5 段 cron）或者 at（某个时间）');
    if (at != null && at <= now) throw new Error('at 已经过了');
    // 就是每天某个钟点的 cron：存成 daily
    if (spec && cronDaily(spec)) { daily = cronDaily(spec); cron = undefined; }
    const id = str(w.id, 40);
    const old = id ? a.wakes.find(x => x.id === id) : undefined;
    if (w.kind != null && w.kind !== '' && w.kind !== 'todo' && w.kind !== 'other' && w.kind !== 'watch') throw new Error(`kind 只能是 todo、watch 或 other：${w.kind}`);
    const kind: WakeKind = w.kind === 'todo' || w.kind === 'other' || w.kind === 'watch' ? w.kind : old?.kind ?? (w.todoId ? 'todo' : 'other');
    // 只改时间的沿用原来那半句；备注换了的不沿用（对不上了）
    const say = old?.note === note ? old.say : undefined;
    const hhmm = daily ? daily.padStart(5, '0') : undefined;
    const x: Wake = {
      source: o.system ? 'system' : old?.source === 'system' && o.source === 'awen' ? 'system' : o.source ?? old?.source ?? 'awen',
      id: old?.id ?? (id || 'wk' + (++a.seq).toString(36) + now.toString(36).slice(-3)),
      kind,
      taskId: w.taskId ?? old?.taskId,
      ...(hhmm ? { daily: hhmm } : cron ? { cron } : { at }),
      ...(w.todoId ? { todoId: str(w.todoId, 40) } : {}),
      note,
      ...(say ? { say } : {}),
      ...((w.user ?? old?.user) != null ? { user: w.user ?? old?.user } : {}),
      createdAt: old?.createdAt ?? now,
    };
    checkCapacity(a.wakes, x, old);
    // 周期没变（只改备注 / 归类）：照旧算，不丢正好到点那次；变了才从现在起算
    if (old && old.daily === x.daily && old.cron === x.cron && old.at === x.at) {
      if (old.setAt != null) x.setAt = old.setAt;
      if (old.lastFired != null) x.lastFired = old.lastFired;
    } else x.setAt = now;
    a.wakes = old ? a.wakes.map(y => (y === old ? x : y)) : [...a.wakes, x];
    this.save(acc);
    return x;
  }

  cancel(acc: string, id: string): boolean {
    const a = this.load(acc);
    const n = a.wakes.length;
    a.wakes = a.wakes.filter(x => x.id !== String(id));
    if (a.wakes.length === n) return false;
    this.save(acc);
    return true;
  }

  /** 改归属：用户在「设置 › 自动唤醒」把旧定时/自主回查确认为「我的定时」，或改回自主回查 */
  setSource(acc: string, id: string, source: 'user' | 'awen'): Wake {
    const a = this.load(acc);
    const old = a.wakes.find(x => x.id === String(id));
    if (!old) throw new Error('这条定时不存在或已经结束了');
    if (old.source === 'system') throw new Error('系统默认定时不能改归属');
    if (old.source === source) return old;
    const next: Wake = { ...old, source };
    checkCapacity(a.wakes, next, old);
    a.wakes = a.wakes.map(y => (y === old ? next : y));
    this.save(acc);
    return next;
  }

  quota(acc: string): WakeQuotaInfo {
    return wakeQuotaInfo(this.load(acc).wakes);
  }

  /** 撤销取消：原样放回（已经挂满了就不放） */
  restore(acc: string, w: Wake) {
    const a = this.load(acc);
    if (a.wakes.some(x => x.id === w.id)) return false;
    checkCapacity(a.wakes, w);
    a.wakes = [...a.wakes, w];
    this.save(acc);
    return true;
  }

  /** 系统现在就要她看一件（第一台电脑接上了等）：不用先说“定时到了” */
  now(acc: string, note: string, now: number) {
    const a = this.load(acc);
    a.due.push({ id: 'd' + (++a.seq).toString(36), kind: 'now', about: 'other', at: now, note: str(note, 1500), tries: 0 });
    this.save(acc);
  }

  /** 有张卡片要她看（askwake.ts）；同一张还没看完的不重复叫 */
  ask(acc: string, x: { key: string; note: string; taskId?: string; user?: boolean }, now: number) {
    const a = this.load(acc);
    if (a.due.some(d => d.ask === x.key)) return;
    a.due.push({ id: 'd' + (++a.seq).toString(36), kind: 'ask', at: now, ask: x.key, note: str(x.note, 600), ...(x.taskId ? { taskId: x.taskId } : {}), ...(x.user ? { user: true } : {}), tries: 0 });
    this.save(acc);
  }
  /** 卡片已经处理 / 撤掉 / 喊过了的不再叫 */
  dropAsks(acc: string, gone: (x: WakeDue) => boolean) {
    const a = this.load(acc), left = a.due.filter(d => d.kind !== 'ask' || !gone(d));
    if (left.length === a.due.length) return;
    a.due = left;
    this.save(acc);
  }

  /** 待办到点（usertodos.ts 报上来的） */
  todoDue(acc: string, x: { id: string; title: string; wake?: { at: number; note?: string } }) {
    const a = this.load(acc);
    if (!x.wake) return;
    a.due.push({ id: 'd' + (++a.seq).toString(36), kind: 'todo', at: x.wake.at, todoId: x.id, note: `待办 ${x.id}「${x.title}」到点${x.wake.note ? `：${x.wake.note}` : ''}`, tries: 0 });
    this.save(acc);
  }

  /** 有变化：先攒着，tick 时合成一件 */
  change(acc: string, text: string, now: number, add?: string) {
    const a = this.load(acc);
    const t = str(text, 200);
    if (!t || a.changes.some(c => c.text === t)) return;
    a.changes = [...a.changes, { text: t, at: now, ...(add ? { add: str(add, 60) } : {}) }].slice(-WAKE.eventLines);
    this.save(acc);
  }

  /** 走一步：到点的定时、攒够的变化 → 要 Awen 看的；返回有没有新的 */
  tick(acc: string, now: number, tz: string, skip?: (w: Wake) => boolean): boolean {
    const a = this.load(acc);
    let added = false, changed = false;
    for (const w of a.wakes) {
      const rep = !!(w.daily || w.cron);
      // 往回只找 3 天：再早的反正过了补叫的时限
      const due = rep ? repeatAt(w, now, tz, -1, 3) : w.at;
      if (due == null || due > now) continue;
      // 重复的：新挂 / 改过的不补那之前已经过了的那次
      if (rep && (w.lastFired == null || w.lastFired < due) && due < (w.setAt ?? w.createdAt)) { w.lastFired = due; changed = true; continue; }
      if (w.lastFired != null && w.lastFired >= due) continue;
      const tooSoon = rep && w.lastFired != null && due - w.lastFired < CRON.minGapMin * 60_000; // 夏令时拨快那天钟点挤到一起：不连着叫
      w.lastFired = due;
      changed = true;
      if (tooSoon || now - due > WAKE.lateMs || skip?.(w)) continue;
      a.due.push({ id: 'd' + (++a.seq).toString(36), kind: 'timer', about: wakeKindOf(w), taskId: w.taskId, at: due, note: w.note, ...(w.say ? { say: w.say } : {}), ...(w.user != null ? { user: w.user } : {}), ...(w.todoId ? { todoId: w.todoId } : {}), tries: 0 });
      added = true;
    }
    // 某个时间的叫过就拿掉
    const left = a.wakes.filter(w => w.daily || w.cron || w.lastFired == null);
    if (left.length !== a.wakes.length) { a.wakes = left; changed = true; }
    const lastAdd = a.changes.filter(c => c.add).at(-1);
    const day = a.changes.length ? wall(now, tz).day : a.events.day;
    if (a.changes.length && a.events.day !== day) a.events = { day, n: 0 };
    const quick = !!lastAdd && now - lastAdd.at >= WAKE.addDelayMs && (a.events.adds ?? 0) < WAKE.addMax;
    if (quick || (a.changes.length && now - a.changes[0].at >= WAKE.eventDelayMs)) {
      if (quick || a.events.n < WAKE.eventMax) {
        if (quick) a.events.adds = (a.events.adds ?? 0) + 1;
        else a.events.n++;
        a.due.push({ id: 'd' + (++a.seq).toString(36), kind: 'change', at: now, note: a.changes.map(c => c.text).join('；'), tries: 0 });
        added = true;
      }
      a.changes = [];
      changed = true;
    }
    // 太久没轮到 Awen（电脑一直不在线）的不再叫
    const fresh = a.due.filter(x => x.kind === 'ask' || now - x.at < 12 * 3600_000);
    if (fresh.length !== a.due.length) { a.due = fresh; changed = true; }
    if (changed || added) this.save(acc);
    return added || a.due.length > 0;
  }

  /** 现在要 Awen 看的（交给这一轮） */
  pending(acc: string): WakeDue[] {
    return this.load(acc).due;
  }

  /** 带着这几件的那一轮结束了：正常结束就算看过；出错再交一轮，还不行丢掉 */
  end(acc: string, ids: string[], ok: boolean, lost?: (x: WakeDue) => void): boolean {
    const a = this.load(acc);
    let retry = false;
    a.due = a.due.flatMap(x => {
      if (!ids.includes(x.id)) return [x];
      if (ok || x.tries + 1 >= WAKE.tries) { if (!ok) lost?.(x); return []; }
      retry = true;
      return [{ ...x, tries: x.tries + 1 }];
    });
    this.save(acc);
    return retry;
  }
}

/** 聊天轮输入里的那一节 */
export function wakeSection(items: WakeDue[], fmt: (ts: number) => string, D: (x: unknown) => string): string {
  if (!items.length) return '';
  const about = (x: WakeDue): WakeKind => x.kind === 'ask' ? 'other' : (x.kind === 'timer' || x.kind === 'now' ? x.about ?? (x.todoId ? 'todo' : 'other') : 'todo');
  const label = (x: WakeDue) => x.kind === 'ask' ? '待你处理的卡片' : (x.kind === 'now' ? '刚发生' : x.kind === 'timer' ? (about(x) === 'watch' ? '事项复查' : about(x) === 'todo' ? '你挂的定时 · 待办' : '你挂的定时 · 提醒') : x.kind === 'todo' ? '待办上设的叫醒' : '待办有变化');
  const allTodo = items.every((x) => about(x) === 'todo');
  const title = items.every(x => x.kind === 'ask') ? '「待你处理」的卡片' : items.every(x => x.kind === 'now') ? '刚发生的事' : items.some(x => about(x) === 'watch') ? '定时复查与唤醒' : allTodo ? '叫醒你来看待办' : items.every((x) => about(x) === 'other') ? '你挂的定时到点了' : '你挂的定时到点了 / 来看待办';
  return [`## ${title}（${items.length} 件）`,
    '这一轮是系统按下面的事叫醒你的，不是用户说的话。要跟用户说话用 post_message（不调用就不发消息）。',
    ...items.map(x => `- [${fmt(x.at)} ${label(x)}]${x.taskId ? ' [task:' + D(x.taskId) + ']' : ''} ${D(x.note)}`),
    ...(items.some(x => x.kind === 'ask') ? [ASK_WAKE_HELP] : []),
    ...(items.some(x => about(x) === 'watch') ? ['事项复查：没问题就不用跟用户说。有问题，用 relay_to_task 把那件重新打开、写清查到什么，让它接着修（关了的也能转）；要用户定的再用 ask_user（带 taskId）放进待你处理。'] : [])].join('\n');
}
