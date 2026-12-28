// 借来的型号跑到一半断线后自动接着跑（2026-12-24）。
// 部署重启服务器、出借方电脑重启、任一边断网都会打断这一轮。以前只有自己的型号会自动继续，借用的要手动发“继续”。
// 现在断线算“电脑端重启”那一类（次数上限、取消、界面都沿用 AutoResume），两边电脑都连回来再接着跑。
// 只接着做用户本人的那条要求：你停的、额度用完、授权没了、对方要逐轮确认的都不续。
import { isPeerCut } from '../../shared/collaboration';
import type { MessageSource, SessionEvent } from '../../shared/protocol';
import { sysKind } from './supervisor';

/** 这句报错是不是断线 */
export const cutText = (text = '') => isPeerCut(text) || sysKind(text) === 'restart';
/** 连着断几次还续：部署一次会先后重启服务器、出借方和发起方的电脑，比自己的型号多留两次 */
export const PEER_EXTRA_RESUMES = 2;

/** 这一轮是断线打断的（不是停止、额度、报错） */
export function peerCut(turn: SessionEvent[]): boolean {
  const e = [...turn].reverse().find(x => x.kind === 'error');
  return e?.kind === 'error' && cutText(e.message);
}

/** 能交给借来的型号的话：用户自己发的，或经 Awen 转的用户原话 */
export const peerSaid = (source?: MessageSource) => !source || source === 'user' || source === 'secretary' || source === 'ask-answer';

/** 断线后电脑上还在收尾的旧一轮（server.ts hello 时记）：等它的结束状态到了再发新的，最多等 waitMs */
export class PeerTail {
  private timers = new Map<string, NodeJS.Timeout>();
  constructor(private ready: (sessionId: string) => void, private waitMs = 20_000) {}
  has(sessionId: string) { return this.timers.has(sessionId); }
  add(sessionId: string) {
    clearTimeout(this.timers.get(sessionId));
    this.timers.set(sessionId, setTimeout(() => this.done(sessionId), this.waitMs).unref());
  }
  done(sessionId: string) {
    const t = this.timers.get(sessionId);
    if (!t) return;
    clearTimeout(t);
    this.timers.delete(sessionId);
    setImmediate(() => this.ready(sessionId)); // 等这条状态处理完
  }
}
