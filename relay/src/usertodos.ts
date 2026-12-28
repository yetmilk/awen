// 待办（用户自己的清单和备忘，12-21 用户选的电脑 A + 手机 A，稿子见 docs/proposals/awen-todo/）。
// 和 awentodo.ts（系统内部的“交给 Awen 的事还没办”的欠账）是两回事：这里是用户自己要办、要盯的事。
//
// 这里只管表、规则和工具（不依赖 server 状态，接线在 server.ts）：
//  - 一个账号一张表，存在 DATA_DIR/usertodos/<账号>.json；网页和 Awen 的工具都改这张表；
//  - 到点提醒：有时间、开了提醒、没做完的，到点推送一次（改了时间会再提醒）；
//  - 转成事项：用户写的那段话作为用户的话发给 Awen（她开事项），待办上记一笔“转出去了”；关联了事项、事项关了就自动勾掉；
//  - 每轮叫 Awen 时，把没做完的待办作为几行事实带进去（contextLines）；
//  - 防失控上限：一个账号最多 MAX_OPEN 条没做完的，做完的留最近 MAX_DONE 条 / DONE_KEEP_MS 内。
import fs from 'node:fs';
import path from 'node:path';
import { TODO_LANES, type TodoItem, type TodoLane, type TodoOp, type TodoPlan, type TodoPlanMeta } from '../../shared/todo';

export const TODO = {
  maxOpen: 500,
  maxDone: 200,
  doneKeepMs: 30 * 24 * 3600_000,
  /** 带进 Awen 输入的最多几条 */
  contextMax: 40,
  /** 多久查一次到点 */
  tickMs: Number(process.env.TODO_TICK_MS) > 0 ? Number(process.env.TODO_TICK_MS) : 20_000,
  /** 过了这么久才发现到点（relay 停过）就不补提醒了 */
  lateMs: 6 * 3600_000,
  /** 一天排几件（Awen 没设时网页的承载量条按它） */
  capacity: 5,
  /** 一次排期最多改几条 */
  planMax: 100,
};

const str = (v: unknown, max: number) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);

// ---------- 时间：按账号时区解析 / 显示 ----------

/** 时区在 ts 这一刻比 UTC 快多少毫秒 */
function tzOffset(tz: string, ts: number): number {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(new Date(ts)).map(x => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ts / 1000) * 1000;
  } catch {
    return 0;
  }
}

/**
 * 解析时间：“2026-12-22 20:00”“2026-12-22”（按账号时区的墙上时间），或带时区的 ISO / 毫秒数。
 * 返回 null = 清掉时间；undefined = 认不出来
 */
export function parseWhen(v: unknown, tz: string): { at: number; hasTime: boolean } | null | undefined {
  if (v === null || v === '' || v === 'none') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return { at: v, hasTime: true };
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/);
  if (m) {
    const hasTime = m[4] != null;
    const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], hasTime ? +m[4] : 9, hasTime ? +m[5] : 0);
    let at = guess - tzOffset(tz, guess);
    at = guess - tzOffset(tz, at); // 夏令时边界再校一次
    return { at, hasTime };
  }
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const at = Date.parse(s);
    return Number.isFinite(at) ? { at, hasTime: true } : undefined;
  }
  return undefined;
}

/** 给 Awen 看的时间：2026-12-22 周二 20:00（只有日期就不带钟点） */
export function fmtWhen(at: number, hasTime: boolean | undefined, tz: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' })
    .formatToParts(new Date(at)).map(x => [x.type, x.value]));
  const wk = ({ Sun: '日', Mon: '一', Tue: '二', Wed: '三', Thu: '四', Fri: '五', Sat: '六' } as Record<string, string>)[p.weekday] ?? '';
  return `${p.year}-${p.month}-${p.day} 周${wk}${hasTime === false ? '' : ` ${String(+p.hour % 24).padStart(2, '0')}:${p.minute}`}`;
}

// ---------- 清洗 ----------

type Patch = Partial<Pick<TodoItem, 'title' | 'note' | 'project' | 'hasTime' | 'remind' | 'who' | 'from' | 'taskId' | 'convertAt' | 'lane' | 'after' | 'est' | 'chase' | 'wake' | 'chatSeq' | 'talkSeqs'>> & { at?: number | null };

/** 日期（YYYY-MM-DD） */
export const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** 网页 / 工具传来的字段清洗成能存的样子（只认识的字段；空串 = 清掉） */
export function cleanPatch(raw: Record<string, unknown>): Patch {
  const p: Patch = {};
  if ('title' in raw) p.title = str(raw.title, 300);
  for (const k of ['note', 'project', 'who', 'from', 'taskId'] as const) if (k in raw) (p as Record<string, unknown>)[k] = str(raw[k], k === 'note' ? 4000 : 120) || undefined;
  if ('at' in raw) {
    const n = Number(raw.at);
    p.at = raw.at == null || raw.at === '' ? null : Number.isFinite(n) && n > 0 ? n : null;
    if (p.at == null) p.hasTime = undefined;
  }
  if ('hasTime' in raw) p.hasTime = raw.hasTime !== false;
  if ('remind' in raw) p.remind = !!raw.remind;
  if ('convertAt' in raw) p.convertAt = Number(raw.convertAt) > 0 ? Number(raw.convertAt) : undefined;
  if ('lane' in raw) p.lane = TODO_LANES.includes(raw.lane as TodoLane) ? (raw.lane as TodoLane) : undefined;
  if ('after' in raw) {
    const a = (Array.isArray(raw.after) ? raw.after : []).map(x => str(x, 60)).filter(Boolean);
    p.after = a.length ? [...new Set(a)].slice(0, 10) : undefined;
  }
  if ('est' in raw) { const n = Math.round(Number(raw.est)); p.est = n > 0 ? Math.min(n, 24 * 60) : undefined; }
  if ('chase' in raw) p.chase = str(raw.chase, 600) || undefined;
  if ('wake' in raw) {
    const w = raw.wake as { at?: unknown; note?: unknown } | null | undefined;
    const at = Number(w?.at);
    p.wake = w && Number.isFinite(at) && at > 0 ? { at, ...(str(w.note, 300) ? { note: str(w.note, 300) } : {}) } : undefined;
  }
  if ('chatSeq' in raw) p.chatSeq = Number(raw.chatSeq) > 0 ? Number(raw.chatSeq) : undefined;
  if ('talkSeqs' in raw) p.talkSeqs = Array.isArray(raw.talkSeqs) ? raw.talkSeqs.map(Number).filter(n => n > 0).slice(-5) : undefined;
  return p;
}

function apply(x: TodoItem, p: Patch, now: number): TodoItem {
  const next: TodoItem = { ...x };
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined || v === null) delete (next as unknown as Record<string, unknown>)[k];
    else (next as unknown as Record<string, unknown>)[k] = v;
  }
  if (next.at == null) { delete next.hasTime; delete next.remind; }
  else if (next.hasTime == null) next.hasTime = true;
  // 改了时间：重新算提醒；新时间已经过了就当提醒过（不补一条“过期”的推送）
  if (next.at !== x.at || next.remind !== x.remind) {
    delete next.remindedAt;
    if (next.at != null && next.at <= now) next.remindedAt = next.at;
  }
  // 叫醒时间改了：过去的时间不补叫
  if (next.wake && next.wake.at !== x.wake?.at) next.wake = { ...next.wake, ...(next.wake.at <= now ? { firedAt: next.wake.at } : {}) };
  if (next.wake && next.wake.firedAt == null) delete next.wake.firedAt;
  next.updatedAt = now;
  return next;
}

// ---------- 表 ----------

/** 上次排期前的样子（撤销用）：id -> 原来的 plan（null = 原来没排） */
type PlanMetaStore = { capacity?: number; last?: NonNullable<TodoPlanMeta['last']>; before?: Record<string, TodoPlan | null> };
type Store = { todos: TodoItem[]; seq: number; meta?: PlanMetaStore; broken?: boolean };

export class UserTodos {
  private by = new Map<string, Store>();
  constructor(private dir: string | null) {}

  private load(acc: string): Store {
    let s = this.by.get(acc);
    if (s) return s;
    s = { todos: [], seq: 0 };
    if (this.dir) {
      const f = path.join(this.dir, acc + '.json');
      let raw: string | undefined;
      try {
        raw = fs.readFileSync(f, 'utf8');
      } catch (err) {
        // 只有“没有这个文件”才当空表；别的读错（权限、句柄用完）不缓存、报出去，免得下一次存盘把整张表盖掉
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn('[usertodos] 读不出来', f, err);
          return { todos: [], seq: 0, broken: true };
        }
      }
      if (raw != null) {
        try {
          const j = JSON.parse(raw);
          if (Array.isArray(j.todos)) s = { todos: j.todos, seq: Number(j.seq) || 0, ...(j.meta && typeof j.meta === 'object' ? { meta: j.meta } : {}) };
        } catch {
          // 文件坏了：留一份备份再从空表开始（不悄悄覆盖）
          try { fs.copyFileSync(f, `${f}.bad-${Date.now()}`); } catch {}
          console.warn('[usertodos] 文件坏了，已备份', f);
        }
      }
    }
    this.by.set(acc, s);
    return s;
  }
  /** 要改表：读不出来时不改（免得把原来的整张表盖掉） */
  private mut(acc: string): Store {
    const s = this.load(acc);
    if (s.broken) throw new Error('待办读不出来，稍后再试');
    return s;
  }
  private save(acc: string) {
    if (!this.dir || this.load(acc).broken) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const f = path.join(this.dir, acc + '.json');
      fs.writeFileSync(f + '.tmp', JSON.stringify(this.load(acc)));
      fs.renameSync(f + '.tmp', f);
    } catch (err) {
      console.warn('[usertodos] 存盘失败', err);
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

  /** 全部（没做完的在前，按时间；做完的按完成时间倒序） */
  list(acc: string): TodoItem[] {
    const all = this.load(acc).todos;
    const open = all.filter(x => !x.done).sort((a, b) => (a.at ?? 9e15) - (b.at ?? 9e15) || a.createdAt - b.createdAt);
    const done = all.filter(x => x.done).sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
    return [...open, ...done];
  }
  get(acc: string, id: string): TodoItem | undefined {
    return this.load(acc).todos.find(x => x.id === String(id));
  }

  add(acc: string, raw: Record<string, unknown>, now = Date.now()): TodoItem {
    const s = this.mut(acc);
    const p = cleanPatch(raw);
    if (!p.title) throw new Error('title 不能为空');
    if (s.todos.filter(x => !x.done).length >= TODO.maxOpen) throw new Error(`没做完的待办已经有 ${TODO.maxOpen} 条了，先清掉一些`);
    const id = 'td' + (++s.seq).toString(36) + now.toString(36).slice(-4);
    const x = apply({ id, title: p.title, createdAt: now, updatedAt: now }, { ...p, title: p.title }, now);
    s.todos.push(x);
    this.save(acc);
    return x;
  }
  update(acc: string, id: string, raw: Record<string, unknown>, now = Date.now()): TodoItem {
    const s = this.mut(acc);
    const i = s.todos.findIndex(x => x.id === String(id));
    if (i < 0) throw new Error('没有这条待办（可能已经删了）');
    const p = cleanPatch(raw);
    if ('title' in p && !p.title) throw new Error('title 不能为空');
    const was = s.todos[i].taskId;
    s.todos[i] = apply(s.todos[i], p, now);
    this.save(acc);
    const x = s.todos[i];
    if (x.taskId && x.taskId !== was) this.onTask?.(acc, x);
    return x;
  }
  /** 待办关联上了事项（转成事项、手动关联都算） */
  onTask?: (acc: string, x: TodoItem) => void;
  setDone(acc: string, id: string, done: boolean, now = Date.now()): TodoItem {
    const s = this.mut(acc);
    const x = s.todos.find(y => y.id === String(id));
    if (!x) throw new Error('没有这条待办（可能已经删了）');
    if (done && !x.done) { x.done = true; x.doneAt = now; }
    if (!done && x.done) { delete x.done; delete x.doneAt; }
    x.updatedAt = now;
    this.prune(s, now);
    this.save(acc);
    return x;
  }
  remove(acc: string, id: string): TodoItem | undefined {
    const s = this.mut(acc);
    const x = s.todos.find(y => y.id === String(id));
    if (!x) return undefined;
    s.todos = s.todos.filter(y => y !== x);
    this.save(acc);
    return x;
  }
  /** 撤销删除：原样放回 */
  restore(acc: string, raw: unknown, now = Date.now()): TodoItem {
    const s = this.mut(acc);
    const r = (raw ?? {}) as Record<string, unknown>;
    const id = str(r.id, 40);
    if (!id || s.todos.some(x => x.id === id)) throw new Error('放不回去了');
    const p = cleanPatch(r);
    if (!p.title) throw new Error('放不回去了');
    const pl = r.plan as TodoPlan | undefined;
    const plan = pl && isDay(pl.day) ? { plan: { day: pl.day, ...(Number.isFinite(pl.order) ? { order: pl.order } : {}), ...(pl.why ? { why: str(pl.why, 200) } : {}), by: pl.by === 'user' ? 'user' as const : 'awen' as const, at: Number(pl.at) || now } } : {};
    const x = apply({ id, title: p.title, createdAt: Number(r.createdAt) || now, updatedAt: now, ...plan, ...(r.done ? { done: true, doneAt: Number(r.doneAt) || now } : {}) }, { ...p, title: p.title }, now);
    s.todos.push(x);
    this.save(acc);
    return x;
  }

  /** 网页显示的排期信息（一天几件、上一次排期） */
  meta(acc: string): TodoPlanMeta {
    const m = this.load(acc).meta;
    return { ...(m?.capacity ? { capacity: m.capacity } : {}), ...(m?.last ? { last: m.last } : {}) };
  }

  /**
   * Awen 排期：每条排到哪天、第几个、为什么。你自己定的（plan.by = user）不改，放进 kept。
   * day 空串 = 不排了。记下改之前的样子，网页能撤销。
   */
  plan(acc: string, items: { id: string; day?: string; order?: number; why?: string }[], o: { now: number; note?: string; capacity?: number; dayText?: (d: string) => string }) {
    const s = this.mut(acc);
    if (items.length > TODO.planMax) throw new Error(`一次最多排 ${TODO.planMax} 条`);
    const changes: NonNullable<TodoPlanMeta['last']>['changes'] = [];
    const before: Record<string, TodoPlan | null> = {};
    const kept: string[] = [], missing: string[] = [];
    const show = (d?: string) => (d ? (o.dayText ? o.dayText(d) : d) : '没排');
    for (const it of items) {
      const x = s.todos.find(y => y.id === str(it.id, 40));
      if (!x) { missing.push(str(it.id, 40)); continue; }
      if (x.plan?.by === 'user') { kept.push(x.id); continue; }
      const day = str(it.day, 10);
      if (day && !isDay(day)) throw new Error(`认不出 day：${day}（写成 2026-12-22，空串 = 不排）`);
      const prev = x.plan;
      const order = Number.isFinite(Number(it.order)) ? Number(it.order) : undefined;
      const why = str(it.why, 200) || undefined;
      const next: TodoPlan | undefined = day ? { day, ...(order != null ? { order } : {}), ...(why ? { why } : {}), by: 'awen', at: o.now } : undefined;
      if (!(x.id in before)) before[x.id] = prev ?? null;
      if (next) x.plan = next; else delete x.plan;
      x.updatedAt = o.now;
      if ((prev?.day ?? '') !== (next?.day ?? '') || (prev?.order ?? null) !== (next?.order ?? null)) changes.push({ id: x.id, title: x.title, ...(prev?.day ? { from: show(prev.day) } : {}), ...(next?.day ? { to: show(next.day) } : {}), ...(why ? { why } : {}) });
    }
    const meta: PlanMetaStore = { ...(s.meta ?? {}) };
    if (o.capacity != null) { const c = Math.round(Number(o.capacity)); meta.capacity = c > 0 ? Math.min(c, 50) : undefined; }
    if (changes.length) { meta.last = { at: o.now, ...(str(o.note, 200) ? { note: str(o.note, 200) } : {}), changes }; meta.before = before; }
    s.meta = meta;
    this.save(acc);
    return { changes, kept, missing };
  }

  /** 你把一条排到某天（day = null 不排）：算你定的 */
  pin(acc: string, id: string, day: string | null, order: number | undefined, now = Date.now()): TodoItem {
    const s = this.mut(acc);
    const x = s.todos.find(y => y.id === String(id));
    if (!x) throw new Error('没有这条待办（可能已经删了）');
    if (day != null && !isDay(day)) throw new Error('日子不对');
    if (day) x.plan = { day, ...(order != null && Number.isFinite(order) ? { order } : {}), by: 'user', at: now };
    else delete x.plan;
    x.updatedAt = now;
    this.save(acc);
    return x;
  }

  /** 撤销 Awen 上一次排期（你后来自己定过的不动） */
  undoPlan(acc: string, now = Date.now()): number {
    const s = this.mut(acc);
    const b = s.meta?.before;
    if (!b || !s.meta?.last || s.meta.last.undone) throw new Error('没有能撤销的排期');
    let n = 0;
    for (const [id, prev] of Object.entries(b)) {
      const x = s.todos.find(y => y.id === id);
      if (!x || x.plan?.by === 'user') continue;
      if (prev) x.plan = prev; else delete x.plan;
      x.updatedAt = now;
      n++;
    }
    s.meta = { ...s.meta, last: { ...s.meta.last, undone: true }, before: undefined };
    this.save(acc);
    return n;
  }

  /** 和 Awen 聊过这条：记下那条消息 */
  talked(acc: string, id: string, seq: number, now = Date.now()) {
    const x = this.load(acc).todos.find(y => y.id === String(id));
    if (!x || this.load(acc).broken) return;
    x.talkSeqs = [...(x.talkSeqs ?? []), seq].slice(-5);
    x.updatedAt = now;
    this.save(acc);
  }

  /** 前置里有这一条的（没做完的） */
  waitingOn(acc: string, ref: string): TodoItem[] {
    return this.load(acc).todos.filter(x => !x.done && x.after?.includes(ref));
  }

  private prune(s: Store, now: number) {
    const done = s.todos.filter(x => x.done).sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
    const drop = new Set(done.filter((x, i) => i >= TODO.maxDone || now - (x.doneAt ?? now) > TODO.doneKeepMs));
    if (drop.size) s.todos = s.todos.filter(x => !drop.has(x));
  }

  /**
   * 到点走一步：
   *  - remind：到点要提醒的（每个时间点只提醒一次；relay 停了太久才发现的不补）
   *  - autoDone：关联的事项关了，自动勾掉
   */
  tick(acc: string, now: number, taskClosed: (taskId: string) => boolean): { remind: TodoItem[]; autoDone: TodoItem[]; wake: TodoItem[] } {
    const s = this.load(acc);
    if (s.broken) return { remind: [], autoDone: [], wake: [] };
    const remind: TodoItem[] = [], autoDone: TodoItem[] = [], wake: TodoItem[] = [];
    let changed = false;
    for (const x of s.todos) {
      if (x.done) continue;
      if (x.taskId && x.autoDoneFor !== x.taskId && taskClosed(x.taskId)) {
        x.done = true; x.doneAt = now; x.updatedAt = now; x.autoDoneFor = x.taskId;
        autoDone.push(x);
        continue;
      }
      // 到点叫醒 Awen 准备（每个时间点一次；停太久才发现的不补）
      if (x.wake && x.wake.at <= now && x.wake.firedAt !== x.wake.at) {
        x.wake = { ...x.wake, firedAt: x.wake.at };
        changed = true;
        if (now - x.wake.at <= TODO.lateMs) wake.push(x);
      }
      if (x.remind && x.at != null && x.at <= now && x.remindedAt !== x.at) {
        x.remindedAt = x.at;
        changed = true;
        if (now - x.at <= TODO.lateMs) remind.push(x);
      }
    }
    if (changed || autoDone.length) {
      this.prune(s, now);
      this.save(acc);
    }
    return { remind, autoDone, wake };
  }
}

// ---------- 给 Awen 的 ----------

type TaskRef = { id: string; no?: number; title: string; status?: string; /** 看板状态的一句（做完了等你关闭 / 在等你……） */ state?: string };

const taskText = (t: TaskRef | undefined) => (t ? `${t.no ? '#' + t.no + ' ' : ''}${t.title}${t.status === 'closed' ? '（已关闭）' : t.state ? `（${t.state}）` : ''}` : undefined);

export const LANE_TEXT: Record<TodoLane, string> = { ai: 'AI 能先跑', ok: '要用户拍板', me: '用户自己做', other: '等别人' };

/** 前置一项给 Awen 看的样子 */
function afterText(ref: string, find: (id: string) => TodoItem | undefined, task: (id: string) => TaskRef | undefined): string {
  if (ref.startsWith('task:')) { const t = task(ref.slice(5)); return `事项 ${taskText(t) ?? ref.slice(5)}`; }
  const y = find(ref);
  return y ? `${y.id}「${y.title}」${y.done ? '（做完了）' : ''}` : `${ref}（已删）`;
}

/** 一条待办给 Awen 看的样子 */
export function todoView(x: TodoItem, tz: string, task: (id: string) => TaskRef | undefined, find: (id: string) => TodoItem | undefined = () => undefined) {
  const t = x.taskId ? task(x.taskId) : undefined;
  return {
    id: x.id,
    title: x.title,
    ...(x.note ? { note: x.note } : {}),
    ...(x.project ? { project: x.project } : {}),
    ...(x.at != null ? { at: fmtWhen(x.at, x.hasTime, tz), remind: !!x.remind } : {}),
    ...(x.who ? { who: x.who } : {}),
    ...(x.from ? { from: x.from } : {}),
    ...(x.taskId ? { task: taskText(t) ?? x.taskId } : x.convertAt ? { task: '用户点了转成事项，还没关联事项' } : {}),
    ...(x.lane ? { lane: x.lane } : {}),
    ...(x.after?.length ? { after: x.after.map(r => afterText(r, find, task)) } : {}),
    ...(x.plan ? { plan: `${fmtWhen(dayAt(x.plan.day, tz), false, tz)}${x.plan.order != null ? ` 第 ${x.plan.order} 个` : ''}${x.plan.by === 'user' ? '（用户自己定的）' : ''}${x.plan.why ? `：${x.plan.why}` : ''}` } : {}),
    ...(x.est ? { est: x.est } : {}),
    ...(x.chase ? { chase: x.chase } : {}),
    ...(x.wake ? { wake: `${fmtWhen(x.wake.at, true, tz)}${x.wake.note ? ` ${x.wake.note}` : ''}${x.wake.firedAt === x.wake.at ? '（叫过了）' : ''}` } : {}),
    ...(x.chatSeq ? { chatSeq: x.chatSeq } : {}),
    ...(x.done ? { done: true, doneAt: fmtWhen(x.doneAt ?? x.updatedAt, true, tz) } : {}),
  };
}

/** 某天（YYYY-MM-DD）在账号时区的 9 点 */
function dayAt(day: string, tz: string): number {
  return parseWhen(day, tz)?.at ?? Date.now();
}

/** 每轮带进 Awen 输入的几行：没做完的待办 */
export function contextLines(list: TodoItem[], tz: string, now: number, task: (id: string) => TaskRef | undefined, meta?: TodoPlanMeta): string[] {
  const open = list.filter(x => !x.done);
  if (!open.length) return [];
  const find = (id: string) => list.find(y => y.id === id);
  const today = fmtWhen(now, false, tz).slice(0, 10);
  // 排过的在前（按日子、先后），没排的在后
  const key = (x: TodoItem) => x.plan?.day ?? '9999';
  const sorted = [...open].sort((a, b) => key(a).localeCompare(key(b)) || (a.plan?.order ?? 999) - (b.plan?.order ?? 999));
  const rows = sorted.slice(0, TODO.contextMax).map(x => {
    const v = todoView(x, tz, task, find);
    const over = x.at != null && (x.hasTime === false ? fmtWhen(x.at, false, tz).slice(0, 10) < today : x.at < now) ? '（已过）' : '';
    const planOver = x.plan && x.plan.day < today ? '（排的日子过了还没做）' : '';
    return `- ${v.id}｜${v.title}${v.at ? `｜截止 ${v.at}${over}${v.remind ? ' 提醒' : ''}` : ''}${v.plan ? `｜排在 ${v.plan}${planOver}` : '｜没排'}${x.lane ? `｜${LANE_TEXT[x.lane]}` : ''}${v.who ? `｜${v.who} 负责` : ''}${v.after ? `｜前置：${v.after.join('、')}` : ''}${v.est ? `｜约 ${v.est} 分钟` : ''}${v.project ? `｜项目 ${v.project}` : ''}${v.task ? `｜事项 ${v.task}` : ''}${v.wake ? `｜叫醒你：${v.wake}` : ''}${v.chase ? '｜催办话术已备' : ''}${v.note ? `｜备注：${v.note.replace(/\s+/g, ' ').slice(0, 80)}` : ''}`;
  });
  const more = open.length > rows.length ? [`（还有 ${open.length - rows.length} 条，用 list_todos 查）`] : [];
  const cap = meta?.capacity ? `；排期一天 ${meta.capacity} 件` : '';
  return [`用户的待办（用户自己的清单，没做完的 ${open.length} 条，现在 ${fmtWhen(now, true, tz)}${cap}）：`, ...rows, ...more];
}

/** 推送的标题、正文 */
export function remindPush(x: TodoItem, tz: string): { title: string; body: string } {
  const when = x.at != null ? fmtWhen(x.at, x.hasTime, tz).slice(5) : '';
  return { title: `待办：${x.title}`, body: [when, x.project, x.who ? `${x.who} 负责` : '', x.note?.replace(/\s+/g, ' ').slice(0, 60)].filter(Boolean).join(' · ') };
}

/** 转成事项：作为用户的话发给 Awen 的那段 */
export function convertText(x: TodoItem, text: string, project?: string): string {
  const body = str(text, 4000) || [x.title, x.note].filter(Boolean).join('\n');
  return `${body}\n\n（从待办转成事项${project ? `，项目：${project}` : ''}；待办 id：${x.id}）`;
}

/**
 * Awen 在“转成事项”那一轮开了事项：按那段话里的“待办 id：…”把事项关联到这条待办（不靠她再调 update_todo）。
 * 一个事项只关联一条：取话里第一条点过转成事项、还没关联的。
 */
export function autoLink(store: UserTodos, acc: string, userText: string | undefined, taskId: string, now = Date.now()): TodoItem | undefined {
  for (const m of (userText ?? '').matchAll(/待办 id：(td[0-9a-z]+)/g)) {
    const x = store.get(acc, m[1]);
    if (x && x.convertAt && !x.taskId && !x.done) return store.update(acc, x.id, { taskId }, now);
  }
  return undefined;
}

// ---------- Awen 的工具 ----------

export const TODO_TOOLS = new Set(['list_todos', 'add_todo', 'update_todo', 'done_todo', 'delete_todo', 'plan_todos']);

export type TodoDeps = {
  tz: string;
  now: number;
  /** 按事项 id 或编号找事项 */
  findTask: (idOrNo: string) => TaskRef | undefined;
  task: (id: string) => TaskRef | undefined;
  /** 表变了：广播给网页 */
  changed: () => void;
  /** 清掉这条的推送 */
  clearPush: (id: string) => void;
  /** 这一轮用户最新那条消息（Awen 记下的待办从这条聊天来） */
  chatSeq?: number;
  /** 一条待办做完了 / 前置有变化：交给叫醒（todowake.ts） */
  event?: (text: string, added?: string) => void;
};

function toolPatch(a: Record<string, unknown>, d: TodoDeps): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  for (const k of ['title', 'note', 'project', 'who', 'from', 'remind', 'lane', 'est', 'chase'] as const) if (a[k] !== undefined) raw[k] = a[k];
  if (a.after !== undefined) {
    const list = (Array.isArray(a.after) ? a.after : String(a.after ?? '').split(/[,，\s]+/)).map(x => str(x, 80)).filter(Boolean);
    raw.after = list.map(q => {
      if (/^td[0-9a-z]+$/.test(q)) return q;
      const t = d.findTask(q.replace(/^task:/, ''));
      if (!t) throw new Error(`前置认不出：${q}（写待办 id，或者事项 id / 编号）`);
      return 'task:' + t.id;
    });
  }
  if (a.wake !== undefined) {
    const w = a.wake === '' || a.wake === null ? null : parseWhen(a.wake, d.tz);
    if (w === undefined) throw new Error(`认不出 wake：${String(a.wake)}（写成 2026-12-22 13:00，或者空串清掉）`);
    raw.wake = w ? { at: w.at, ...(a.wake_note ? { note: a.wake_note } : {}) } : null;
  }
  if (a.at !== undefined) {
    const w = parseWhen(a.at, d.tz);
    if (w === undefined) throw new Error(`认不出 at：${String(a.at)}（写成 2026-12-22 20:00、2026-12-22，或者空串清掉）`);
    if (w === null) raw.at = null;
    else { raw.at = w.at; raw.hasTime = w.hasTime; }
  }
  if (a.taskId !== undefined) {
    const q = str(a.taskId, 80);
    if (!q) raw.taskId = '';
    else {
      const t = d.findTask(q);
      if (!t) throw new Error(`没有这个事项：${q}`);
      raw.taskId = t.id;
    }
  }
  return raw;
}

export function todoTool(store: UserTodos, acc: string, tool: string, a: Record<string, unknown>, d: TodoDeps): unknown {
  const view = (x: TodoItem) => todoView(x, d.tz, d.task, id => store.get(acc, id));
  switch (tool) {
    case 'list_todos': {
      const f = ['open', 'done', 'all'].includes(String(a.filter)) ? String(a.filter) : 'open';
      const q = str(a.query, 100).toLowerCase();
      let list = store.list(acc).filter(x => f === 'all' || (f === 'done' ? x.done : !x.done));
      if (q) list = list.filter(x => [x.title, x.note, x.project, x.who, x.from].some(v => v?.toLowerCase().includes(q)));
      return { now: fmtWhen(d.now, true, d.tz), total: list.length, todos: list.slice(0, 100).map(view) };
    }
    case 'add_todo': {
      const x = store.add(acc, { ...toolPatch(a, d), ...(d.chatSeq ? { chatSeq: d.chatSeq } : {}) }, d.now);
      if (isDay(a.day)) store.plan(acc, [{ id: x.id, day: a.day, order: a.order as number | undefined, why: a.why as string | undefined }], { now: d.now });
      d.changed();
      return { ok: true, todo: view(x) };
    }
    case 'update_todo': {
      const x = store.update(acc, str(a.id, 40), toolPatch(a, d), d.now);
      d.changed();
      return { ok: true, todo: view(x) };
    }
    case 'plan_todos': {
      const items = (Array.isArray(a.items) ? a.items : []) as { id: string; day?: string; order?: number; why?: string }[];
      if (!items.length && a.capacity == null) throw new Error('items 不能为空');
      const r = store.plan(acc, items, { now: d.now, note: a.note as string | undefined, capacity: a.capacity as number | undefined, dayText: day => fmtWhen(dayAt(day, d.tz), false, d.tz).slice(5) });
      d.changed();
      return { ok: true, changed: r.changes.length, ...(r.kept.length ? { kept: r.kept, keptWhy: '用户自己定的日子，没改' } : {}), ...(r.missing.length ? { missing: r.missing } : {}) };
    }
    case 'done_todo': {
      const x = store.setDone(acc, str(a.id, 40), a.done !== false, d.now);
      if (x.done) d.clearPush(x.id);
      if (x.done) doneEvent(store, acc, x, d);
      d.changed();
      return { ok: true, todo: view(x) };
    }
    case 'delete_todo': {
      const x = store.remove(acc, str(a.id, 40));
      if (!x) return { ok: true, already: true };
      d.clearPush(x.id);
      d.changed();
      return { ok: true };
    }
  }
  throw new Error('不认识的工具 ' + tool);
}

/** 一条做完了：等它的（前置里有它的）交给叫醒 */
function doneEvent(store: UserTodos, acc: string, x: TodoItem, d: TodoDeps) {
  const w = store.waitingOn(acc, x.id);
  if (w.length) d.event?.(`「${x.title}」做完了，前置里有它的：${w.map(y => `${y.id}「${y.title}」`).join('、')}`);
}

// ---------- 网页的操作 ----------

export function todoOp(store: UserTodos, acc: string, msg: TodoOp, d: TodoDeps & { toAwen: (text: string) => void }): TodoItem | undefined {
  const m = msg as TodoOp & Record<string, unknown>;
  let x: TodoItem | undefined;
  switch (m.op) {
    case 'add':
      x = store.add(acc, (m.item ?? {}) as Record<string, unknown>, d.now);
      // 你在待办页丢进来一条：交给叫醒，Awen 来排
      d.event?.(`用户在待办页加了一条：${x.id}「${x.title}」`, x.title);
      break;
    case 'update': {
      const patch = { ...((m.patch ?? {}) as Record<string, unknown>) };
      delete patch.taskId;
      delete patch.convertAt;
      delete patch.chatSeq;
      delete patch.talkSeqs;
      const prev = store.get(acc, m.id);
      x = store.update(acc, m.id, patch, d.now);
      // 你改了截止时间：排期可能要跟着变，交给叫醒
      if (prev && 'at' in patch && prev.at !== x.at && !x.done) d.event?.(`用户改了「${x.title}」的截止时间：${x.at != null ? fmtWhen(x.at, x.hasTime, d.tz) : '不定时间'}`);
      break;
    }
    case 'done':
      x = store.setDone(acc, m.id, m.done !== false, d.now);
      if (x.done) d.clearPush(x.id);
      if (x.done) doneEvent(store, acc, x, d);
      break;
    case 'pin':
      x = store.pin(acc, m.id, m.day || null, m.order, d.now);
      break;
    case 'undo_plan':
      store.undoPlan(acc, d.now);
      break;
    case 'replan':
      d.toAwen(str(m.text, 500) || '帮我把待办重新排一下');
      break;
    case 'delete':
      x = store.remove(acc, m.id);
      if (x) d.clearPush(x.id);
      break;
    case 'restore':
      x = store.restore(acc, m.item, d.now);
      break;
    case 'snooze': {
      const min = Math.max(5, Math.min(7 * 24 * 60, Number(m.minutes) || 60));
      x = store.update(acc, m.id, { at: d.now + min * 60_000, hasTime: true, remind: true }, d.now);
      d.clearPush(x.id);
      break;
    }
    case 'convert': {
      const cur = store.get(acc, m.id);
      if (!cur) throw new Error('没有这条待办（可能已经删了）');
      if (cur.taskId) throw new Error('这条已经转成事项了');
      if (cur.convertAt && d.now - cur.convertAt < 10 * 60_000) throw new Error('刚交给 Awen 了，等她开好事项');
      const project = str(m.project, 120) || undefined;
      x = store.update(acc, m.id, { convertAt: d.now, ...(project ? { project } : {}) } as Record<string, unknown>, d.now);
      d.toAwen(convertText(x, String(m.text ?? ''), project));
      break;
    }
    default:
      throw new Error('不认识的操作');
  }
  d.changed();
  return x;
}
