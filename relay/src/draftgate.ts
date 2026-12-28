// 交互稿 / 方案出好了，等你定稿（2026-12-20，#311 之后）：
// 以前出稿那一轮也挂成收尾用的“验收通过”，点完直接进“做完待关闭”，执行 AI 和 Awen 都收不到信号，事情停在半路。
// 现在：要停下等你看、而这一轮交的是交互稿时，挂的是定稿（拍板）——【按这版实现】【要改，我来说】；
// 点了按这版实现 = 你的消息“请按交互稿 X vN 实现”（和预览器里的“按这版实现”是同一段话），交给执行 AI 接着做正式版，
// Awen 照常在这一轮结束时接着看。只是机制：出稿算不算终点、怎么推进，写在你的规矩里（awendefaults.ts）。
// 这里是纯函数（方便测）；接线在 server.ts（acceptGateTake / directMessage）。

import type { DeliverItem, SessionEvent } from '../../shared/protocol';
import { ACCEPT_REDO } from './acceptgate';
import { isNonDraftHtmlMeta } from './artifacts';

export const DRAFT_GO = '按这版实现';

export interface Draft { id: string; v: number; title: string }

/** 这一轮（最后一条你 / Awen 发的消息之后）交的交互稿：每份稿只取最新一版，最多 3 份 */
/** 这一轮（你最后一次开口以后）有没有提交：报了 commit 或者有版本记录。12-21 起事项一开就按项目默认终点（多半是上线），
 *  只出稿的轮次也带着上线的终点，不能光看终点就当成“正式版做完了顺手交稿” */
export function roundCommitted(events: SessionEvent[]): boolean {
  let from = 0;
  for (let i = events.length - 1; i >= 0; i--) if (events[i].kind === 'user') { from = i + 1; break; }
  return events.slice(from).some(e => e.kind === 'git' || (e.kind === 'report' && !!e.commit));
}

export function draftsOfRound(events: SessionEvent[], isDraft?: (item: DeliverItem, ctx: { roundHasVideo: boolean }) => boolean): Draft[] {
  let from = 0;
  for (let i = events.length - 1; i >= 0; i--) if (events[i].kind === 'user') { from = i + 1; break; }
  const round = events.slice(from);
  const roundHasVideo = round.some((e) => e.kind === 'deliver' && (e.items as DeliverItem[]).some((x) => x.kind === 'video'));
  const out = new Map<string, Draft>();
  for (const e of round) {
    if (e.kind !== 'deliver') continue;
    for (const x of e.items as DeliverItem[]) {
      if (x.kind !== 'html' || !x.id || !x.version) continue;
      if (isDraft ? !isDraft(x, { roundHasVideo }) : isNonDraftHtmlMeta({ title: x.title, name: x.name, caption: x.caption, companionVideo: roundHasVideo })) continue;
      const prev = out.get(x.id);
      if (!prev || prev.v < x.version) out.set(x.id, { id: x.id, v: x.version, title: x.title || x.name || '交互稿' });
    }
  }
  return [...out.values()].slice(-3);
}

/** 这个事项里定过稿了（点过 / 说过“按这版实现”）。没定过的，稿子跟着提交上线了也还是要等你挑（#318；改了几版再交的也一样） */
export const draftSettled = (events: SessionEvent[]): boolean => events.some(e => e.kind === 'user' && isImplement(e.text));

/** 依据说的是挑稿 / 定方案（不是要验收做出来的结果） */
export const pickBasis = (basis: string): boolean => /挑|选|定稿|定版|稿|方案/.test(basis);

const short = (t: string) => (t.length > 10 ? t.slice(0, 10) + '…' : t);

/** 定稿的按钮：一份稿是【按这版实现】；几份稿并排的，每份一个【按「标题」实现】；最后是【要改，我来说】 */
export function draftOptions(drafts: Draft[]): string[] {
  if (drafts.length <= 1) return [DRAFT_GO, ACCEPT_REDO];
  return [...drafts.map((d) => `按「${short(d.title)}」实现`), ACCEPT_REDO];
}

/** 你这句话选的是哪份稿（下标），不是选稿返回 -1。一份稿时说“可以 / 就这版”这类也算 */
export function draftPick(text: string, drafts: Draft[], plainYes = false): number {
  const t = String(text ?? '').trim();
  if (!drafts.length || !t) return -1;
  const opts = draftOptions(drafts);
  const i = opts.indexOf(t);
  if (i >= 0 && i < drafts.length) return i;
  if (drafts.length === 1 && (t === DRAFT_GO || plainYes || /^(?:就)?(?:按|用)?(?:这|这一)版(?:吧|做|实现)?[。.!！]*$/.test(t))) return 0;
  return -1;
}

/** 事项里的问题（会话待处理）的正文 */
export function draftText(drafts: Draft[], summary: string, basis: string) {
  const which = drafts.length > 1 ? `出了 ${drafts.length} 份稿（${drafts.map((d) => `「${d.title}」v${d.v}`).join('、')}），挑一份` : `「${drafts[0].title}」v${drafts[0].v} 出好了`;
  return `交互稿${which}，等你定稿：定了点“${drafts.length > 1 ? '按「…」实现' : DRAFT_GO}”，接着做正式版；要改直接说，或在预览里标注\n\n做了什么：${summary}\n依据：${basis}`;
}

/** 消息是不是“按这版实现”（预览器发的、定稿按钮发的都带 artifacts.ts 的 implMarker） */
export const isImplement = (text: string) => /\[\[交互稿实现 [\w-]{8,40}\/\d{1,4}\/\d{1,4}\]\]\s*$/.test(String(text ?? ''));
