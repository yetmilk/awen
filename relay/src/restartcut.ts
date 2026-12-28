// 分清“电脑重启 / 断线打断的”和“你亲手停的”（2026-12-24，#640 / #495 / #356 / #600）。
// 起因：断线时把在跑的会话记成“……任务已中断” + stopped，和你点停止是同一个状态；12-22 起自动继续跳过所有 stopped，
// 被打断的就一直停着，Awen 也不能替你启动。现在：
// - 被打断的一轮按出错（error）结束，照常排自动继续；stopped 只留给你亲手停的；
// - 你点停止 / 暂停 / 关闭时先记下来（stopAsked）：电脑没连上、停止还没生效就断线重启的，也算你停的；
// - 断线期间其实做完了、连上后才补发结果的，按做完算，不再接着跑一遍；
// - 没自动接上的，卡片上点一次“都接着做”，由系统逐件启动，逐件说清结果。
// 纯逻辑（不碰存储和网络），server.ts 只做接线。
import type { SessionEvent, SessionMeta, SessionState } from '../../shared/protocol';
import { sysKind } from './supervisor';

const isCutError = (e: SessionEvent) => e.kind === 'error' && sysKind(e.message) === 'restart';

/** 断线时标了被打断，之后又补发来了这一轮的结果：其实做完了 */
export function finishedAfterCut(turn: SessionEvent[]): boolean {
  const cut = turn.map(isCutError).lastIndexOf(true);
  return cut >= 0 && turn.slice(cut + 1).some((e) => e.kind === 'result');
}

/** 这一轮最后是被重启 / 断线打断的（之后没有补来结果） */
export const wasCut = (turn: SessionEvent[]): boolean => turn.some(isCutError) && !finishedAfterCut(turn);

/** 判断这一轮结果时看的事件：其实做完了的、你亲手停的，不算“任务已中断”那条报错 */
export const turnWithoutCut = (turn: SessionEvent[], stopAsked?: boolean): SessionEvent[] =>
  stopAsked || finishedAfterCut(turn) ? turn.filter((e) => !isCutError(e)) : turn;

/** 一轮被打断时该记成什么状态：你停的是 stopped，其他的是 error（会自动继续） */
export function cutState(state: SessionState, turn: SessionEvent[], stopAsked?: boolean): SessionState {
  if ((state !== 'stopped' && state !== 'error') || !wasCut(turn)) return state;
  return stopAsked ? 'stopped' : 'error';
}

type CutMeta = Pick<SessionMeta, 'state' | 'pending' | 'stopAsked' | 'autoResume' | 'archivedAt' | 'quick'>;
/** 会话正停在“被重启 / 断线打断”上，不是你停的、你也没取消过自动继续 */
export const isCut = (s: CutMeta): boolean =>
  s.state !== 'running' && s.pending?.kind === 'failed' && s.pending.sys === 'restart' && !s.stopAsked && s.autoResume?.off !== 'cancelled' && !s.archivedAt && !s.quick;

/** 升级前被记成 stopped 的：多久以内的照原来答应的自动接着做；更早的等你点 */
export const LEGACY_RESUME_MS = 24 * 3600_000;
/** 升级前留下的那些：返回要改的字段（不是这种的返回 undefined） */
export function legacyCut(s: CutMeta, now: number): Pick<SessionMeta, 'state' | 'autoResume'> | undefined {
  if (s.state !== 'stopped' || !isCut(s)) return undefined;
  return { state: 'error', autoResume: now - s.pending!.since < LEGACY_RESUME_MS ? s.autoResume : undefined };
}

export interface CutResult { id: string; name: string; ok: boolean; text: string }
/** 点了“都接着做”以后的结果：跟你点的那句一起交给 Awen */
export function cutReport(rs: CutResult[]): string {
  const ok = rs.filter((r) => r.ok), bad = rs.filter((r) => !r.ok);
  const list = (xs: CutResult[]) => xs.map((r) => `${r.name}：${r.text}`).join('；');
  return [
    ok.length ? `系统已处理 ${ok.length} 件：${list(ok)}。` : '',
    bad.length ? `没启动的 ${bad.length} 件：${list(bad)}。` : '',
  ].filter(Boolean).join('\n');
}
