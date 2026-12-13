// 终端转发：relay 只在网页和 agent 之间转发终端的输入输出，并保证终端只属于一个账号的一个会话。
// - 终端开在会话所在的电脑和工作目录里，终端 id 由 relay 生成，记下它属于哪个账号、哪台电脑、哪个会话；
//   网页的每个操作都先核对“这个终端是不是这个账号的”，不同账号、不同会话之间互相看不到。
// - 输出由 agent 合批后发来，relay 只转给接上了这个终端的网页；某个网页太慢（积压太多）就先丢掉给它的输出，
//   等它缓过来再用 agent 的缓冲整段重画（term_reset），不拖慢别人，也不会把 relay 的内存撑爆。
// - 终端里的输入输出不写进会话历史，只在时间线上记一条“打开了终端”。
// - 设置：账号总开关（默认开）和单台电脑的开关，存在 DATA_DIR/terminal.json。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';
import type { AgentTermInfo, AgentToRelay, ClientToRelay, RelayToAgent, RelayToClient, SessionEventBody, SessionMeta, TermInfo, TermSettings, WorkspaceSpec } from '../../shared/protocol';

/** server.ts 里的电脑（这里只用到这几个字段） */
export interface TermMachine {
  key: string;
  accountId: string;
  id: string;
  name: string;
  ws: WebSocket | null;
  features?: string[];
}

export interface TermDeps {
  dataDir: string;
  getSession(acc: string, id: string): SessionMeta | undefined;
  sessionMachine(meta: SessionMeta): { machine: TermMachine; projectId: string } | null;
  accountMachines(acc: string): TermMachine[];
  wsSpec(meta: SessionMeta): WorkspaceSpec | undefined;
  send(ws: WebSocket | null | undefined, msg: RelayToClient | RelayToAgent): void;
  broadcast(acc: string, msg: RelayToClient): void;
  agentCall<T>(machine: TermMachine, msg: Extract<RelayToAgent, { reqId: string }>, timeout?: number): Promise<T>;
  appendEvent(sessionId: string, body: SessionEventBody): void;
}

/** 每台电脑、每个账号最多同时开的终端数 */
export const TERM_MAX_MACHINE = 8;
export const TERM_MAX_ACCOUNT = 20;
/** 一次输入最多这么多字符 */
const INPUT_MAX = 64 * 1024;
/** 网页连接上积压超过这么多就丢掉给它的输出，降到 RESYNC 以下再整段重画 */
const CLIENT_HIGH = 2 * 1024 * 1024;
const CLIENT_RESYNC = 256 * 1024;
/** 每个网页连接每 10 秒最多开 / 接终端这么多次 */
const RATE_N = 20;
const RATE_MS = 10_000;
/** 重放等网页的积压降下来最多等这么久 */
const DRAIN_MAX_MS = 30_000;

interface Viewer {
  /** 正在等缓冲重放（重放之前到的输出不转，免得重复） */
  waiting: boolean;
  /** 丢过输出，要整段重画 */
  stale: boolean;
}

interface RTerm {
  info: AgentTermInfo;
  acc: string;
  machineKey: string;
  viewers: Map<WebSocket, Viewer>;
}

let D: TermDeps;
const terms = new Map<string, RTerm>();
/** 正在开（已经发给电脑、还没回复）的终端：键是账号或电脑，算进数量限制 */
const opening = new Map<string, number>();
const bump = (k: string, d: number) => {
  const n = (opening.get(k) ?? 0) + d;
  if (n > 0) opening.set(k, n);
  else opening.delete(k);
};
/** 每个网页连接最近开 / 接终端的时间（限流） */
const rate = new WeakMap<WebSocket, number[]>();
function limited(ws: WebSocket): boolean {
  const now = Date.now();
  const list = (rate.get(ws) ?? []).filter((t) => now - t < RATE_MS);
  rate.set(ws, list);
  if (list.length >= RATE_N) return true;
  list.push(now);
  return false;
}

/** 等这个网页的积压降到 CLIENT_HIGH 以下再发大块数据（最多等 DRAIN_MAX_MS） */
async function drained(ws: WebSocket): Promise<boolean> {
  const end = Date.now() + DRAIN_MAX_MS;
  while (ws.readyState === WebSocket.OPEN && ws.bufferedAmount > CLIENT_HIGH) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
  return ws.readyState === WebSocket.OPEN;
}
let settingsFile = '';
let settings: { off: string[]; machinesOff: string[] } = { off: [], machinesOff: [] };

export function initTerminals(deps: TermDeps) {
  D = deps;
  settingsFile = path.join(deps.dataDir, 'terminal.json');
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings = { off: Array.isArray(raw.off) ? raw.off.map(String) : [], machinesOff: Array.isArray(raw.machinesOff) ? raw.machinesOff.map(String) : [] };
  } catch {}
}

function saveSettings() {
  // 只给 relay 自己读写
  fs.writeFileSync(settingsFile + '.tmp', JSON.stringify(settings, null, 1), { mode: 0o600 });
  fs.chmodSync(settingsFile + '.tmp', 0o600);
  fs.renameSync(settingsFile + '.tmp', settingsFile);
}

const accountOn = (acc: string) => !settings.off.includes(acc);
const machineOn = (m: TermMachine) => !settings.machinesOff.includes(m.key);

function accountSettings(acc: string): TermSettings {
  return {
    enabled: accountOn(acc),
    machinesOff: D.accountMachines(acc)
      .filter((m) => !machineOn(m))
      .map((m) => m.id),
  };
}

const view = (t: RTerm): TermInfo => ({ ...t.info, watching: t.viewers.size > 0 });

function sessionTerms(acc: string, sessionId: string): TermInfo[] {
  return [...terms.values()].filter((t) => t.acc === acc && t.info.sessionId === sessionId).sort((a, b) => a.info.createdAt - b.info.createdAt).map(view);
}

function announce(acc: string, sessionId: string) {
  D.broadcast(acc, { t: 'terms', sessionId, terms: sessionTerms(acc, sessionId) });
}

/** 这个会话现在不能开终端的原因（能开就是空） */
function blockReason(acc: string, meta: SessionMeta): string {
  if (!accountOn(acc)) return '终端已在设置里关掉';
  if (meta.archivedAt) return '会话已归档';
  const r = D.sessionMachine(meta);
  if (!r) return '项目不存在';
  const m = r.machine;
  if (!machineOn(m)) return `${m.name} 的终端已在设置里关掉`;
  if (!m.ws) return `${m.name} 不在线`;
  if (m.features?.includes('terminal_off')) return `${m.name} 上关掉了终端（或终端组件没装好），看电脑上 Awen 的日志`;
  if (!m.features?.includes('terminal')) return '这台电脑的 Awen 版本太旧，更新后才能用终端';
  if (meta.workspace?.removed) return '这个工人的工作目录已清理（归档时），继续对话会重新建好';
  return '';
}

/** 这个账号的终端（别的账号的当作不存在） */
function own(acc: string, termId: unknown): RTerm | undefined {
  const t = terms.get(String(termId));
  return t && t.acc === acc ? t : undefined;
}

function machineOf(t: RTerm): TermMachine | undefined {
  return D.accountMachines(t.acc).find((m) => m.key === t.machineKey);
}

function toAgent(t: RTerm, msg: RelayToAgent) {
  D.send(machineOf(t)?.ws, msg);
}

function addViewer(t: RTerm, ws: WebSocket, waiting: boolean) {
  const first = t.viewers.size === 0;
  t.viewers.set(ws, { waiting, stale: false });
  if (first) toAgent(t, { t: 'term_watch', termId: t.info.id, watching: true });
  return first;
}

function removeViewer(t: RTerm, ws: WebSocket) {
  if (!t.viewers.delete(ws)) return;
  if (t.viewers.size === 0) {
    toAgent(t, { t: 'term_watch', termId: t.info.id, watching: false });
    announce(t.acc, t.info.sessionId);
  }
}

/** 缓冲整段发给这个网页（接上时 reply，追上时 term_reset） */
async function replayTo(t: RTerm, ws: WebSocket, v: Viewer): Promise<{ data: string; cols: number; rows: number }> {
  v.waiting = true;
  const m = machineOf(t);
  if (!m) throw new Error('电脑不存在');
  try {
    const r = await D.agentCall<{ data: string; cols: number; rows: number }>(m, { t: 'term_replay', reqId: '', termId: t.info.id }, 20_000);
    // 网页还在积压：先等它缓过来再发这一大块
    if (!(await drained(ws))) throw new Error('网页连接太慢');
    return r;
  } finally {
    v.waiting = false;
  }
}

/** 落后的网页缓过来了：用缓冲整段重画 */
function resync(t: RTerm, ws: WebSocket, v: Viewer) {
  if (v.waiting) return;
  replayTo(t, ws, v)
    .then((r) => {
      v.stale = false;
      if (t.viewers.get(ws) === v) D.send(ws, { t: 'term_reset', termId: t.info.id, data: r.data });
    })
    .catch(() => {});
}

function watchStale(t: RTerm, ws: WebSocket, v: Viewer) {
  const check = () => {
    if (t.viewers.get(ws) !== v || terms.get(t.info.id) !== t || !v.stale) return;
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount < CLIENT_RESYNC) resync(t, ws, v);
    else setTimeout(check, 200);
  };
  setTimeout(check, 200);
}

function closeTerm(t: RTerm) {
  toAgent(t, { t: 'term_close', termId: t.info.id });
}

const reply = (ws: WebSocket, reqId: string, r: { ok: true; data?: unknown } | { ok: false; error: string }) => D.send(ws, { t: 'reply', reqId, ...r });

const clamp = (v: unknown, min: number, max: number, def: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
};

type TermClientMsg = Extract<ClientToRelay, { t: `term_${string}` }>;

export function isTermMessage(msg: ClientToRelay): msg is TermClientMsg {
  return typeof msg?.t === 'string' && msg.t.startsWith('term_');
}

/** 网页发来的终端消息。acc 是这个连接登录的账号 */
export function onTermClient(ws: WebSocket, acc: string, msg: TermClientMsg) {
  switch (msg.t) {
    case 'term_list': {
      if (!msg.sessionId) return reply(ws, msg.reqId, { ok: true, data: { terms: [...terms.values()].filter((t) => t.acc === acc).map(view) } });
      const meta = D.getSession(acc, String(msg.sessionId));
      if (!meta) return reply(ws, msg.reqId, { ok: false, error: '会话不存在' });
      const reason = blockReason(acc, meta);
      return reply(ws, msg.reqId, { ok: true, data: { terms: sessionTerms(acc, meta.id), available: !reason, reason: reason || undefined } });
    }
    case 'term_open': {
      if (limited(ws)) return reply(ws, msg.reqId, { ok: false, error: '操作太频繁，稍后再试' });
      const meta = D.getSession(acc, String(msg.sessionId));
      if (!meta) return reply(ws, msg.reqId, { ok: false, error: '会话不存在' });
      const reason = blockReason(acc, meta);
      if (reason) return reply(ws, msg.reqId, { ok: false, error: reason });
      const r = D.sessionMachine(meta)!;
      const mine = [...terms.values()].filter((t) => t.acc === acc);
      const mKey = 'm:' + r.machine.key;
      const aKey = 'a:' + acc;
      if (mine.filter((t) => t.machineKey === r.machine.key).length + (opening.get(mKey) ?? 0) >= TERM_MAX_MACHINE)
        return reply(ws, msg.reqId, { ok: false, error: `${r.machine.name} 最多同时开 ${TERM_MAX_MACHINE} 个终端，先关掉几个` });
      if (mine.length + (opening.get(aKey) ?? 0) >= TERM_MAX_ACCOUNT) return reply(ws, msg.reqId, { ok: false, error: `最多同时开 ${TERM_MAX_ACCOUNT} 个终端，先关掉几个` });
      const termId = crypto.randomUUID();
      bump(mKey, 1);
      bump(aKey, 1);
      D.agentCall<AgentTermInfo>(
        r.machine,
        { t: 'term_open', reqId: '', termId, projectId: r.projectId, sessionId: meta.id, ws: D.wsSpec(meta), cols: clamp(msg.cols, 2, 500, 80), rows: clamp(msg.rows, 1, 200, 24) },
        20_000,
      )
        .then((info) => {
          // 开的这段时间里情况可能变了（设置关掉、会话归档、账号停用、电脑换了）：再查一遍，不行就关掉
          const now = D.getSession(acc, meta.id);
          const again = !now ? '会话不存在' : blockReason(acc, now) || (D.sessionMachine(now)?.machine.key !== r.machine.key ? '电脑变了' : '');
          if (again) {
            D.send(r.machine.ws, { t: 'term_close', termId });
            return reply(ws, msg.reqId, { ok: false, error: again });
          }
          // agent 回的内容只信大小和标题，id 和会话以 relay 的为准
          const t: RTerm = {
            info: {
              id: termId,
              sessionId: meta.id,
              title: String(info?.title ?? 'shell').slice(0, 40),
              createdAt: Date.now(),
              cols: clamp(info?.cols, 2, 500, 80),
              rows: clamp(info?.rows, 1, 200, 24),
            },
            acc,
            machineKey: r.machine.key,
            viewers: new Map(),
          };
          terms.set(termId, t);
          if (ws.readyState === WebSocket.OPEN) addViewer(t, ws, false);
          D.appendEvent(meta.id, { kind: 'terminal', text: `在 ${r.machine.name} 上打开了终端` });
          announce(acc, meta.id);
          reply(ws, msg.reqId, { ok: true, data: { term: view(t) } });
        })
        .catch((err) => reply(ws, msg.reqId, { ok: false, error: (err as Error).message }))
        .finally(() => {
          bump(mKey, -1);
          bump(aKey, -1);
        });
      return;
    }
    case 'term_attach': {
      if (limited(ws)) return reply(ws, msg.reqId, { ok: false, error: '操作太频繁，稍后再试' });
      const t = own(acc, msg.termId);
      if (!t) return reply(ws, msg.reqId, { ok: false, error: '终端已结束' });
      const old = t.viewers.get(ws);
      // 同一个网页对同一个终端同时只重放一次
      if (old?.waiting) return reply(ws, msg.reqId, { ok: false, error: '正在接上' });
      if (old) t.viewers.delete(ws);
      const first = addViewer(t, ws, true);
      const v = t.viewers.get(ws)!;
      replayTo(t, ws, v)
        .then((r) => reply(ws, msg.reqId, { ok: true, data: { data: r.data, cols: r.cols, rows: r.rows, title: t.info.title } }))
        .catch((err) => {
          removeViewer(t, ws);
          reply(ws, msg.reqId, { ok: false, error: (err as Error).message });
        });
      if (first) announce(acc, t.info.sessionId);
      return;
    }
    case 'term_detach': {
      const t = own(acc, msg.termId);
      if (t) removeViewer(t, ws);
      return;
    }
    case 'term_input': {
      const t = own(acc, msg.termId);
      if (!t || typeof msg.data !== 'string' || !msg.data) return;
      return toAgent(t, { t: 'term_input', termId: t.info.id, data: msg.data.slice(0, INPUT_MAX) });
    }
    case 'term_resize': {
      const t = own(acc, msg.termId);
      if (!t) return;
      t.info.cols = clamp(msg.cols, 2, 500, t.info.cols);
      t.info.rows = clamp(msg.rows, 1, 200, t.info.rows);
      return toAgent(t, { t: 'term_resize', termId: t.info.id, cols: t.info.cols, rows: t.info.rows });
    }
    case 'term_close': {
      const t = own(acc, msg.termId);
      if (t) closeTerm(t);
      return;
    }
    case 'term_settings': {
      let changed = false;
      if (typeof msg.enabled === 'boolean') {
        settings.off = settings.off.filter((a) => a !== acc);
        if (!msg.enabled) settings.off.push(acc);
        changed = true;
      }
      if (msg.machineId != null && typeof msg.machineOff === 'boolean') {
        const m = D.accountMachines(acc).find((x) => x.id === String(msg.machineId));
        if (!m) return reply(ws, msg.reqId, { ok: false, error: '电脑不存在' });
        settings.machinesOff = settings.machinesOff.filter((k) => k !== m.key);
        if (msg.machineOff) settings.machinesOff.push(m.key);
        changed = true;
      }
      if (changed) {
        saveSettings();
        // 关掉了：已经开着的终端一并结束
        for (const t of terms.values()) {
          if (t.acc !== acc) continue;
          const m = machineOf(t);
          if (!accountOn(acc) || (m && !machineOn(m))) closeTerm(t);
        }
      }
      return reply(ws, msg.reqId, { ok: true, data: accountSettings(acc) });
    }
  }
}

/** 电脑发来的终端消息 */
export function onTermAgent(machine: TermMachine, msg: Extract<AgentToRelay, { t: 'term_data' | 'term_exit' | 'term_title' }>) {
  const t = terms.get(String(msg.termId));
  if (!t || t.machineKey !== machine.key) return;
  if (msg.t === 'term_data') {
    if (typeof msg.data !== 'string' || !msg.data) return;
    let frame: string | undefined;
    for (const [ws, v] of t.viewers) {
      if (v.waiting || ws.readyState !== WebSocket.OPEN) continue;
      if (v.stale) continue;
      if (ws.bufferedAmount > CLIENT_HIGH) {
        // 这个网页太慢：先不给它发了，缓过来以后整段重画
        v.stale = true;
        watchStale(t, ws, v);
        continue;
      }
      frame ??= JSON.stringify({ t: 'term_data', termId: t.info.id, data: msg.data } satisfies RelayToClient);
      ws.send(frame);
    }
    return;
  }
  if (msg.t === 'term_title') {
    t.info.title = String(msg.title ?? '').slice(0, 40) || t.info.title;
    return announce(t.acc, t.info.sessionId);
  }
  // term_exit
  terms.delete(t.info.id);
  for (const ws of t.viewers.keys()) D.send(ws, { t: 'term_exit', termId: t.info.id, code: typeof msg.code === 'number' ? msg.code : undefined, reason: msg.reason ? String(msg.reason).slice(0, 200) : undefined });
  announce(t.acc, t.info.sessionId);
}

/**
 * 电脑连上了：按它上报的终端恢复登记（relay 重启、断线重连后）。
 * 只认这台电脑自己的、没归档的会话；不认的（会话归档了、终端被关掉了）让电脑结束掉。
 */
export function onTermHello(machine: TermMachine, list: unknown) {
  const touched = new Set<string>();
  for (const [id, t] of terms)
    if (t.machineKey === machine.key) {
      terms.delete(id);
      touched.add(t.info.sessionId);
    }
  const on = machine.features?.includes('terminal');
  for (const raw of Array.isArray(list) ? (list as AgentTermInfo[]) : []) {
    const id = String(raw?.id ?? '');
    if (!/^[\w-]{8,64}$/.test(id)) continue;
    const meta = D.getSession(machine.accountId, String(raw.sessionId ?? ''));
    const okMeta = meta && D.sessionMachine(meta)?.machine.key === machine.key && !meta.archivedAt;
    const other = terms.get(id);
    if (!on || !okMeta || other || !accountOn(machine.accountId) || !machineOn(machine)) {
      if (!other) D.send(machine.ws, { t: 'term_close', termId: id });
      continue;
    }
    terms.set(id, {
      info: {
        id,
        sessionId: meta!.id,
        title: String(raw.title ?? 'shell').slice(0, 40),
        createdAt: Number(raw.createdAt) || Date.now(),
        cols: clamp(raw.cols, 2, 500, 80),
        rows: clamp(raw.rows, 1, 200, 24),
      },
      acc: machine.accountId,
      machineKey: machine.key,
      viewers: new Map(),
    });
    touched.add(meta!.id);
  }
  for (const sid of touched) announce(machine.accountId, sid);
}

/** 电脑断开了：它的终端先从列表里拿掉（电脑上还在跑，连上后按 hello 恢复，网页会自动重新接上） */
export function onTermMachineGone(machine: TermMachine) {
  const touched = new Set<string>();
  for (const [id, t] of terms)
    if (t.machineKey === machine.key) {
      terms.delete(id);
      touched.add(t.info.sessionId);
    }
  for (const sid of touched) announce(machine.accountId, sid);
}

/** 网页断开了 */
export function onTermClientGone(ws: WebSocket) {
  for (const t of terms.values()) removeViewer(t, ws);
}

/** 会话归档了：它的终端都结束 */
/** 项目被移除了：这个项目里的会话的终端都结束 */
export function onTermProjectRemoved(acc: string, projectId: string) {
  for (const t of terms.values()) {
    if (t.acc !== acc) continue;
    if (D.getSession(acc, t.info.sessionId)?.projectId === projectId) closeTerm(t);
  }
}

export function onTermSessionArchived(meta: SessionMeta) {
  if (!meta.archivedAt) return;
  for (const t of terms.values()) if (t.info.sessionId === meta.id && t.acc === meta.accountId) closeTerm(t);
}
