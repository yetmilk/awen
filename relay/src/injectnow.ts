// 用户可直接插话，或选一条排队消息插话。后台转达可以合并，但不带用户保留在队列里的消息。
// 消息等待回执期间锁定，Claude 以回复里的 uuid、Codex 以 turn/steer 返回的 turnId 确认。
// 确认后才移出队列并写进时间线。失败或工人提前结束则保留，供下一轮消费。
// 系统授权指令需要新进程携带授权标记，始终禁止插话。
import type { MessageSource, QueuedMessage, RelayToAgent, SessionEventBody, SessionMeta } from '../../shared/protocol';
import { autoNowDue, deliveryInfo, mergedSource, mergeText, nowBatch, wqLog, type Via } from './workqueue';

/** 电脑端支持插话的功能名（hello.features） */
export const INJECT_FEATURE = 'inject_now';

/** 电脑端旧版本、不支持立即发送 */
export const OLD_AGENT = '电脑端版本旧，不支持插话';

/** 立即发送等结果时，这一轮先结束了（电脑端没回结果，按失败算） */
export const TURN_ENDED = '这一轮刚好结束了，没来得及插话，接着照常发出';

export interface InjectDeps {
  /** 排队消息 */
  find(meta: SessionMeta, id: string): QueuedMessage | undefined;
  patch(meta: SessionMeta, id: string, patch: Partial<Omit<QueuedMessage, 'id' | 'ts'>>): void;
  take(meta: SessionMeta, id: string): QueuedMessage | null;
  /** 会话所在电脑（在线时有 send） */
  machine(meta: SessionMeta): { features?: string[]; send?: (msg: RelayToAgent) => void } | undefined;
  /** 工人在跑（电脑端报了运行中） */
  running(meta: SessionMeta): boolean;
  /** 时间线追加 */
  append(meta: SessionMeta, body: SessionEventBody): void;
  /** 告诉网页会话变了 */
  changed(meta: SessionMeta): void;
  /** 送达：做和真正发出一条消息一样的收尾（算你回复了、清掉 waiting、记进时间线……）；q 是合并后的那一条，info 是送达记录 */
  delivered(meta: SessionMeta, q: QueuedMessage, info: { via: Via; queuedAt?: number; merged?: number }): void;
  /** 合并时消息前面的时间怎么写（按用户时区） */
  fmt(meta: SessionMeta, ts: number): string;
}

export type NowResult = { ok: true } | { ok: false; reason: string };

const short = (id: string) => id.slice(0, 8);

/**
 * 立即发送（插话）：手动指定的单条消息或一批后台转达，发给电脑端插进正在跑的那一轮。
 * id：用户点的 / 刚进排队的那条（系统授权消息点了也插不了，写明原因）；不给 id 是系统自动插话（auto）。
 * 工人不在跑时返回失败（调用方照常立即执行）。
 */
export function injectNow(d: InjectDeps, meta: SessionMeta, id?: string, opts?: { auto?: boolean; single?: boolean; cut?: boolean }): NowResult {
  const q = id ? d.find(meta, id) : undefined;
  if (id && !q) return { ok: false, reason: '这条消息已经不在排队里了' };
  if (q?.now) return { ok: true }; // 已经在送了
  if (!d.running(meta)) return { ok: false, reason: '这个事项没在运行' };
  const queue = meta.queued ?? [];
  const fail = (items: readonly QueuedMessage[], reason: string): NowResult => {
    for (const x of items) d.patch(meta, x.id, { nowFail: reason, ...(opts?.auto ? { autoNow: true as const } : {}) });
    wqLog('now-fail', { sid: short(meta.id), stage: 'relay', n: items.length, auto: opts?.auto ? 1 : undefined, reason });
    d.changed(meta);
    return { ok: false, reason };
  };
  if (q?.source === 'user-confirmed') return fail([q], '系统授权的消息要等这一轮做完再发');
  // 用户指定的插话只发这一条。后台转达也不能把用户留给下一轮的消息一起带走。
  const batch = opts?.single && q ? nowBatch([q]) : nowBatch(queue).filter(x => (x.source ?? 'user') !== 'user' || x.id === id);
  if (!batch.length) return { ok: false, reason: '没有能插话的消息' };
  if (meta.injectBlocked) return fail(batch, meta.injectBlocked);
  const m = d.machine(meta);
  if (!m?.send) return fail(batch, '电脑不在线，这一轮做完后照常发出');
  if (!m.features?.includes(INJECT_FEATURE)) return fail(batch, OLD_AGENT);
  const cut = opts?.cut ? { cut: true as const } : {};
  // 同一轮按用户发送顺序等待回执，不能让后面的纯文本越过还在传附件的消息。前面那条不打断命令、这条要打断时不等（不然要等命令跑完）。
  if (q && opts?.single && (q.source ?? 'user') === 'user' &&
      queue.some(x => x.now && (x.source ?? 'user') === 'user' && (!opts.cut || x.now.cut))) {
    d.patch(meta, q.id, { afterReceipt: true, ...(opts.cut ? { afterCut: true as const } : {}), nowFail: undefined });
    d.changed(meta);
    return { ok: true };
  }
  const group = batch[0].id;
  const since = Date.now();
  for (const x of batch) d.patch(meta, x.id, { now: { since, group, ...cut }, afterReceipt: undefined, afterCut: undefined, nowFail: undefined, ...(opts?.auto ? { autoNow: true as const } : {}) });
  const source = mergedSource(batch);
  m.send({
    t: 'inject',
    ...(meta.steerTurnId ? { steerTurnId: meta.steerTurnId } : {}),
    sessionId: meta.id,
    id: group,
    text: mergeText(batch, (ts) => d.fmt(meta, ts)),
    ...(source ? { source: source as MessageSource } : {}),
    model: meta.model,
    ...(meta.effort ? { effort: meta.effort } : {}),
    ...cut,
  });
  wqLog('now-try', { sid: short(meta.id), n: batch.length, auto: opts?.auto ? 1 : undefined, src: source ?? 'user', oldest: Math.round((since - Math.min(...batch.map((x) => x.ts))) / 1000) + 's' });
  d.changed(meta);
  return { ok: true };
}

/** 正在送的那一批（插话 id 是 group） */
function inFlight(meta: SessionMeta, group: string): QueuedMessage[] {
  return (meta.queued ?? []).filter((q) => q.now && (q.now.group ?? q.id) === group);
}

/** 电脑端回报的插话结果 */
export function onInjectResult(d: InjectDeps, meta: SessionMeta, ev: Extract<SessionEventBody, { kind: 'inject' }>) {
  const items = inFlight(meta, ev.id);
  if (!items.length) return;
  if (ev.ok) {
    const taken = items.map((x) => d.take(meta, x.id)).filter((x): x is QueuedMessage => !!x);
    if (taken.length) {
      const merged: QueuedMessage = { id: ev.id, ts: Math.min(...taken.map((x) => x.ts)), text: mergeText(taken, (ts) => d.fmt(meta, ts)), ...(mergedSource(taken) ? { source: mergedSource(taken) } : {}) };
      const info = deliveryInfo('now', taken);
      d.delivered(meta, merged, info);
      wqLog('deliver', { sid: short(meta.id), via: 'now', n: taken.length, src: merged.source ?? 'user', wait: Math.round((Date.now() - info.queuedAt!) / 1000) + 's', inject: Math.round((Date.now() - (items[0].now?.since ?? Date.now())) / 1000) + 's' });
    }
    const next = meta.queued?.find(q => q.afterReceipt);
    if (next && !meta.queuePaused && d.running(meta) && !meta.queued?.some(q => q.now && (q.source ?? 'user') === 'user')) {
      const cut = next.afterCut;
      d.patch(meta, next.id, { afterReceipt: undefined, afterCut: undefined });
      if (injectNow(d, meta, next.id, { single: true, cut }).ok) return;
      clearFollowers(d, meta);
    }
    d.changed(meta);
    return;
  }
  const reason = String(ev.reason ?? '').slice(0, 200) || '没送进去';
  if (ev.unsupported && meta.steerTurnId) {
    meta.steerTurnId = undefined;
    meta.injectBlocked = reason;
  }
  for (const x of items) d.patch(meta, x.id, { now: undefined, nowFail: reason });
  if (items.some(x => (x.source ?? 'user') === 'user')) clearFollowers(d, meta);
  wqLog('now-fail', { sid: short(meta.id), stage: 'agent', n: items.length, reason });
  d.append(meta, { kind: 'notice', text: `本轮未送达（${reason}），消息已保留` });
  d.changed(meta);
}

/** 电脑端正在打断手上的命令：排队条上如实显示 */
export function onInjectCutting(d: InjectDeps, meta: SessionMeta, ev: Extract<SessionEventBody, { kind: 'inject_cutting' }>) {
  const items = inFlight(meta, ev.id);
  for (const x of items) d.patch(meta, x.id, { now: { ...x.now!, cutting: ev.what === 'command' ? 'command' : 'step' } });
  if (items.length) d.changed(meta);
}

function clearFollowers(d: InjectDeps, meta: SessionMeta) {
  for (const q of meta.queued ?? []) if (q.afterReceipt) d.patch(meta, q.id, { afterReceipt: undefined, afterCut: undefined });
}

/** 这一轮结束了还标着“正在立即发送”的（电脑端没回结果，例如重启了）：按失败算，留在排队里照常发 */
export function clearStaleNow(d: InjectDeps, meta: SessionMeta) {
  clearFollowers(d, meta);
  const stale = (meta.queued ?? []).filter((q) => q.now);
  if (!stale.length) return;
  for (const q of stale) d.patch(meta, q.id, { now: undefined, nowFail: TURN_ENDED });
  wqLog('now-fail', { sid: short(meta.id), stage: 'turn-end', n: stale.length, reason: TURN_ENDED });
}

/** 自动插话：工人在跑、排队里有普通消息排了超过 ms 还没自动试过的，插话一次（失败就留在排队，不再自动试） */
export function autoInject(d: InjectDeps, metas: Iterable<SessionMeta>, now: number, ms: number): number {
  let n = 0;
  for (const meta of metas) {
    const queue = meta.queued;
    if (!queue?.length || meta.queuePaused || meta.injectBlocked || !d.running(meta)) continue;
    if (!autoNowDue(queue, now, ms)) continue;
    if (queue.some((q) => q.now)) continue; // 已经有一批在送：等它的结果
    injectNow(d, meta, undefined, { auto: true });
    n++;
  }
  return n;
}

/** 正在立即发送的消息不能撤回 / 编辑（已经送进 Claude Code 了） */
export function lockedForEdit(q: QueuedMessage | undefined): boolean {
  return !!q?.now;
}
