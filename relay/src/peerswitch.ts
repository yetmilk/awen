// 借用方换型号：用别人共享的型号跑的事项，可以换成对方的其他型号、别人授权的型号，或自己电脑上的型号。
// - 只能用户本人换（网页发 peer_switch），服务器按授权和电脑上报的型号核对，不合规就报原因、什么都不改；不会自动换。
// - 正在跑的这一轮不受影响：先记在 peerNext，这一轮结束后再换（meta.peer 始终是这一轮真正在用的）。
// - 同一个会话、同一个工作目录；从共享型号换回自己的型号，头一轮用新线程，带上近期记录（原来的线程里没有共享型号做过的事）。
import type { PeerChoice } from '../../shared/collaboration';
import type { EffortLevel } from '../../shared/effort';
import type { SessionMeta } from '../../shared/protocol';

export interface PeerNext { peer?: PeerChoice; model?: string; effort?: EffortLevel }

export interface PeerSwitchInput { peerId?: unknown; model?: unknown; effort?: unknown; agree?: unknown }

export interface PeerSwitchDeps {
  /** 核对授权（归属、期限、在线、名额），用不了就抛原因 */
  pick(id: string): PeerChoice;
  /** 自己这台电脑上报的文字型号；undefined = 老电脑端不上报 */
  own(): string[] | undefined;
  cleanModel(v: unknown): string | undefined;
  cleanEffort(v: unknown): EffortLevel | undefined;
}

export const DISCLOSE = '要先同意把项目名、事项记录、所读文件和工具输出交给对方的电脑和模型';

/** 核对这次要换成什么；不合规抛错 */
export function planPeerSwitch(m: PeerSwitchInput, d: PeerSwitchDeps): PeerNext {
  if (m.peerId !== undefined) {
    if (typeof m.peerId !== 'string' || !m.peerId) throw new Error('授权无效，请重新选');
    const peer = d.pick(m.peerId);
    if (!peer.agreed && !peer.trusted && m.agree !== true) throw new Error(DISCLOSE);
    return { peer };
  }
  const own = d.own();
  if (own && !own.length) throw new Error('你这台电脑上还没有能用的型号，先在设置里接入一家');
  if (m.model === undefined || m.model === null || m.model === '') return {}; // 跟随自己的默认型号
  const model = d.cleanModel(m.model);
  if (!model) throw new Error('型号编号无效');
  if (own && !own.includes(model)) throw new Error(`你这台电脑上没有 ${model}`);
  return { model, effort: d.cleanEffort(m.effort) };
}

/** 换上去（这时没有在跑的一轮）。返回 true：授权人变了，“这个事项里都允许”要重新问 */
export function applyPeerSwitch(meta: SessionMeta, next: PeerNext): boolean {
  const from = meta.peer;
  meta.peerNext = undefined;
  meta.peer = next.peer;
  meta.model = next.peer?.model ?? next.model;
  meta.effort = next.peer ? undefined : next.effort;
  Object.assign(meta, { takeoverModel: undefined, switchWait: undefined, switchOnce: undefined, fixedAccount: undefined, quotaFrom: undefined, fixedModel: !!meta.model });
  if (from && !next.peer) {
    meta.peerLeft = true;
    meta.claudeSessionId = meta.claudeAccountId = meta.actualModel = meta.ruleDocKey = meta.context = undefined;
  }
  return from?.owner !== next.peer?.owner;
}

export const peerSwitchNote = (next: PeerNext, later: boolean) =>
  `${later ? '这一轮做完后' : '下一条消息起'}改用${next.peer ? ` ${next.peer.owner} 共享的 ${next.peer.model}` : next.model ? `你自己的 ${next.model}` : '你自己的默认型号'}。近期记录和工作目录都接着用。`;
