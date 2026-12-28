// 约分工、一起过规矩（together.ts）写进用户规矩的那几句，和从规矩里读回来的规则。
// 怎么分工、多久一起过，以规矩里的字为准：用户改了那句，系统照改过的办；这里只管怎么写、怎么读。
import { appendRule, HEAD, PROJECT, ABOUT } from './ruledoc';
import { ruleItems, ruleKey, where, type RuleItem } from './ruleedit';

export const SMALL_RULE = '小事 Awen 直接定（办事项时的技术细节、要不要接着做），别的先问我。';
export const ALL_RULE = '刚开始什么都先问我：事项里要拿主意的事，也先拿来问我，别替我定。';
const LEGACY_MODE_RULES = [
  '小事 Awen 直接定（执行 AI 问技术细节、问要不要接着做），别的先问我。',
  '刚开始什么都先问我：执行 AI 问你的，也先拿来问我，别替我定。',
];
export const GUARD_RULE = '花钱、给权限、对外发、删东西，一直先问我。';
export const LEARN_RULE = '新学到的规矩直接记；要改写、合并、删除已有的，先攒着，一起过的时候问我。';
export const HOLD_RULE = '新学到的规矩也先攒着，和要改写、合并、删除的一起，过的时候问我。';

export interface Sched { every: 1 | 2; /** 0 周日 … 6 周六 */ dow: number; /** HH:MM */ time: string }
export const DEFAULT_SCHED: Sched = { every: 1, dow: 0, time: '20:00' };
const DAYS = '日一二三四五六';
export const schedText = (s: Sched) => `${s.every === 2 ? '隔' : '每'}周${DAYS[s.dow]} ${s.time}`;
export const schedRule = (s: Sched) => `${schedText(s)} 一起过一遍规矩，没什么可过的就不叫我。`;
export const schedCron = (s: Sched) => `${+s.time.slice(3)} ${+s.time.slice(0, 2)} * * ${s.dow}`;

const SCHED = /(?:(每两周|每隔一周|隔一?周)(?:的?(?:周|星期|礼拜))?|每个?(?:周|星期|礼拜))([日天一二三四五六])(?:的)?(?:晚上|早上|上午|中午|下午)?\s*(\d{1,2})\s*(?:[:：]\s*(\d{2})|点(半)?)/;
/** 一句规矩里写的什么时候一起过 */
export function parseSched(text: string): Sched | undefined {
  // “那时和家人一起过”“别叫我一起过规矩”都不是在约
  if (!/一起过/.test(text) || !/规矩/.test(text) || /(别|不要|不用|不想|不再|取消)[^，,。；]{0,8}一起过/.test(text)) return;
  const m = SCHED.exec(text);
  if (!m) return;
  let h = +m[3];
  if (/(晚上|下午)\s*\d/.test(m[0]) && h < 12) h += 12;
  const min = m[5] ? 30 : +(m[4] ?? 0);
  if (h > 23 || min > 59) return;
  const p = (n: number) => String(n).padStart(2, '0');
  return { every: m[1] ? 2 : 1, dow: m[2] === '天' ? 0 : DAYS.indexOf(m[2]), time: `${p(h)}:${p(min)}` };
}
/** 只看通用一节：项目里说的不是这件事 */
const general = (doc: string) => ruleItems(doc).filter((x) => x.kind === 'global');
export const schedOf = (doc: string): Sched | undefined => general(doc).map((x) => parseSched(x.text)).find(Boolean);

const isLearn = (t: string) => [LEARN_RULE, HOLD_RULE].some((x) => ruleKey(x) === ruleKey(t));
const isMode = (t: string) => [SMALL_RULE, ALL_RULE, ...LEGACY_MODE_RULES].some((x) => ruleKey(x) === ruleKey(t));

/** 后台回看学到的怎么写：新的直接记还是也攒着；改写、合并、删除攒着还是直接改 */
export function learnMode(doc: string): { holdNew: boolean; holdEdit: boolean } {
  const xs = general(doc).map((x) => x.text);
  return {
    holdNew: xs.some((t) => ruleKey(t) === ruleKey(HOLD_RULE) || /新(学|记|加)[^，。；]*(也?先(攒|问))/.test(t)),
    holdEdit: !xs.some((t) => /(改写|合并)[^。；]*(直接改|不用问|不用攒)/.test(t)),
  };
}

/** 换掉通用一节里符合的那几条（没有就加在末尾），其余原样 */
function put(doc: string, text: string, old: (t: string) => boolean): string {
  const hits = general(doc).filter((x) => old(x.text) || ruleKey(x.text) === ruleKey(text));
  if (!hits.length) return appendRule(doc, text);
  const drop = new Set(hits.slice(1).map((x) => x.ln));
  return doc.split('\n').flatMap((l, i) => (i === hits[0].ln ? [(hits[0].pre || '- ') + text] : drop.has(i) ? [] : [l])).join('\n');
}
export function putSched(doc: string, s: Sched): string {
  const x = general(doc).find((i) => parseSched(i.text));
  // 用户自己写的一句：只换时间那一段，别的字留着
  if (x && ruleKey(x.text) !== ruleKey(schedRule(parseSched(x.text)!))) return swapRule(doc, x, x.text.replace(SCHED, () => schedText(s)));
  return put(doc, schedRule(s), (t) => !!parseSched(t));
}
export const putLearn = (doc: string, hold: boolean) => put(doc, hold ? HOLD_RULE : LEARN_RULE, isLearn);
/** 一开始放多少；same：新账号默认就有的那条“技术细节替我定”，全都先问时拿掉 */
export function putMode(doc: string, text: string, same: string): string {
  const next = put(doc, text, isMode);
  const all = ruleKey(text) === ruleKey(ALL_RULE);
  return put(all ? dropRule(next, general(next).find((x) => ruleKey(x.text) === ruleKey(same))) : next, GUARD_RULE, () => false);
}

export const dropRule = (doc: string, x: RuleItem | undefined) => (x ? doc.split('\n').filter((_, i) => i !== x.ln).join('\n') : doc);
export const swapRule = (doc: string, x: RuleItem, text: string) => doc.split('\n').map((l, i) => (i === x.ln ? (x.pre || '- ') + text : l)).join('\n');
/** 按原文和节找那一条：一字不差（只不看标点、大小写）、在那一节里才算 */
export const ruleAt = (doc: string, text: string, section: string): RuleItem | undefined =>
  ruleItems(doc).find((x) => ruleKey(x.text) === ruleKey(text) && where(x).toLowerCase() === section.toLowerCase());
/** 一次拿掉几条（行号都按原来那份算） */
export const dropRules = (doc: string, xs: RuleItem[]) => { const ln = new Set(xs.map((x) => x.ln)); return doc.split('\n').filter((_, i) => !ln.has(i)).join('\n'); };

// ---- 一类事归谁定：就看规矩里那一节有没有这句 ----
export const giveText = (name: string) => `${name}，Awen 直接定。`;
export const askText = (name: string) => `${name}，先问我。`;
// 宁可多拦：拦住的只是系统不来问放不放、照旧先问用户；用户自己在规矩里点名放的照他的
const GUARD = /花钱|付费|付款|支付|打款|汇款|转账|退款|报销|充值|购买|采购|下单|续费|续订|订阅|套餐|报价|合同|权限|授权|开通|账号|账户|密码|密钥|令牌|对外|客户|外部|发给|邮件|短信|私信|朋友圈|公众号|推文|群发|群里|公告|公开|发布|上线|删|清空|清理|清库|覆盖|重置/;
export const isGuard = (name: string) => GUARD.test(name);

/** 项目那一节在规矩里叫什么（没有这一节的返回 undefined） */
export function sectionName(doc: string, names: string[]): string | undefined {
  const low = names.map((n) => n.toLowerCase());
  for (const l of doc.split('\n')) {
    const h = HEAD.exec(l), p = h && !ABOUT.test(h[1]) ? PROJECT.exec(h[1]) : undefined;
    if (p && low.includes(p[1].trim().toLowerCase())) return p[1].trim();
  }
}
const mine = (x: RuleItem, names: string[]) => (x.kind === 'global' ? !names.length : x.kind === 'project' && names.some((n) => n.toLowerCase() === x.project!.toLowerCase()));
const isAsk = (t: string, name: string) => ruleKey(t) === ruleKey(askText(name));
/** 用户给放的那句加过条件（“换图，Awen 直接定，首页除外。”）也认 */
const isGive = (t: string, name: string) => ruleKey(t) === ruleKey(giveText(name)) || (t.startsWith(name) && /^[，,：:\s]*(都|就|由)?\s*Awen\s*直接定/i.test(t.slice(name.length)));
/** 规矩里说这类事归谁定的那几句 */
export const classItems = (doc: string, name: string, names: string[]) => ruleItems(doc).filter((x) => mine(x, names) && (isAsk(x.text, name) || isGive(x.text, name)));
/** 这类事放给 Awen 了没有：两句都在的按先问算 */
export const isGiven = (doc: string, name: string, names: string[]) => { const xs = classItems(doc, name, names); return xs.length > 0 && !xs.some((x) => isAsk(x.text, name)); };
/** 放给 Awen / 收回来：两句互换，都没有就加一条 */
export function setClass(doc: string, name: string, names: string[], give: boolean, text = give ? giveText(name) : askText(name)): string {
  const hits = classItems(doc, name, names);
  if (hits.length) {
    const drop = new Set(hits.slice(1).map((x) => x.ln));
    return doc.split('\n').flatMap((l, i) => (i === hits[0].ln ? [(hits[0].pre || '- ') + text] : drop.has(i) ? [] : [l])).join('\n');
  }
  return appendRule(doc, text, names.length ? sectionName(doc, names) ?? names[0] : undefined);
}
