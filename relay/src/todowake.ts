// 叫醒 Awen 看待办（12-21 待办智能排期，方案见 docs/proposals/awen-todo-plan/）：
// 以前待办到点只推送手机，Awen 只有“回头看”（挂在事项上）能定时醒来。这里管三种叫醒：
//  - 定时：Awen 用 set_wake 挂的（每天几点 / 某个时间），节奏写在用户的规矩里，系统不替她定；
//  - 待办到点：待办上设的 wake（usertodos.ts 的 tick 报上来）；
//  - 有变化：前置做完、关联事项做完待关闭 / 关闭、用户改了截止时间……攒一会儿合成一次。
// 叫醒 = 记一件“要 Awen 看”的事，server.ts 叫醒她跑一轮带工具的聊天轮（和 awentodo.ts 一样的路），
// 这一轮不算用户说的话。这一轮正常结束就算看过了；出错再交一轮，还不行就丢掉（下次定时还会来）。
//
// 只放规则和表（接线在 server.ts）。防失控上限：挂着的定时最多 maxWakes 个；“有变化”一天最多叫 eventMax 次。
import fs from 'node:fs';
import path from 'node:path';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v > 0 ? v : def;
};

export const WAKE = {
  maxWakes: 20,
  /** “有变化”攒多久合成一次 */
  eventDelayMs: num('TODO_EVENT_DELAY_MS', 5 * 60_000),
  /** “有变化”一天最多叫几次 */
  eventMax: 6,
  /** 一次最多带几条变化 */
  eventLines: 10,
  /** 到点后这么久才发现（relay 停过）就不补叫 */
  lateMs: 2 * 3600_000,
  /** 出错再交几轮 */
  tries: 2,
  noteMax: 300,
};

/** 定时的归属：todo 跟待办有关（待办页弹窗也列）；other 其他提醒（只在设置 › 自动唤醒里列） */
export type WakeKind = 'todo' | 'other';
/** 旧数据没写 kind：挂在待办上的、备注里说待办的算 todo，其他算 other（只给 12-21 之前挂的用） */
export const wakeKindOf = (w: { kind?: WakeKind; todoId?: string; note?: string }): WakeKind =>
  w.kind === 'todo' || w.kind === 'other' ? w.kind : w.todoId || /待办/.test(w.note ?? '') ? 'todo' : 'other';

export interface Wake {
  id: string;
  kind?: WakeKind;
  /** 每天几点（HH:MM，账号时区） */
  daily?: string;
  /** 某个时间（毫秒） */
  at?: number;
  /** 挂在哪条待办上（只是记着，醒来时带上） */
  todoId?: string;
  note: string;
  /** 上次叫的那个时间点 */
  lastFired?: number;
  createdAt: number;
}

/** 要 Awen 看的一件 */
export interface WakeDue {
  id: string;
  kind: 'timer' | 'todo' | 'change';
  /** 几点该叫的 */
  at: number;
  note: string;
  todoId?: string;
  tries: number;
  /** timer 的归属（todo / change 都是待办） */
  about?: WakeKind;
}

type Acc = { wakes: Wake[]; due: WakeDue[]; changes: { text: string; at: number }[]; events: { day: string; n: number }; seq: number };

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

/** 每天 HH:MM 在 now 之前最近的那一次（毫秒）：今天的到了就是今天的，没到就是昨天的 */
export function lastDaily(hhmm: string, now: number, tz: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  const w = wall(now, tz);
  const want = h * 60 + m;
  const back = (w.min - want + 1440) % 1440; // 往前倒几分钟到那个钟点
  return Math.floor(now / 60_000) * 60_000 - back * 60_000;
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
        if (Array.isArray(j.wakes)) a = { wakes: j.wakes.map((w: Wake) => ({ ...w, kind: wakeKindOf(w) })), due: Array.isArray(j.due) ? j.due : [], changes: Array.isArray(j.changes) ? j.changes : [], events: j.events ?? { day: '', n: 0 }, seq: Number(j.seq) || 0 };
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
  set(acc: string, w: { id?: string; daily?: string; at?: number; todoId?: string; kind?: string; note: string }, now: number): Wake {
    const a = this.load(acc);
    const note = str(w.note, WAKE.noteMax);
    if (!note) throw new Error('note 不能为空：写醒来要看什么');
    const daily = w.daily ? String(w.daily).trim() : undefined;
    if (daily != null && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(daily)) throw new Error(`daily 写成 HH:MM（例如 09:00）：${daily}`);
    if (!daily && !(Number(w.at) > 0)) throw new Error('要写 daily（每天几点）或者 at（某个时间）');
    if (!daily && Number(w.at) <= now) throw new Error('at 已经过了');
    const id = str(w.id, 40);
    const old = id ? a.wakes.find(x => x.id === id) : undefined;
    if (!old && a.wakes.length >= WAKE.maxWakes) throw new Error(`最多挂 ${WAKE.maxWakes} 个，先 cancel_wake 不要的`);
    if (w.kind != null && w.kind !== '' && w.kind !== 'todo' && w.kind !== 'other') throw new Error(`kind 只能是 todo 或 other：${w.kind}`);
    const kind: WakeKind = w.kind === 'todo' || w.kind === 'other' ? w.kind : old?.kind ?? (w.todoId ? 'todo' : 'other');
    const hhmm = daily ? daily.padStart(5, '0') : undefined;
    const x: Wake = {
      id: old?.id ?? (id || 'wk' + (++a.seq).toString(36) + now.toString(36).slice(-3)),
      kind,
      ...(hhmm ? { daily: hhmm } : { at: Number(w.at) }),
      ...(w.todoId ? { todoId: str(w.todoId, 40) } : {}),
      note,
      createdAt: old?.createdAt ?? now,
    };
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

  /** 撤销取消：原样放回（已经挂满了就不放） */
  restore(acc: string, w: Wake) {
    const a = this.load(acc);
    if (a.wakes.some(x => x.id === w.id) || a.wakes.length >= WAKE.maxWakes) return;
    a.wakes = [...a.wakes, w];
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
  change(acc: string, text: string, now: number) {
    const a = this.load(acc);
    const t = str(text, 200);
    if (!t || a.changes.some(c => c.text === t)) return;
    a.changes = [...a.changes, { text: t, at: now }].slice(-WAKE.eventLines);
    this.save(acc);
  }

  /** 走一步：到点的定时、攒够的变化 → 要 Awen 看的；返回有没有新的 */
  tick(acc: string, now: number, tz: string): boolean {
    const a = this.load(acc);
    let added = false, changed = false;
    for (const w of a.wakes) {
      const due = w.daily ? lastDaily(w.daily, now, tz) : w.at!;
      if (due > now) continue;
      // 每天的：新挂的不补今天已经过了的那次
      if (w.daily && w.lastFired == null && due < w.createdAt) { w.lastFired = due; changed = true; continue; }
      if (w.lastFired != null && w.lastFired >= due) continue;
      w.lastFired = due;
      changed = true;
      if (now - due > WAKE.lateMs) continue;
      a.due.push({ id: 'd' + (++a.seq).toString(36), kind: 'timer', about: wakeKindOf(w), at: due, note: w.note, ...(w.todoId ? { todoId: w.todoId } : {}), tries: 0 });
      added = true;
    }
    // 某个时间的叫过就拿掉
    const left = a.wakes.filter(w => w.daily || w.lastFired == null);
    if (left.length !== a.wakes.length) { a.wakes = left; changed = true; }
    if (a.changes.length && now - a.changes[0].at >= WAKE.eventDelayMs) {
      const day = wall(now, tz).day;
      if (a.events.day !== day) a.events = { day, n: 0 };
      if (a.events.n < WAKE.eventMax) {
        a.events.n++;
        a.due.push({ id: 'd' + (++a.seq).toString(36), kind: 'change', at: now, note: a.changes.map(c => c.text).join('；'), tries: 0 });
        added = true;
      }
      a.changes = [];
      changed = true;
    }
    // 太久没轮到 Awen（电脑一直不在线）的不再叫
    const fresh = a.due.filter(x => now - x.at < 12 * 3600_000);
    if (fresh.length !== a.due.length) { a.due = fresh; changed = true; }
    if (changed || added) this.save(acc);
    return added || a.due.length > 0;
  }

  /** 现在要 Awen 看的（交给这一轮） */
  pending(acc: string): WakeDue[] {
    return this.load(acc).due;
  }

  /** 带着这几件的那一轮结束了：正常结束就算看过；出错再交一轮，还不行丢掉 */
  end(acc: string, ids: string[], ok: boolean): boolean {
    const a = this.load(acc);
    let retry = false;
    a.due = a.due.flatMap(x => {
      if (!ids.includes(x.id)) return [x];
      if (ok || x.tries + 1 >= WAKE.tries) return [];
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
  const about = (x: WakeDue): WakeKind => (x.kind === 'timer' ? x.about ?? (x.todoId ? 'todo' : 'other') : 'todo');
  const label = (x: WakeDue) => (x.kind === 'timer' ? (about(x) === 'todo' ? '你挂的定时 · 待办' : '你挂的定时 · 提醒') : x.kind === 'todo' ? '待办上设的叫醒' : '待办有变化');
  const allTodo = items.every((x) => about(x) === 'todo');
  const title = allTodo ? '叫醒你来看待办' : items.every((x) => about(x) === 'other') ? '你挂的定时到点了' : '你挂的定时到点了 / 来看待办';
  return [`## ${title}（${items.length} 件）`,
    '这一轮是系统按下面的事叫醒你的，不是用户说的话。要跟用户说话用 post_message（不调用就不发消息）。',
    ...items.map(x => `- [${fmt(x.at)} ${label(x)}] ${D(x.note)}`)].join('\n');
}
