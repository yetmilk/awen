// 排队的消息“立即发送”（插话）：工人在跑时，不等这一轮做完，马上送进正在跑的 Claude Code 进程，工人做完当前这一步就处理。
//
// 流程：消息先照常进排队（meta.queued），点“立即发送”（或负责 AI / 秘书带 now 转达）后标上 now，发 inject 给电脑端；
//   - 电脑端看到工人开始处理这条（新一轮第一条回复带这条的 uuid）回 inject ok：从排队里拿掉，记进时间线（user 事件带 now）；
//   - 推不进去 / 进程没等到就结束：回 inject 失败：去掉 now、写上 nowFail，留在排队里（这一轮做完照常发出），时间线记一条提示。
// 消息在送达前一直在排队里，所以断线、电脑端重启都不会丢；送出去等结果期间不能撤回 / 编辑（已经在 Claude Code 里了）。
// 系统授权的执行消息（合并 / 部署）不走这里：要新进程带上本轮的授权标记，电脑端会拒绝。
import type { MessageSource, QueuedMessage, RelayToAgent, SessionEventBody, SessionMeta } from '../../shared/protocol';

/** 电脑端支持插话的功能名（hello.features） */
export const INJECT_FEATURE = 'inject_now';

/** 电脑端旧版本、不支持立即发送 */
export const OLD_AGENT = '电脑端版本旧，不支持立即发送，这一轮做完后照常发出';

/** 立即发送等结果时，这一轮先结束了（电脑端没回结果，按失败算） */
export const TURN_ENDED = '工人这一轮结束了，没来得及插话，接着照常发出';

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
  /** 送达：做和真正发出一条消息一样的收尾（算你回复了、清掉 waiting……） */
  delivered(meta: SessionMeta, q: QueuedMessage): void;
}

export type NowResult = { ok: true } | { ok: false; reason: string };

/** 把排队里的一条标成立即发送、发给电脑端。工人不在跑时返回失败（调用方照常立即执行） */
export function injectNow(d: InjectDeps, meta: SessionMeta, id: string): NowResult {
  const q = d.find(meta, id);
  if (!q) return { ok: false, reason: '这条消息已经不在排队里了' };
  if (q.now) return { ok: true }; // 已经在送了
  if (!d.running(meta)) return { ok: false, reason: '工人没在跑' };
  const m = d.machine(meta);
  const fail = (reason: string): NowResult => {
    d.patch(meta, id, { nowFail: reason });
    d.changed(meta);
    return { ok: false, reason };
  };
  if (!m?.send) return fail('电脑不在线，这一轮做完后照常发出');
  if (!m.features?.includes(INJECT_FEATURE)) return fail(OLD_AGENT);
  if (q.source === 'user-confirmed') return fail('系统授权的消息要等这一轮做完再发');
  d.patch(meta, id, { now: { since: Date.now() }, nowFail: undefined });
  m.send({ t: 'inject', sessionId: meta.id, id: q.id, text: q.text, ...(q.source ? { source: q.source as MessageSource } : {}), model: meta.model, ...(meta.effort ? { effort: meta.effort } : {}) });
  d.changed(meta);
  return { ok: true };
}

/** 电脑端回报的插话结果 */
export function onInjectResult(d: InjectDeps, meta: SessionMeta, ev: Extract<SessionEventBody, { kind: 'inject' }>) {
  const q = d.find(meta, ev.id);
  if (!q) return;
  if (ev.ok) {
    const taken = d.take(meta, ev.id);
    if (taken) d.delivered(meta, taken);
    d.changed(meta);
    return;
  }
  const reason = String(ev.reason ?? '').slice(0, 200) || '没送进去';
  d.patch(meta, ev.id, { now: undefined, nowFail: reason });
  d.append(meta, { kind: 'notice', text: `立即发送没送进去（${reason}），消息放回了排队，这一轮做完后照常发出` });
  d.changed(meta);
}

/** 这一轮结束了还标着“正在立即发送”的（电脑端没回结果，例如重启了）：按失败算，留在排队里照常发 */
export function clearStaleNow(d: InjectDeps, meta: SessionMeta) {
  for (const q of meta.queued ?? []) if (q.now) d.patch(meta, q.id, { now: undefined, nowFail: TURN_ENDED });
}

/** 正在立即发送的消息不能撤回 / 编辑（已经送进 Claude Code 了） */
export function lockedForEdit(q: QueuedMessage | undefined): boolean {
  return !!q?.now;
}
