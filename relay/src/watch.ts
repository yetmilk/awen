// 观察中：负责 AI 标做完时带 watch（或者用户说“先观察 N 天”，负责 AI 照样用 mark_done 带 watch），事项进入观察期。
// 状态在“做完了，待关闭”和“已关闭”之间：不用用户点关闭——到期没复发，系统自动关闭并推一条结论；复发了回到进行中，唤起负责 AI 重新处理。
//
// - 存在事项上（TaskInfo.watch，跟事项文件一起持久化）：开始 / 到期时间、复发次数、观察说明。relay 重启后每分钟的检查照样按到期时间走。
// - 到期：先让负责 AI 开一轮做最终核对（watch_report：没复发就自动关闭、写结论；复发了就重开）。
//   负责 AI 一直没回报（电脑不在线、旧版电脑端没有 watch_report）：过了宽限时间系统自己关（明确的复发早就重开了）。
// - 信号：电脑端掉线、内存 / 磁盘告警、本事项的工人出错（负责 AI 标的 kinds 里有的才盯），用户说“又出现了”由负责 AI watch_report。
//   明确的信号直接算复发；不明确的（第一次掉线、负责 AI 判断拿不准的）只在事项聊天里提醒，不重开。
// 调度和接线在 server.ts（watch.tick 每分钟、各信号处调 watch.signal），这里是规则本身，方便测试。
import crypto from 'node:crypto';
import type { TaskInfo, TaskWatch, WatchKind } from '../../shared/protocol';
import type { TaskStore } from './tasks';

/** 环境变量里的数（测试时调小） */
const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v > 0 ? v : def;
};

export const WATCH = {
  /** 不写天数时观察几天 */
  defaultDays: 3,
  /** 最多观察几天 */
  maxDays: 30,
  /** 一天多长（测试时调小） */
  dayMs: num('WATCH_DAY_MS', 24 * 3600_000),
  /** 多久检查一次到期 */
  tickMs: num('WATCH_TICK_MS', 60_000),
  /** 到期后等负责 AI 核对多久，还没回报就系统自己关 */
  finalGraceMs: num('WATCH_FINAL_GRACE_MS', 2 * 3600_000),
  /** 电脑端掉线第几次算复发（之前的只提醒：一次掉线可能只是网络抖动） */
  offlineRelapse: 2,
  /** 同一种信号多久内只算一次（内存告警来回跳） */
  dedupMs: 10 * 60_000,
  /** 观察说明、一条信号的字数上限 */
  signalsMax: 300,
  textMax: 200,
  /** 最多记几条信号 */
  eventsMax: 20,
};

export const WATCH_KINDS: WatchKind[] = ['offline', 'mem', 'disk', 'worker_error'];
export const WATCH_KIND_LABEL: Record<WatchKind | 'user' | 'note', string> = {
  offline: '电脑端掉线',
  mem: '内存告警',
  disk: '磁盘告警',
  worker_error: '工人出错',
  user: '用户说又出现了',
  note: '负责 AI 记下',
};

const one = (t: unknown, max: number) =>
  String(t ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export interface WatchConfig {
  days: number;
  signals?: string;
  kinds: WatchKind[];
}

/**
 * mark_done 的 watch 参数：true / 天数 / { days, signals, kinds }。没带（undefined / null / false）返回 undefined。
 * 天数默认 3，可以是小数（0.5 天），最多 30 天。kinds 只认 WATCH_KINDS 里的。
 */
export function parseWatch(raw: unknown): WatchConfig | undefined {
  if (raw == null || raw === false) return undefined;
  const o: Record<string, unknown> = raw === true ? {} : typeof raw === 'number' ? { days: raw } : typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (typeof raw !== 'object' && typeof raw !== 'number' && raw !== true) throw new Error('watch 要写成 { days, signals, kinds }');
  let days = WATCH.defaultDays;
  if (o.days != null && o.days !== '') {
    days = Number(o.days);
    if (!Number.isFinite(days) || days <= 0) throw new Error('watch.days 要是大于 0 的天数（默认 3）');
    if (days > WATCH.maxDays) throw new Error(`watch.days 最多 ${WATCH.maxDays} 天`);
    days = Math.round(days * 100) / 100;
  }
  const signals = one(o.signals, WATCH.signalsMax);
  const rawKinds = Array.isArray(o.kinds) ? o.kinds : o.kinds != null ? [o.kinds] : [];
  const kinds = WATCH_KINDS.filter((k) => rawKinds.map(String).includes(k));
  const bad = rawKinds.map(String).filter((k) => !WATCH_KINDS.includes(k as WatchKind));
  if (bad.length) throw new Error(`watch.kinds 只能是 ${WATCH_KINDS.join(' / ')}（不认得：${bad.join('、')}）`);
  return { days, ...(signals ? { signals } : {}), kinds };
}

/** 开始观察（重新进入观察期时接着算之前的复发次数） */
export function startWatch(prev: TaskWatch | undefined, cfg: WatchConfig, result: string, now: number): TaskWatch {
  return {
    id: crypto.randomUUID(),
    since: now,
    until: now + Math.round(cfg.days * WATCH.dayMs),
    days: cfg.days,
    result: one(result, WATCH.textMax),
    ...(cfg.signals ? { signals: cfg.signals } : {}),
    kinds: cfg.kinds,
    relapses: prev?.relapses ?? 0,
  };
}

/** 事项现在是不是“观察中” */
export const watchActive = (t: TaskInfo | undefined): t is TaskInfo & { watch: TaskWatch } => !!t?.watch && t.status !== 'closed' && !t.watch.endedAt;

/** 还剩几天（不足一天算一天；到期了是 0） */
export const watchDaysLeft = (w: TaskWatch, now: number) => Math.max(0, Math.ceil((w.until - now) / WATCH.dayMs));

/** 天数写成人话（3 / 0.5） */
export const fmtDays = (d: number) => String(Math.round(d * 100) / 100);

/** 事项列表、看板上的一句：“观察中 · 还剩2天 · 复发1次” */
export function watchLabel(w: TaskWatch, now: number): string {
  const left = w.checkAt || w.until <= now ? '到期核对中' : `还剩${watchDaysLeft(w, now)}天`;
  return `观察中 · ${left} · 复发${w.relapses}次`;
}

/**
 * 给人看的现状：观察中的事项，负责 AI 在观察开始以前写的现状（“部署中，等部署完核对”）早就过时了，换成观察的结果；
 * 观察开始后写的照常用。负责 AI 自己看的“你上次写的现状”不走这里。
 */
export function liveStatusText(t: TaskInfo): string | undefined {
  if (watchActive(t) && (t.statusAt ?? 0) < t.watch.since) return `观察中：${t.watch.result}`;
  return t.statusText;
}

/** 到期了、还没让负责 AI 核对 */
export const watchDue = (t: TaskInfo, now: number) => watchActive(t) && !t.watch.checkAt && t.watch.until <= now;
/** 让负责 AI 核对过了宽限时间还没回报 */
export const watchGraceOver = (t: TaskInfo, now: number) => watchActive(t) && !!t.watch.checkAt && now - t.watch.checkAt >= WATCH.finalGraceMs;

function addEvent(w: TaskWatch, e: NonNullable<TaskWatch['events']>[number]): TaskWatch {
  return { ...w, events: [...(w.events ?? []), e].slice(-WATCH.eventsMax) };
}

/** 观察期里不明确、只提醒过的信号有几条 */
const remindCount = (w: TaskWatch) => (w.events ?? []).filter((e) => !e.relapse && e.kind !== 'note').length;

/**
 * 收到一个信号怎么算：ignore 不是这个观察期盯的（或者刚算过同一种）/ remind 不明确，只提醒 / relapse 复发。
 * 掉线：第 offlineRelapse 次才算复发（第一次可能只是网络抖动）；内存 / 磁盘告警、工人出错：盯了就算复发。
 */
export function classifySignal(w: TaskWatch, kind: WatchKind, now: number): 'ignore' | 'remind' | 'relapse' {
  if (!w.kinds.includes(kind)) return 'ignore';
  const evs = (w.events ?? []).filter((e) => e.kind === kind);
  const last = evs.at(-1);
  if (last && now - last.at < WATCH.dedupMs) return 'ignore';
  if (kind === 'offline') return evs.length + 1 >= WATCH.offlineRelapse ? 'relapse' : 'remind';
  return 'relapse';
}

/** 观察结束、回到进行中（复发） */
export function endWatch(w: TaskWatch, reason: string, now: number, kind: WatchKind | 'user' | 'note' = 'note'): TaskWatch {
  const text = one(reason, WATCH.textMax);
  return { ...addEvent(w, { at: now, kind, text, relapse: true }), relapses: w.relapses + 1, endedAt: now, endReason: text };
}

/** 自动关闭时给你的结论 */
export function watchConclusion(w: TaskWatch, note?: string): string {
  const n = remindCount(w);
  const extra = one(note, WATCH.textMax);
  return (
    `观察${fmtDays(w.days)}天没再出现，已确认完成并关闭` +
    (n ? `（期间有 ${n} 次不明确的信号，核对后不算复发）` : '') +
    (extra ? `：${extra}` : '')
  );
}

/** 进入观察期时事项聊天里的一句 */
export function watchStartText(w: TaskWatch, tz?: string): string {
  const until = fmtDate(w.until, tz);
  return (
    `做完了：${w.result}\n先观察 ${fmtDays(w.days)} 天（到 ${until}）` +
    (w.signals ? `，看：${w.signals}` : '') +
    (w.kinds.length ? `；系统自动盯：${w.kinds.map((k) => WATCH_KIND_LABEL[k]).join('、')}` : '') +
    `。\n期间没再出现，系统自动关闭并告诉你，不用你点关闭；又出现了直接在这里说，会重新处理${w.relapses ? `（之前复发过 ${w.relapses} 次）` : ''}。`
  );
}

function fmtDate(ts: number, tz?: string) {
  try {
    return new Date(ts).toLocaleString('zh-CN', { timeZone: tz || 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return new Date(ts).toISOString().slice(5, 16).replace('T', ' ');
  }
}

/** 负责 AI 输入里的“观察中”一节（D：把用户 / AI 写的内容包进不可信数据标记） */
export function watchPromptSection(t: TaskInfo, now: number, D: (x: unknown) => string, tz?: string): string | undefined {
  if (!watchActive(t)) return undefined;
  const w = t.watch;
  const evs = (w.events ?? []).map((e) => `- ${fmtDate(e.at, tz)} ${WATCH_KIND_LABEL[e.kind]}：${D(e.text)}${e.relapse ? '（算复发）' : '（只提醒）'}`);
  return (
    `## 事项在观察中（${watchLabel(w, now)}）\n结果：${D(w.result)}。开始 ${fmtDate(w.since, tz)}，到期 ${fmtDate(w.until, tz)}` +
    (w.signals ? `\n要观察的：${D(w.signals)}` : '') +
    `\n系统自动盯：${w.kinds.length ? w.kinds.map((k) => WATCH_KIND_LABEL[k]).join('、') : '（没有，只看用户反馈）'}` +
    (evs.length ? `\n观察期里的信号：\n${evs.join('\n')}` : '\n观察期里还没有信号。') +
    '\n到期没复发系统会自动关闭并告诉用户，不用问用户能不能关闭。' +
    '\n用户说问题又出现了（或者你确认复发了）：先 watch_report（relapsed: true，text 写出现了什么），事项回到进行中，再照常派活处理，修好后再 mark_done（可以再带 watch）。' +
    '\n拿不准算不算复发（说法含糊、可能是别的问题）：watch_report（relapsed: false）记下，只提醒不重开，必要时 say 问用户一句。' +
    (w.checkAt
      ? '\n**观察期到期了，这一轮做最终核对**：看上面的信号、事项聊天，有必要就用 read_worker / list_workers 查。没复发就 watch_report（relapsed: false，text 写一句结论），系统自动关闭并推送结论；复发了就 watch_report（relapsed: true）并重新处理。'
      : '')
  );
}

/** 到期时叫负责 AI 核对的说明 */
export function finalCheckNote(t: TaskInfo & { watch: TaskWatch }): string {
  return `观察期（${fmtDays(t.watch.days)} 天）到期了，请做最终核对：没复发就 watch_report（relapsed: false，写一句结论），系统自动关闭事项并告诉用户；复发了就 watch_report（relapsed: true）再重新处理。`;
}

/** 复发时叫负责 AI 重新处理的说明 */
export function relapseNote(reason: string): string {
  return `观察期内又出现了：${one(reason, WATCH.textMax)}。事项已经回到进行中，请重新处理（看清原因、派工人修），修好后再 mark_done（可以再带 watch 观察）。`;
}

// ---------- 调度：每分钟检查、收信号、负责 AI 的 watch_report（server.ts 接线） ----------

export interface WatchDeps {
  tasks: TaskStore;
  /** 事项聊天里记一条系统消息 */
  say(acc: string, t: TaskInfo, text: string): void;
  /** 推送到手机 */
  push(acc: string, t: TaskInfo, title: string, body: string): void;
  /** 叫负责 AI 开一轮（note 写进这一轮的输入；电脑不在线就等连上再开） */
  wake(acc: string, t: TaskInfo, note: string): void;
  /** 系统关闭事项（停着的工人一起归档），conclusion 是结论 */
  close(acc: string, t: TaskInfo, conclusion: string): void;
  /** 事项还有工人在跑（先不自动关） */
  busy(acc: string, t: TaskInfo): boolean;
  /** 事项相关的电脑 id（事项所在的电脑、工人所在的电脑） */
  machinesOf(acc: string, t: TaskInfo): string[];
  /** 事项变了：发给网页 */
  changed(acc: string): void;
  now?: () => number;
}

export class WatchHub {
  constructor(private d: WatchDeps) {}

  private now() {
    return this.d.now?.() ?? Date.now();
  }

  /** 每分钟：到期的叫负责 AI 核对；核对超时没回报的系统自己关 */
  tick() {
    const now = this.now();
    for (const acc of this.d.tasks.accounts()) {
      for (const t of [...this.d.tasks.list(acc)]) {
        if (!watchActive(t)) continue;
        try {
          if (watchGraceOver(t, now)) {
            if (this.d.busy(acc, t)) continue; // 有工人在跑（负责 AI 派去核对的）：等它停下
            this.finish(acc, t, '负责 AI 没在到期后回报，期间也没有复发的信号');
          } else if (watchDue(t, now)) {
            this.d.tasks.lead(acc, t.id, { watch: { ...t.watch, checkAt: now } });
            const cur = this.d.tasks.get(acc, t.id)!;
            this.d.wake(acc, cur, finalCheckNote(cur as TaskInfo & { watch: TaskWatch }));
            this.d.changed(acc);
          }
        } catch (err) {
          console.warn(`[watch] ${acc} 事项 ${t.id} 检查出错：${(err as Error).message}`);
        }
      }
    }
  }

  /** 没复发：自动关闭，推一条结论 */
  private finish(acc: string, t: TaskInfo & { watch: TaskWatch }, note?: string) {
    const conclusion = watchConclusion(t.watch, note);
    this.d.close(acc, t, conclusion);
    this.d.push(acc, t, `「${t.title}」已确认完成`, conclusion);
  }

  /** 复发：观察结束、回到进行中，聊天里说、推送，wake 时叫负责 AI 开一轮重新处理 */
  relapse(acc: string, t: TaskInfo & { watch: TaskWatch }, reason: string, kind: WatchKind | 'user' | 'note', wake: boolean) {
    const w = endWatch(t.watch, reason, this.now(), kind);
    this.d.tasks.lead(acc, t.id, { watch: w });
    const cur = this.d.tasks.get(acc, t.id)!;
    this.d.say(acc, cur, `观察期内又出现了：${w.endReason}。事项回到进行中（第 ${w.relapses} 次复发），负责 AI 重新处理。`);
    this.d.push(acc, cur, `「${t.title}」又出现了`, `${w.endReason}（第 ${w.relapses} 次复发），已回到进行中`);
    if (wake) this.d.wake(acc, cur, relapseNote(reason));
    this.d.changed(acc);
  }

  /**
   * 系统收到一个信号：machineId 是哪台电脑的（掉线、内存、磁盘），taskId 是哪个事项的（工人出错）。
   * 每个在观察、盯着这种信号的事项：明确的算复发（重开 + 叫负责 AI），不明确的只提醒
   */
  signal(acc: string, at: { machineId?: string; taskId?: string }, kind: WatchKind, text: string) {
    const now = this.now();
    for (const t of [...this.d.tasks.list(acc)]) {
      if (!watchActive(t)) continue;
      if (at.taskId && t.id !== at.taskId) continue;
      if (at.machineId && !this.d.machinesOf(acc, t).includes(at.machineId)) continue;
      const how = classifySignal(t.watch, kind, now);
      if (how === 'ignore') continue;
      const msg = `${WATCH_KIND_LABEL[kind]}：${one(text, WATCH.textMax)}`;
      console.log(`[watch] ${acc} 事项 ${t.id} ${how === 'relapse' ? '复发' : '提醒'}：${msg}`);
      if (how === 'relapse') {
        this.relapse(acc, t, msg, kind, true);
        continue;
      }
      this.d.tasks.lead(acc, t.id, { watch: addEvent(t.watch, { at: now, kind, text: one(text, WATCH.textMax) }) });
      this.d.say(acc, this.d.tasks.get(acc, t.id)!, `观察中收到一个信号：${msg}。还不能确定是复发，先记下不重开；再出现会重新处理。`);
      this.d.changed(acc);
    }
  }

  /** 负责 AI 的 watch_report：relapsed 复发了（回到进行中）；没复发：到期核对时自动关闭，观察期中只记下 */
  report(acc: string, taskId: string, a: { relapsed?: unknown; text?: unknown }): { ok: true; note: string } {
    const t = this.d.tasks.get(acc, taskId);
    if (!watchActive(t)) throw new Error('这个事项不在观察中（没有用 mark_done 带 watch 进入观察期，或者已经回到进行中）');
    const text = one(a.text, WATCH.textMax);
    if (!text) throw new Error('text 不能为空：写一句出现了什么 / 核对的结论');
    if (a.relapsed === true || a.relapsed === 'true') {
      this.relapse(acc, t, text, 'user', false);
      return { ok: true, note: `已回到进行中（第 ${t.watch.relapses + 1} 次复发），用户收到了推送。接着派活处理，修好后再 mark_done（可以再带 watch）` };
    }
    if (t.watch.checkAt) {
      if (this.d.busy(acc, t)) throw new Error('还有工人在跑：等它们停下、看过结果再回报');
      this.finish(acc, t, text);
      return { ok: true, note: '没复发：事项已自动关闭，结论推送给用户了' };
    }
    this.d.tasks.lead(acc, t.id, { watch: addEvent(t.watch, { at: this.now(), kind: 'note', text }) });
    this.d.say(acc, this.d.tasks.get(acc, t.id)!, `观察中记下：${text}（不算复发，继续观察）`);
    this.d.changed(acc);
    return { ok: true, note: '记下了，继续观察（不算复发）；到期没复发系统自动关闭' };
  }
}
