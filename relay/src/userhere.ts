// 你本人正在事项里（你 12-18 说的：261 号事项你自己正在里面回答执行 AI，退出来发现 Awen 又在聊天里找你，没意义）。
// 这里只记事实、交给 Awen 判断要不要再在聊天里说，不替她定“你在事项里就不发”：
//  - 开着哪个事项页：网页上报（taskhere.js 发 task_presence），页面在前台才算；
//  - 在事项页里直接跟执行 AI 说过什么、什么时候（directMessage 里记）。
// 用到的地方（server.ts 接线）：交给 Awen 用自己的话说的输入（voiceInput 的 here）、叫她判断事项的 facts、聊天轮的事项列表；
// 系统兜底的直接推送（停 2 小时没人动）：这段停顿里你最近自己动过这个事项（开着、说过话、正在里面打字）就先不发（过了“最近”照常发）。
//
// 12-18 起记得更细（同一条 task_presence 消息里的 st，taskhere.js 报）：每台设备在哪一页、哪一个，在不在前台
// （网页切后台、安卓 App 切后台 / 锁屏），是手机还是电脑，正在哪个输入框里打字（只记哪个框、不记内容），最后一次操作是几点；
// 加上 Awen 的聊天读到哪条、几点读的（sup_read），事项的结果看没看过（会话的 readAt / finishedAt）。
// 都按“几点的数据”写成几行事实交给 Awen（stateLines / resultFacts），不替她定“在某页就不发”。
import type { WebSocket } from 'ws';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v > 0 ? v : def;
};

export const HERE = {
  /** 在事项里说过的话多久内算“最近”（给 Awen 看、兜底判断用） */
  recentMs: num('USER_HERE_RECENT_MS', 30 * 60_000),
  /** 网页多久没再报就不算开着（taskhere.js 每分钟补报一次；你离开电脑、页面还亮着时它报 null） */
  viewTtlMs: num('USER_HERE_VIEW_TTL_MS', 3 * 60_000),
  /** 每个事项记最近几句 */
  keep: 3,
  textMax: 200,
  /** 前台的页面多久没再报就当它可能已经离开了（前台每分钟补报一次） */
  stateTtlMs: num('USER_HERE_STATE_TTL_MS', 3 * 60_000),
  /** 多久没操作算走开了（和 taskhere.js 的 IDLE_MS 一致） */
  idleMs: 5 * 60_000,
  /** 断开的设备记多久（“最后一次在线”） */
  goneMs: 24 * 60 * 60_000,
};

export type Device = 'android-app' | 'desktop-app' | 'mobile-web' | 'web' | 'ios-app';
export const DEVICE_NAME: Record<Device, string> = { 'android-app': '安卓 App', 'desktop-app': '桌面 App', 'mobile-web': '手机网页', web: '电脑网页', 'ios-app': 'iPhone App' };
export interface Page { name: string; id?: string; taskId?: string; sub?: string }
export interface Typing { box: string; id?: string; taskId?: string; since: number }
/** 一个连接（一台设备上开着的一个页面）此刻的状态 */
export interface ConnState {
  acc: string;
  device: Device;
  page: Page;
  pageSince: number;
  front: boolean;
  /** 前台 / 后台从什么时候开始 */
  frontSince: number;
  /** 安卓 App 原生层报的（旧 App 没有） */
  app?: 'foreground' | 'background' | 'locked';
  typing?: Typing;
  lastInput: number;
  /** 最后一次收到上报 */
  at: number;
}
/** 页面 / 事项 / 工人的名字（server.ts 传进来） */
export interface Names { task: (id: string) => string | undefined; session: (id: string) => string | undefined }

const str = (x: unknown, max = 80) => (typeof x === 'string' && x ? x.slice(0, max) : undefined);
const PAGES = new Set(['chat', 'task', 'session', 'diff', 'files', 'term', 'settings', 'home', 'tasks', 'workers', 'needs', 'project', 'pg', 'new', 'add', 'invite']);
const BOXES = new Set(['chat', 'session', 'task-reply', 'new-task', 'new-worker', 'rules', 'other']);

/** 网页上报的 st 清洗成只认识的字段（不认识的页面 / 框记成 other；不收任何文字内容） */
export function cleanState(raw: unknown, fallback: Device): Omit<ConnState, 'acc' | 'pageSince' | 'frontSince' | 'lastInput' | 'at'> & { ago: number } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const p = (r.page && typeof r.page === 'object' ? r.page : {}) as Record<string, unknown>;
  const name = typeof p.name === 'string' && PAGES.has(p.name) ? p.name : 'other';
  const page: Page = { name, ...(str(p.id) ? { id: str(p.id) } : {}), ...(str(p.taskId) ? { taskId: str(p.taskId) } : {}), ...(str(p.sub, 40) ? { sub: str(p.sub, 40) } : {}) };
  const device = (['android-app', 'desktop-app', 'mobile-web', 'web', 'ios-app'] as const).find(d => d === r.device) ?? fallback;
  const app = (['foreground', 'background', 'locked'] as const).find(a => a === r.app);
  const t = r.typing && typeof r.typing === 'object' ? (r.typing as Record<string, unknown>) : undefined;
  const typing = t ? { box: typeof t.box === 'string' && BOXES.has(t.box) ? t.box : 'other', ...(str(t.id) ? { id: str(t.id) } : {}), ...(str(t.taskId) ? { taskId: str(t.taskId) } : {}), since: 0 } : undefined;
  const ago = Number.isFinite(r.ago) && r.ago >= 0 ? Math.min(Number(r.ago), 30 * 24 * 3600_000) : 0;
  return { device, page, front: r.front !== false && app !== 'background' && app !== 'locked', ...(app ? { app } : {}), ...(typing ? { typing } : {}), ago };
}

/** 页面写成人话 */
export function pageText(p: Page, n: Names): string {
  const task = (id?: string) => (id ? `事项「${n.task(id) ?? id}」[task:${id}]` : '事项');
  const sess = (id?: string) => (id ? `工人「${n.session(id) ?? id}」` : '工人');
  const ofTask = p.taskId ? `（属于${task(p.taskId)}）` : '';
  switch (p.name) {
    case 'chat': return 'Awen 聊天';
    case 'task': return `${task(p.id)}的页面`;
    case 'session': return `${sess(p.id)}的会话页${ofTask}`;
    case 'diff': return `${sess(p.id)}的改动页${ofTask}`;
    case 'files': return `${sess(p.id)}的文件页${ofTask}`;
    case 'term': return `${sess(p.id)}的终端页${ofTask}`;
    case 'settings': return p.sub === 'rules' ? '设置 → 规矩' : p.sub ? `设置（${p.sub}）` : '设置';
    case 'home': return '首页';
    case 'tasks': return '事项列表';
    case 'workers': return '工人列表';
    case 'needs': return '待处理列表';
    case 'project': case 'pg': return `项目页${p.id ? `「${p.id}」` : ''}`;
    case 'new': return '新建工人页';
    case 'add': return '添加项目页';
    default: return '别的页面';
  }
}

/** 在哪个框里打字写成人话 */
export function typingText(t: Typing, page: Page, n: Names): string {
  const task = (id?: string) => (id ? `事项「${n.task(id) ?? id}」` : '');
  switch (t.box) {
    case 'chat': return '在 Awen 聊天的输入框里';
    case 'session': return `在工人「${t.id ? n.session(t.id) ?? t.id : ''}」的回复框里${t.taskId ? `（${task(t.taskId)}）` : ''}`;
    case 'task-reply': return `在${task(t.taskId) || '事项页'}里回复工人「${t.id ? n.session(t.id) ?? t.id : ''}」的框里`;
    case 'new-task': return '在新建事项的输入框里';
    case 'new-worker': return '在新建工人的输入框里';
    case 'rules': return '在改规矩的输入框里';
    default: return `在${pageText(page, n)}的一个输入框里`;
  }
}

/** 事项结果看没看过：事项下面的会话做完一轮（finishedAt）以后用户打开过没有（readAt） */
export function resultFacts(sessions: { finishedAt?: number; readAt?: number }[], hhmm: (ts: number) => string, unseenOnly = false): string[] {
  const done = sessions.filter(s => s.finishedAt);
  if (!done.length) return [];
  const last = done.reduce((a, b) => ((b.finishedAt ?? 0) > (a.finishedAt ?? 0) ? b : a));
  const unseen = done.filter(s => !s.readAt || s.readAt < (s.finishedAt ?? 0));
  if (!unseen.length) return unseenOnly ? [] : [`这个事项最新一轮结果 ${hhmm(last.finishedAt!)} 出来，用户 ${hhmm(last.readAt!)} 打开看过`];
  return [`这个事项最新一轮结果 ${hhmm(last.finishedAt!)} 出来，用户还没打开看过${unseen.length > 1 ? `（${unseen.length} 个工人的结果没看）` : ''}`];
}

interface View { acc: string; taskId: string; since: number; seen: number }
export interface Said { at: number; text: string }

export class UserHere {
  private views = new Map<WebSocket | object, View>();
  private said = new Map<string, Said[]>();
  private conns = new Map<WebSocket | object, ConnState>();
  /** 断开的设备最后的样子（每个账号每种设备一条） */
  private gone = new Map<string, { device: Device; lastInput: number; at: number }>();
  /** Awen 聊天读到哪条、几点读的 */
  private supRead = new Map<string, { seq: number; at: number }>();

  /** 网页上报的状态（task_presence 的 st；旧网页没有 st 就不记） */
  report(ws: WebSocket | object, acc: string, raw: unknown, fallback: Device, now = Date.now()) {
    if (raw == null) return;
    const c = cleanState(raw, fallback);
    const cur = this.conns.get(ws);
    const same = cur && cur.acc === acc;
    const samePage = same && JSON.stringify(cur.page) === JSON.stringify(c.page);
    const typing = c.typing
      ? { ...c.typing, since: same && cur.typing && cur.typing.box === c.typing.box && cur.typing.id === c.typing.id ? cur.typing.since : now }
      : undefined;
    const { ago, ...rest } = c;
    this.conns.set(ws, {
      acc, ...rest, typing,
      pageSince: samePage ? cur.pageSince : now,
      frontSince: same && cur.front === c.front && cur.app === c.app ? cur.frontSince : now,
      lastInput: Math.max(now - ago, same ? Math.min(cur.lastInput, now) : 0),
      at: now,
    });
    if (!typing) delete this.conns.get(ws)!.typing;
  }
  /** Awen 聊天读到第 seq 条 */
  readSup(acc: string, seq: number, now = Date.now()) {
    this.supRead.set(acc, { seq, at: now });
  }
  /** 正在这个事项里打字（回执行 AI / 回工人），还没发出去 */
  typingIn(acc: string, taskId: string, now = Date.now()): boolean {
    for (const c of this.conns.values())
      if (c.acc === acc && c.typing && c.typing.taskId === taskId && now - c.at <= HERE.stateTtlMs) return true;
    return false;
  }
  /** 最后一次操作：几点、在哪台设备上 */
  lastAction(acc: string): { at: number; device: Device } | undefined {
    let best: { at: number; device: Device } | undefined;
    for (const c of this.conns.values()) if (c.acc === acc && (!best || c.lastInput > best.at)) best = { at: c.lastInput, device: c.device };
    for (const [k, g] of this.gone) if (k.startsWith(acc + '\n') && (!best || g.lastInput > best.at)) best = { at: g.lastInput, device: g.device };
    return best;
  }
  /**
   * 给 Awen 看的“用户此刻”：每台设备开着什么页面、在不在前台、在哪打字、最后操作几点；Awen 聊天读到哪。
   * 没有任何上报（旧网页 / 刚重启）就是空的。chat 由 server.ts 给（读到第几条、后面还有几条没读）。
   */
  stateLines(acc: string, n: Names, hhmm: (ts: number) => string, now = Date.now(), chat?: { lastSeq: number; unread: number }): string[] {
    const mine = [...this.conns.values()].filter(c => c.acc === acc).sort((a, b) => b.lastInput - a.lastInput);
    const out: string[] = [];
    for (const c of mine) {
      const where = pageText(c.page, n);
      const stale = now - c.at > HERE.stateTtlMs;
      let s = `${DEVICE_NAME[c.device]}：`;
      if (c.app === 'locked') s += `手机锁屏了（${hhmm(c.frontSince)} 起），停在${where}`;
      else if (!c.front) s += `${c.device === 'android-app' || c.device === 'ios-app' ? 'App 切到后台了' : '网页不在前台'}（${hhmm(c.frontSince)} 起），停在${where}`;
      else if (stale) s += `${hhmm(c.at)} 以后没再报（可能已经离开），当时开着${where}`;
      else {
        s += `在前台，开着${where}（${hhmm(c.pageSince)} 起）`;
        if (now - c.lastInput > HERE.idleMs) s += `，但 ${Math.round((now - c.lastInput) / 60_000)} 分钟没操作了`;
      }
      if (c.typing && !stale) s += `；正${typingText(c.typing, c.page, n)}打字（${hhmm(c.typing.since)} 起，还没发出去）`;
      s += `；最后操作 ${hhmm(c.lastInput)}`;
      out.push(s);
    }
    if (!mine.length) {
      const g = [...this.gone.entries()].filter(([k, v]) => k.startsWith(acc + '\n') && now - v.at <= HERE.goneMs).map(([, v]) => v).sort((a, b) => b.at - a.at)[0];
      if (g) out.push(`没有开着的页面（App、网页都没连着）；最近一次是${DEVICE_NAME[g.device]}，${hhmm(g.at)} 断开的`);
    }
    const last = this.lastAction(acc);
    if (last && out.length) out.push(`最后一次操作：${hhmm(last.at)}（${DEVICE_NAME[last.device]}）`);
    if (chat) {
      const r = this.supRead.get(acc);
      const when = r ? `（${hhmm(r.at)} 读的）` : '';
      out.push(chat.unread > 0 ? `Awen 聊天：还有 ${chat.unread} 条消息用户没看过${r ? `，上次读到第 ${r.seq} 条${when}` : ''}` : `Awen 聊天：消息用户都看过了${when}`);
    }
    return out.length ? [`用户此刻（${hhmm(now)} 的数据）：`, ...out.map(l => '- ' + l)] : [];
  }

  /** 此刻正看着 Awen 聊天：有设备开着聊天页、在前台、最近还在报、没走开（这时 Awen 说话不用推送） */
  watchingChat(acc: string, now = Date.now()): boolean {
    for (const c of this.conns.values())
      if (c.acc === acc && c.page.name === 'chat' && c.front && (c.app == null || c.app === 'foreground') && now - c.at <= HERE.stateTtlMs && now - c.lastInput <= HERE.idleMs)
        return true;
    return false;
  }
  /** 网页上报：这个连接正开着哪个事项（null = 没开着事项页 / 切到后台） */
  view(ws: WebSocket | object, acc: string, taskId: string | null | undefined, now = Date.now()) {
    const id = typeof taskId === 'string' ? taskId.slice(0, 80) : '';
    if (!id) return void this.views.delete(ws);
    const cur = this.views.get(ws);
    this.views.set(ws, { acc, taskId: id, since: cur && cur.acc === acc && cur.taskId === id ? cur.since : now, seen: now });
  }
  /** 连接断了 */
  drop(ws: WebSocket | object, now = Date.now()) {
    this.views.delete(ws);
    const c = this.conns.get(ws);
    if (c) {
      this.conns.delete(ws);
      this.gone.set(c.acc + '\n' + c.device, { device: c.device, lastInput: c.lastInput, at: now });
    }
  }
  /** 你在事项页里直接跟执行 AI 说了一句 */
  spoke(acc: string, taskId: string, text: string, now = Date.now()) {
    const k = acc + '\n' + taskId;
    const t = String(text ?? '').replace(/\s+/g, ' ').trim();
    // 顺手清掉早就不算“最近”的（关了 / 很久没动的事项不一直留着）
    for (const [key, l] of this.said) if (now - (l.at(-1)?.at ?? 0) > HERE.recentMs) this.said.delete(key);
    const list = [...(this.said.get(k) ?? []), { at: now, text: t.length > HERE.textMax ? t.slice(0, HERE.textMax - 1) + '…' : t }];
    this.said.set(k, list.slice(-HERE.keep));
  }
  /** 现在开着这个事项页的话，从什么时候开始开着（多台设备取最早的） */
  viewingSince(acc: string, taskId: string, now = Date.now()): number | undefined {
    let at: number | undefined;
    for (const v of this.views.values()) if (v.acc === acc && v.taskId === taskId && now - v.seen <= HERE.viewTtlMs) at = at == null ? v.since : Math.min(at, v.since);
    return at;
  }
  /** 最近（recentMs 内）在这个事项里说过的话 */
  recent(acc: string, taskId: string, now = Date.now()): Said[] {
    return (this.said.get(acc + '\n' + taskId) ?? []).filter(s => now - s.at <= HERE.recentMs);
  }
  /** 你在 since 之后、最近（recentMs 内）动过这个事项：说过话，或者现在正开着它 */
  activeSince(acc: string, taskId: string, since: number, now = Date.now()): boolean {
    if (this.viewingSince(acc, taskId, now) != null || this.typingIn(acc, taskId, now)) return true;
    return this.recent(acc, taskId, now).some(s => s.at >= since);
  }
  /** 给 Awen 看的事实（没有就是空的） */
  facts(acc: string, taskId: string, hhmm: (ts: number) => string, now = Date.now()): string[] {
    const out: string[] = [];
    const v = this.viewingSince(acc, taskId, now);
    if (v != null) out.push(`用户本人现在正开着这个事项的页面（${hhmm(v)} 打开的）`);
    for (const c of this.conns.values())
      if (c.acc === acc && c.typing?.taskId === taskId && now - c.at <= HERE.stateTtlMs)
        out.push(`用户本人正在这个事项里打字回复（${DEVICE_NAME[c.device]}，${hhmm(c.typing.since)} 起，还没发出去）`);
    for (const s of this.recent(acc, taskId, now)) out.push(`用户本人 ${hhmm(s.at)} 在这个事项页里直接对执行 AI 说：「${s.text}」`);
    return out;
  }
  /** 测试用 */
  clear() {
    this.views.clear();
    this.said.clear();
    this.conns.clear();
    this.gone.clear();
    this.supRead.clear();
  }
}
