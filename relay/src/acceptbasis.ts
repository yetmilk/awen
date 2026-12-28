// 系统核对“要你验收”的依据（2026-12-22）：Awen 判断要你验收时会写依据的原话，以前系统不看这句是什么就停下弹验收。
// 12-19～12-21 七次误弹：#295 #308 #311（三次）#318 引的是开单说明里的“让用户挑选定版”（挑稿，不是验收；那段说明还是 Awen 自己写的），
// #363 引的是通用规矩“只有这几种情况来找我……”。
// 现在她说要，系统再核对两件事，都对得上才弹（不另叫模型）：
//  1. 这句真的在你的规矩里、或者是你在这个事项里亲口说的（Awen 写的开单说明、系统拼的话不算；通用规矩里点名别的项目的那条不算）；
//  2. 这句说的是要你亲自看 / 试 / 确认做出来的结果，不是挑稿、开做前的确认、什么时候才找你。
// 引的那句对不上时，再按关键词看规矩和你的话里有没有明说的（她引错了句子，也不漏掉真要验收的）。
// 这里是纯函数（方便测）；接线在 server.ts 的 acceptNeedOf。
import { acceptNeed, acceptNeedThisTask, type AcceptNeed } from './acceptgate';
import { defaults } from './rulelayers';

export interface AcceptSources {
  /** 规矩的通用一节 */
  general: string;
  /** 规矩里这个事项所在项目那一节 */
  project?: string;
  /** 你在这个事项里亲口说的（ownSaid 过滤过） */
  said: string[];
  /** 这个事项所在项目的名字（含别名）和你的其他项目名 */
  own?: string[];
  others?: string[];
}

/** 系统替快速查询转成的事项写的开场白：里面的问题是 Awen 写给执行 AI 的，不是你的原话 */
const QUICK_OPENING = /^用户在 Awen 聊天里先让 Awen 做了一次只读快速查询/;
/** Awen 回执行 AI 的话（老记录里来源记成了转达） */
const AWEN_REPLY = /^（Awen 回你交来的/;
export const ownSaid = (said: string[]): string[] => said.filter(x => !QUICK_OPENING.test(x.trim()) && !AWEN_REPLY.test(x.trim()));

/** 规矩里点名了这个项目。别的项目按原样大小写、4 个字以上才算（项目叫 app 不能把“改了 App 界面要给我看”删掉；拿不准就留着这条） */
const named = (text: string, name: string, strict = false) => {
  if (name.length < (strict ? 4 : 2)) return false;
  const at = strict ? text.indexOf(name) : text.toLowerCase().indexOf(name.toLowerCase());
  if (at < 0) return false;
  const word = /[A-Za-z0-9_-]/;
  return !(word.test(name[0]) && word.test(text[at - 1] ?? '')) && !(word.test(name.at(-1)!) && word.test(text[at + name.length] ?? ''));
};

/** 通用一节里去掉点名别的项目的条目（“MyGame 改了表现要录视频”管不到别的项目） */
export function generalFor(general: string, own: string[] = [], others: string[] = []): string {
  return general.split('\n').filter(l => own.some(n => named(l, n)) || !others.some(n => named(l, n, true))).join('\n');
}

// 说的是什么时候才找你、要不要看还没定、已经验收过的：不是在要求验收
const META = /要不要(?:我|用户|给)|(?:情况|时候?)(?:才)?来?找我|才来?找我|不用(?:再)?(?:问|找)我|已(?:经)?验收|才(?:放|挂)进/;
// 已经做出来了再看的：不算动手之前的确认（“做完先让我确认再上线”）
const AFTER = /(?:做|改|修|弄|写|跑|录|搞)(?:完|好)|完成|上线|收尾|验收|(?:再|才)(?:关|结束|算)/;
// 反馈问题、请 AI 帮忙看：“帮我看看这个截图为什么报错”“我试了一下还是不行”“发的视频打不开”
const COMPLAINT = /帮我(?:看|试|确认)|为什么|怎么回事|报错|打不开|(?:试|看|玩|录|发|截)了(?:一下|下|看)?.{0,4}(?:还|不|没|是|发现)|(?:录|交|发|附|截)的/;
// 动手之前的确认、挑稿定稿：要你拍板，不是验收做出来的结果（同时说了验收的照样算）
const BEFORE = /先(?:跟|给|让|和|等)?.{0,6}(?:确认|同意|过目)|(?:确认|同意|看过?|过目|挑定|选定|定稿)(?:了|过|好|后|完|之后|以后)*(?:再|才|后)(?:开始|开做|开工|动手|做|改|写|实现|落)|出(?:交互)?稿|中途|挑稿|挑选|定稿|定版|选哪/;
const NOT = /(?:不|别|无需|没必要)(?:用|需要|必|要)?(?:再)?(?:给)?(?:我|用户)?(?:来|再|亲自)?(?:看|确认|验收|录|试|截图|过目)|(?:不|别|无需|没必要).{0,8}(?:找|问|等|让)(?:我|用户)/;
const WHO = '(?:我|用户|本人|他)';
// 你亲自看 / 试 / 确认；或者明说要录视频、交截图（“录一个视频吧”）
const SEE = new RegExp([
  `(?:给|让|由|等|要|请)${WHO}.{0,8}(?:看|瞧|过目|过一|确认|点头|审|验|试|玩|体验)`,
  `${WHO}(?:要|想|会|得|来|去|再|先|自己|亲自|亲眼|直接|本人|到时候?|回头){0,4}(?:看(?!来|起来|应该|不懂|你|到)|瞧|过目|过一|确认|点头|审|验收|试|玩|体验|去验)`,
  '验收(?:视频|录屏|录像|截图)',
  '(?:录|交|发|附|截).{0,10}(?:视频|录屏|录像|截图|截屏|图)',
  `${WHO}(?:同意|说(?:行|好|可以|没问题))(?:了|后)?(?:再|才|前).{0,4}(?:关|结束|收尾|算)`,
  '(?:亲自|亲眼)(?:看|试|验|确认|体验|过目)',
].join('|'));

/** 这句话（可以很口语）是不是在要求你亲自看 / 试 / 确认结果 */
export function asksToSee(sentence: string): boolean {
  const s = sentence.replace(/（[^（）]*）|\([^()]*\)/g, '');
  // 按分句看：“不用录制了，合并推送，我自己试一下”里最后半句才是
  return s.split(/[，,：:]+/).some(c => SEE.test(c) && !META.test(c) && !COMPLAINT.test(c) && !NOT.test(c) && (!BEFORE.test(c) || AFTER.test(c)));
}

const RULE = (l: string) => l.replace(/^\s*[-*•]\s*/, '').replace(/（\d{1,2}-\d{1,2}）\s*$/, '').trim();
/** 说的是“Awen 替我定的，什么时候要我验收”的那条（默认的 P10，或者他自己写的同一件事）。要看视频截图的、说别替我定的不是 */
export const isDecidedRule = (line: string) => /替我(?:定|决定|拍板|做过?(?:的)?决定)/.test(line) && /验收/.test(line) && /结项|收尾|往下走|结束|关(?:掉|闭)/.test(line) &&
  !/(?:别|不要|不用|不许|不准|不能|不可以)[^，,。；;]{0,6}替我/.test(line) && !/视频|录屏|录像|截图|截屏|试玩/.test(line);
/** 默认那条在不在、他自己写的是哪几条。自己写了的照他的字面，默认那条不压过它 */
export function decidedRules(text: string): { dflt: boolean; own: string[] } {
  const xs = text.split('\n').map(RULE).filter(isDecidedRule);
  return { dflt: xs.includes(defaults.P10), own: xs.filter((x) => x !== defaults.P10) };
}
/** 没有等他看的，默认那条不会要他验收，判断前先拿掉（省一次判断）；他自己写的，这件事里一件都没替他定过才拿掉 */
export const dropDecidedRules = (text: string, own: boolean) => text.split('\n').filter((l) => !isDecidedRule(l) || (!own && RULE(l) !== defaults.P10)).join('\n');
/** 照这条要他验收：看结果就行 */
export function decidedNeed(text: string): AcceptNeed | undefined {
  const s = sentences(text.split('\n').filter(isDecidedRule).join('\n')).find(asksToSee);
  return s ? { kind: 'check', basis: s.slice(0, 120) } : undefined;
}

const norm = (s: string) => s.replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
const sentences = (text: string) => String(text ?? '').split(/[\n。；;！!？?]+/).map(x => x.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean);

/** 她引的依据对应到哪几句原文：引一截、几句拼在一起、带引号夹着转述都认 */
function cited(basis: string, texts: string[]): string[] {
  const parts = basis.split(/[\n。；;！!？?“”"「」…]+/).map(norm).filter(x => x.length >= 4);
  return texts.flatMap(sentences).filter(s => {
    const n = norm(s);
    return n.length >= 4 && parts.some(p => n.includes(p) || p.includes(n));
  });
}

/** Awen 说要你验收：依据核对得上才算，返回的依据换成原文那一句；对不上返回 undefined */
export function verifyAccept(need: AcceptNeed, src: AcceptSources): AcceptNeed | undefined {
  const rules = [generalFor(src.general, src.own, src.others), src.project ?? ''];
  const hit = cited(need.basis, [...rules, ...src.said]).find(asksToSee);
  if (hit) return { kind: need.kind, basis: hit.slice(0, 120) };
  const explicit = keywordAccept(src);
  return explicit && { ...explicit, kind: need.kind === 'check' ? explicit.kind : need.kind };
}

/** 没有能判断的 Awen 时按关键词（和 acceptgate.ts 原来的一样，只是不看点名别的项目的通用规矩） */
export function keywordAccept(src: AcceptSources): AcceptNeed | undefined {
  const own = acceptNeed([generalFor(src.general, src.own, src.others), src.project ?? '']
    .map(t => sentences(t).filter(asksToSee).join('\n')));
  return own ?? acceptNeedThisTask(src.said);
}
