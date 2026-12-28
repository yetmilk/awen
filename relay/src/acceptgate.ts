// 等你验收（用户 2026-12-17 定的，#247 修剑技那次之后）：
// 你的规矩（通用 / 项目那一节）、事项目标或你在事项里说过“验收要我看 / 确认”（看视频、看截图、试玩……），
// 事项到终点时 Awen 不能自己收尾关掉：先在她的聊天里提醒你，附上视频 / 截图卡片，事项显示“等你验收”，
// 你回“验收通过”才关闭；你说要改，就接着改。“不需要我拍板的停顿一律接着做”盖不过你亲自验收这一步。
// 这里是纯函数（方便测）；接线在 server.ts（directResult / directMessage / supOption）。
import type { DeliverItem } from '../../shared/protocol';

export type AcceptKind = 'video' | 'image' | 'play' | 'check';

/** 验收卡片单次最多携带多少件成品（防止超长任务撑爆卡片；核心视频优先保留） */
export const ACCEPT_MEDIA_MAX = 20;

/** 你要亲自验收：看什么、依据哪句话 */
export interface AcceptNeed {
  kind: AcceptKind;
  basis: string;
}

/** 按钮上的字（事项里、Awen 聊天里都一样） */
export const ACCEPT_PASS = '验收通过';
export const ACCEPT_REDO = '要改，我来说';

const NEG = /不(?:用|需要|必)(?:给我|再)?(?:看|确认|验收|录)|无需(?:我|用户)?(?:看|确认|验收)|不用等我|别等我/;
// 一句话里同时说了“验收”和要你亲自看 / 确认的东西
const WITH_ACCEPT = /验收/;
const ACCEPT_WHAT = /视频|录屏|录像|截图|截屏|试玩|实机|给(?:我|用户)看|(?:我|用户)(?:来|亲自|自己)?(?:看|确认|过目|试)|我要看|让我看/;
// 没说“验收”两个字，但说了做完要先给你看 / 等你确认再结束
const SHOW_ME = /(?:视频|录屏|录像|截图|截屏).{0,12}给(?:我|用户)看|(?:给我看|让我看|我要看|等我(?:看|确认|验|试)).{0,16}(?:再|才)(?:结束|关|收尾|算|上线|合)/;

function kindOf(s: string): AcceptKind {
  if (/视频|录屏|录像/.test(s)) return 'video';
  if (/截图|截屏/.test(s)) return 'image';
  if (/试玩|实机试|试一下|试试/.test(s)) return 'play';
  return 'check';
}

/** 这几段文字（规矩、事项目标、你说过的话）里有没有“验收要你亲自看 / 确认”；有就返回看什么和依据 */
export function acceptNeed(texts: (string | undefined)[]): AcceptNeed | undefined {
  for (const text of texts) {
    if (!text) continue;
    for (const raw of String(text).split(/[\n。；;！!？?]+/)) {
      const s = raw.replace(/^\s*[-*•]\s*/, '').trim();
      if (!s || s.length > 300 || NEG.test(s)) continue;
      if ((WITH_ACCEPT.test(s) && ACCEPT_WHAT.test(s)) || SHOW_ME.test(s)) return { kind: kindOf(s), basis: s.slice(0, 120) };
    }
  }
  return undefined;
}

/**
 * 你在事项里说的话：只认明确说这一次的（“这次 / 这个事项 / 这件事验收要给我看视频”）。
 * 讨论别的事、说以后 / 所有的都不算（2026-12-17：你说 MyGame 的验收要看视频，Awen 自己这个事项的标题和讨论里提到“看视频验收”，被当成了这个事项的验收方式）。
 * 长期的验收方式写在规矩里（通用 / 项目那一节），只在那一节的项目里生效。
 */
export function acceptNeedThisTask(texts: (string | undefined)[]): AcceptNeed | undefined {
  const own = texts.flatMap((t) => String(t ?? '').split(/[\n。；;！!？?]+/))
    .filter((x) => /这次|本次|这个事项|这件事|这回/.test(x) && !/以后|所有|每次|一般|都要/.test(x));
  return acceptNeed(own);
}

/**
 * Awen 的判断（trigger accept，见 agent/src/supervisor.ts 的 ACCEPT_PROMPT）：要你验收 → AcceptNeed；不要 → null；
 * 答不上来 / 格式不对 → undefined（调用方退回关键词判断）
 */
export function parseAcceptJudge(raw: string): AcceptNeed | null | undefined {
  let a: Record<string, unknown>;
  try {
    const s = String(raw ?? '').trim();
    a = JSON.parse(s.startsWith('{') ? s : s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
  } catch { return undefined; }
  if (!a || typeof a !== 'object' || typeof a.need !== 'boolean') return undefined;
  if (!a.need) return null;
  const kind = (['video', 'image', 'play', 'check'] as const).find((k) => k === a.kind) ?? 'check';
  const basis = String(a.basis ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || '你定的验收方式';
  return { kind, basis };
}

/** 判断前先粗筛：规矩和你的话里连“看 / 确认 / 验收 / 视频……”都没有，就不用问 Awen（省额度） */
export const mayNeedAccept = (text: string) => /验收|看|确认|视频|录屏|录像|截图|截屏|试|过目|审/.test(text);

const PASS = new Set(['验收通过', '通过', '验收过了', '过了', '可以', '可以了', '没问题', '没问题了', 'ok', '好', '好的', '行', '看过了', '看了', '满意',
  '收尾吧', '关了吧', '关闭吧', '就这样', '挺好', '很好', '效果可以', '效果没问题', '视频看了', '视频看过了', '看过视频了', '谢谢', '辛苦了', '👍']);
const REDO = new Set([ACCEPT_REDO, '要改', '有问题', '不行', '不对', '返工', '要返工', '还要改']);

/** 等你验收时，你这句话算什么：通过 / 要改（去说具体改什么）/ 别的（当作返工的要求交给执行 AI） */
export function acceptReply(text: string): 'pass' | 'redo' | 'other' {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t || /[?？]/.test(t)) return 'other';
  if (REDO.has(t.replace(/[。.!！~～\s]+$/g, ''))) return 'redo';
  const segs = t.split(/[\s，,。.!！~～、;；:：…]+/).filter(Boolean);
  if (!segs.length || segs.join('').length > 16) return 'other';
  return segs.every((x) => PASS.has(x)) && segs.some((x) => x !== '谢谢' && x !== '辛苦了') ? 'pass' : 'other';
}

const KIND_TEXT: Record<AcceptKind, string> = { video: '验收视频', image: '验收截图', play: '实机效果', check: '结果' };
export const acceptWhat = (k: AcceptKind) => KIND_TEXT[k];

/** 视频 / 截图的文件路径（执行 AI 在汇报里写的，没走 deliverables 时用；反引号里的整段、正文里的路径） */
export function mediaPaths(text: string, kind?: 'video' | 'image'): string[] {
  const ext = kind === 'video' ? 'mp4|mov|webm|m4v' : kind === 'image' ? 'png|jpe?g|gif|webp' : 'mp4|mov|webm|m4v|png|jpe?g|gif|webp';
  const out: string[] = [];
  const add = (p: string) => {
    p = p.trim().replace(/^["'(]|["')]$/g, '');
    if (p && !/^(?:https?:)?\/\//i.test(p) && !out.includes(p)) out.push(p);
  };
  const re1 = new RegExp('`([^`\\n]+\\.(?:' + ext + '))`', 'gi');
  for (const m of String(text ?? '').matchAll(re1)) add(m[1]);
  const re2 = new RegExp('(?:^|[\\s(（：:])((?:[~.]?/)?[\\w.\\-\\u4e00-\\u9fa5/]+\\.(?:' + ext + '))(?=$|[\\s)）。，,;；])', 'gim');
  for (const m of String(text ?? '').replace(/https?:\/\/\S+/gi, ' ').matchAll(re2)) add(m[1]);
  return out.slice(0, 12);
}

/**
 * 从这次任务（开事项 / 重开以来）交上来的成品里挑出放进验收卡的媒体：
 * - 按 id 去重（同文件重复交的不占名额，保留最新那次的说明）；
 * - 视频排在截图 / 文档前面，避免中途补交截图把核心验收视频顶掉，也避免视频与两列图片交错出空洞；
 * - 总数超过上限时，优先保住核心视频，再用最新的截图 / 文档补齐余下名额。
 */
export function selectAcceptMedia(delivered: DeliverItem[], kind: AcceptKind, max = ACCEPT_MEDIA_MAX): DeliverItem[] {
  const want = (k: string) => (kind === 'video' ? k === 'video' : kind === 'image' ? k === 'image' : k !== 'html');
  const byId = new Map<string, DeliverItem>();
  for (const x of delivered) {
    if (!x?.id || !want(x.kind)) continue;
    byId.set(x.id, x);
  }
  const unique = [...byId.values()];
  if (!unique.length || max <= 0) return [];
  const videos = unique.filter((x) => x.kind === 'video');
  const others = unique.filter((x) => x.kind !== 'video');
  if (unique.length <= max) return [...videos, ...others];
  const keptVideos = videos.slice(-max);
  const rem = Math.max(0, max - keptVideos.length);
  const keptOthers = rem > 0 ? others.slice(-rem) : [];
  return [...keptVideos, ...keptOthers];
}

/** 事项里的问题（会话的待处理）和 Awen 聊天里那条提醒的正文 */
export function gateText(o: { kind: AcceptKind; title: string; summary: string; hasMedia: boolean; basis: string }) {
  const what = acceptWhat(o.kind);
  const look = o.hasMedia ? `请看下面的${what}` : o.kind === 'video' || o.kind === 'image' ? `还没交上${what}，请进事项看看` : '请看一下结果';
  return {
    question: `做好了，等你验收：${look}，没问题点“${ACCEPT_PASS}”我再收尾；要改直接说`,
    title: `「${o.title}」做好了，等你看${what}`,
    text: `「${o.title}」做好了：${o.summary}\n\n按你定的验收方式（“${o.basis}”），${look}。看完没问题点“${ACCEPT_PASS}”，我再收尾关掉；要改就进事项直接说。`,
  };
}

/** 要视频 / 截图验收、执行 AI 却没交：让它补交的话（只发一次） */
export function missingMediaText(kind: AcceptKind, basis: string) {
  const what = kind === 'image' ? '截图' : '实机视频';
  return `用户的验收方式是要亲自看${what}（“${basis}”），这件事还没交上${what}。请按验收要求录好${what}，用 report_status 的 deliverables 交上来（视频写工作目录里的路径），再报告 done + goal_done: true。不要改代码、不要提交推送。`;
}
