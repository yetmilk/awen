import { repairOrder } from './delivery';
import { createHash } from 'node:crypto';
import type { TaskInfo, WorkLog } from '../../shared/protocol';

export type Fields = Record<string, unknown>;
export const line = (v: unknown, n = 180) => typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, n) : '';
export const digest = (...v: unknown[]) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32);
const norm = (v: string) => v.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
export const logOf = (t: TaskInfo): WorkLog => t.workLog ?? { actions: [] };

/**
 * 聊天轮里算不算用户本人这一轮主动表达的话：
 * 普通打字（无 source / user）、主动点 Awen 消息或待你处理按钮（supervisor-button / ask-answer）都算；
 * 分享进来的第三方文本（share）和系统 / AI 来源一律不算。
 */
export function isSupUserOwn(source?: string): boolean {
  return !source || source === 'user' || source === 'supervisor-button' || source === 'ask-answer';
}

export function command(text: string) {
  const v = text.trim().replace(/的自动推进/, '').replace(/保留现场$/, '，保留现场').replace(/[，,]+/g, '，').replace(/[。！!，,\s]+$/g, '');
  if (/^(?:请|帮我)?(?:先|暂时)?(?:暂停|停下|停一下|别做了|别修了|停止推进|停止本事项|暂停推进|停工)(?:本事项|这个事项|一下|来)?(?:[，, ]+(?:我来|我让|保留现场|等我|交给别人).*)?$/.test(v.replace(/^你/, ''))) return 'pause';
  if (/^(?:请|现在)?(?:恢复(?:推进|执行|本事项|这个事项|工作)?|解除暂停|继续(?:执行|推进|工作|做|吧)?)$/.test(v)) return 'resume';
}

const SENTENCE_SPLIT = /[。；;！!？?\n]+/;
const CLAUSE_SPLIT = /[，,]+/;
// 纯事项编号/连接词片段（例如“#413”“413号”“和 #413”），逗号分隔的编号列表可与相邻分句合并
const PURE_TASK_REF_RE = /^(?:(?:和|与|跟|及|还有|以及|、|\s)*(?:(?:事项|任务)\s*)?(?:第\s*)?(?:[#＃]\s*\d{1,6}(?:\s*号)?|\d{1,6}\s*号|\d{1,6})(?:\s*事项)?)+$/;

const UNPAUSE_RE = /(?:取消|解除|结束)[^，,。；;！？?\n]{0,16}暂停/;
const PAUSE_VERB_RE = /(?:暂停(?:推进|执行|运行|工作|一下)?|先停(?:下|一下|一停|掉|了|工)?|停一下|停一停|停下|停掉|停工|停止(?:推进|执行|运行|工作|本事项|这个事项|该事项)?|别做了|别修了|别跑了|别推了|先别做|先别修|先别跑|先别推|挂起|先挂着|先挂起来|暂缓|先缓一缓|先搁置)/;
const PAUSE_NEG_RE = /(?:别|不要|不用|不需要|不必|先不|暂不|不是|没|还没|并未|(?<!先)不)(?:把[^，,。；;！？?\n]{0,16})?\s*(?:暂停|停下|停掉|停工|停止|挂起|暂缓|搁置)/;
const PAUSE_ASK_RE = /(?:暂停|停下|停掉|挂起)(?:了?吗|了?没|的原因|原因|期间)|(?:为什么|为啥|怎么|是否|是不是|已经|有没有|要不要|是否要|需不需要|用不用).{0,10}(?:暂停|停下|停掉|挂起|暂缓)/;

const RESUME_VERB_RE = /(?:(?:取消|解除|结束)[^，,。；;！？?\n]{0,16}暂停|恢复(?:推进|执行|运行|工作|本事项|这个事项|该事项|一下)?|继续(?:执行|推进|运行|工作|做|跑|干|吧|一下)?|重新开始|接着(?:做|跑|推|干))/;
const RESUME_NEG_RE = /(?:别|不要|不用|不需要|不必|先不|暂不|不是|没|还没|并未|(?<!先)不)(?:把[^，,。；;！？?\n]{0,16})?\s*(?:恢复|继续|重新开始|接着)/;
const RESUME_DEFER_RE = /(?:等|等到|回头|以后|之后|后面|明天|下次|过会儿|一会儿|晚点|稍后|做完|弄完|修完|落稳|好了|说完|我说).{0,10}(?:再|才)?(?:恢复|继续|接着)/;
const RESUME_ASK_RE = /(?:恢复|继续)(?:了?吗|了?没|的原因|原因)|(?:为什么|为啥|怎么|是否|是不是|已经|有没有|要不要|是否要|需不需要|用不用).{0,10}(?:恢复|继续)/;

const DUAL_SPLIT_RE = /\s+(?=(?:先|请|帮我|把)?(?:暂停|先停|停一下|停下|停掉|挂起|暂缓|恢复|继续|取消暂停|解除暂停|结束暂停|重新开始|接着))/;
const UASK_LINE_RE = /^（待你处理）「([^」]*)」(?:：(.*)|过期了.*)$/;
const UASK_YES_RE = /^(?:同意|确认|确定|好[的啊]?|行|可以|是[的]?|执行|就?这样|按推荐的?|我弄好了)[。！!]*$/;

/** 点“待你处理”卡片回来的那一行里，他选的是什么（只点了同意的，就是标题说的那件）；不是这种行返回 undefined */
export const askedAnswer = (line: string): string | undefined => UASK_LINE_RE.test(line.trim()) ? normalizeUaskLine(line) : undefined;

function normalizeUaskLine(line: string): string {
  const m = UASK_LINE_RE.exec(line.trim());
  if (!m) return line;
  const title = m[1] ?? '';
  const choice = (m[2] ?? '').replace(/（来自已关闭的事项[^）]*）$/, '').trim();
  if (!choice || /^用户说不用了[。！!]*$/.test(choice)) return '';
  if (UASK_YES_RE.test(choice)) return title.replace(/^(?:是否|要不要|需不需要|能不能|可以)\s*/, '').replace(/[？?]+$/, '');
  return choice;
}

function clauseControls(clause: string): ('pause' | 'resume')[] {
  const c = command(clause);
  if (c) return [c];
  const unpause = UNPAUSE_RE.test(clause);
  const out: ('pause' | 'resume')[] = [];
  if (!unpause && PAUSE_VERB_RE.test(clause) && !PAUSE_NEG_RE.test(clause) && !PAUSE_ASK_RE.test(clause)) out.push('pause');
  if ((unpause || RESUME_VERB_RE.test(clause)) && !RESUME_NEG_RE.test(clause) && !RESUME_DEFER_RE.test(clause) && !RESUME_ASK_RE.test(clause)) out.push('resume');
  return out;
}

function splitControlClauses(text: string): string[] {
  const normalized = text.split('\n').map(normalizeUaskLine).filter(Boolean).join('\n');
  const out: string[] = [];
  for (const sentence of normalized.split(SENTENCE_SPLIT)) {
    const s = sentence.trim();
    if (!s) continue;
    const merged: string[] = [];
    let pendingRef = '';
    for (const rawPart of s.split(CLAUSE_SPLIT)) {
      const part = rawPart.trim();
      if (!part) continue;
      if (PURE_TASK_REF_RE.test(part)) {
        const prev = merged.at(-1);
        if (prev && clauseControls(prev).length) merged[merged.length - 1] = `${prev}、${part}`;
        else pendingRef = pendingRef ? `${pendingRef}、${part}` : part;
      } else {
        merged.push(pendingRef ? `${pendingRef}、${part}` : part);
        pendingRef = '';
      }
    }
    if (pendingRef) {
      if (merged.length) merged[merged.length - 1] = `${merged.at(-1)}、${pendingRef}`;
      else merged.push(pendingRef);
    }
    for (const cl of merged) {
      const ctrls = clauseControls(cl);
      if (ctrls.length > 1) {
        const parts = cl.split(DUAL_SPLIT_RE).map((x) => x.trim()).filter(Boolean);
        out.push(...(parts.length > 1 ? parts : [cl]));
      } else {
        out.push(cl);
      }
    }
  }
  return out;
}

const EXPLICIT_NUM_RE = /(?:(?:事项|任务)\s*(?:[#＃]\s*)?|(?:No\.?\s*|编号\s*)|[#＃]\s*)(\d{1,6})(?:\s*号)?|(?:第\s*)?(\d{1,6})\s*号/gi;
const CHAIN_AFTER_RE = /^\s*(?:[、\s]|和|与|跟|及|还有|以及)+\s*(?:(?:事项|任务)\s*)?(?:[#＃]\s*)?(\d{1,6})(?:\s*号)?(?!(?:\s*(?:分钟|秒钟|小时|星期|个月|点钟|ms|px|em|rem|kb|mb|gb|tb|%)|[分秒天周月年点个条次遍轮行字页倍元块]))/i;
const CHAIN_BEFORE_RE = /(?<!\d)(\d{1,6})\s*(?:[、\s]|和|与|跟|及|还有|以及)+\s*$/;

function stripNonTaskNums(clause: string): string {
  return clause
    .replace(/\b\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?\b/g, ' ')
    .replace(/\b\d{1,2}[:：]\d{2}(?:[:：]\d{2})?\b/g, ' ')
    .replace(/\b\d{1,2}[/-]\d{1,2}\b/g, ' ')
    .replace(/\bv?\d+(?:\.\d+)+\b/gi, ' ')
    .replace(/(?<![#＃\d])\d+\s*(?:分钟|秒钟|小时|星期|个月|点钟|ms|px|em|rem|kb|mb|gb|tb|%)/gi, ' ')
    .replace(/(?<![#＃\d])\d+(?:分|秒|天|周|月|年|点|个|条|次|遍|轮|行|字|页|倍|元|块)/g, ' ');
}

function extractTaskNumbers(clause: string): { explicit: number[]; bare: number[] } {
  const explicit = new Set<number>();
  for (const m of clause.matchAll(EXPLICIT_NUM_RE)) {
    const n = Number(m[1] ?? m[2]);
    if (n > 0) explicit.add(n);
    const before = clause.slice(0, m.index ?? 0);
    let b = before;
    for (;;) {
      const bm = CHAIN_BEFORE_RE.exec(b);
      if (!bm) break;
      const bn = Number(bm[1]);
      if (bn > 0) explicit.add(bn);
      b = b.slice(0, bm.index);
    }
    let pos = (m.index ?? 0) + m[0].length;
    for (;;) {
      const am = CHAIN_AFTER_RE.exec(clause.slice(pos));
      if (!am) break;
      const an = Number(am[1]);
      if (an > 0) explicit.add(an);
      pos += am[0].length;
    }
  }
  if (explicit.size) return { explicit: [...explicit], bare: [] };
  const cleaned = stripNonTaskNums(clause);
  const bare = new Set<number>();
  for (const m of cleaned.matchAll(/(?<!\d)(\d{1,6})(?!\d)/g)) {
    const n = Number(m[1]);
    if (n > 0) bare.add(n);
  }
  return { explicit: [], bare: [...bare] };
}

/**
 * 核对用户这一轮的原话是否明确要求对某个事项执行 pause / resume：
 * - 支持单编号（#412、412号、事项412、412）、多编号并列（暂停 #412 和 #413、#412，#413 暂停）、
 *   复合句分句（先把 #412 和 #413 暂停，先保 #411……）、标题关键词或上下文指代（无编号时）。
 * - 拦住非用户轮（raw 为空）、方向相反、否定/疑问/延后（如“等我回来再继续”）以及明确指向其他编号的误操作。
 */
export function controlAllowed(
  raw: string,
  control: 'pause' | 'resume',
  task: Pick<TaskInfo, 'no' | 'title' | 'prevTitles'>,
): boolean {
  const text = raw.trim();
  if (!text) return false;
  if (control !== 'pause' && control !== 'resume') return false;
  const titleText = [task.title, ...(task.prevTitles ?? [])].filter(Boolean).join(' ');
  for (const clause of splitControlClauses(text)) {
    if (!clauseControls(clause).includes(control)) continue;
    const { explicit, bare } = extractTaskNumbers(clause);
    if (explicit.length) {
      if (task.no != null && explicit.includes(task.no)) return true;
      continue;
    }
    if (!bare.length) return true;
    if (task.no != null && bare.includes(task.no)) return true;
    if (titleText && bare.every((n) => new RegExp(`(?<!\\d)${n}(?!\\d)`).test(titleText))) return true;
  }
  return false;
}
export function statusOnly(text: string) {
  return /^(?:请问|看下|看看|查一下|看一下)?(?:现在|目前|这件事|这里|刚才|进度|情况|这个事项|结果|[ #\d号])*(?:怎么样了?|什么进度|进度如何|到哪了|做到哪[里了]*|停在哪[里了]*|在干嘛|有结果了?吗|做完了?吗|状态|进度|什么情况)[?？。 ]*$/.test(text.trim());
}

// 编号作为另一件事的例证时，不要把单独的编号发给被引用事项。
export function citedOnly(raw: string, part: string, no?: number) {
  if (!no || !raw.includes(part)) return false;
  const ref = raw.trim().match(/^(?:事项\s*)?#?(\d+)\s*(?:就|已经|足以)?(?:证明|说明|表明|印证|反映出?)\s*(?:了|事项|\s)*#?(\d+)/);
  return !!ref && Number(ref[1]) === no && Number(ref[2]) !== no &&
    (part.trim() === raw.trim() || /^(?:事项\s*)?#?\d+$/.test(part.trim()));
}

export function routeDecision(t: TaskInfo, a: Fields, user: string) {
  if (statusOnly(user) || a.relation === 'status') return 'read';
  if ((a.relation === 'answer' && t.awaiting) || a.relation === 'correction') return 'continue';
  const source = line(a.intent, 500) || user;
  if (a.relation === 'independent' || a.relation === 'split' || /另开|另外开|单独开|独立成/.test(source)) return 'new';
  if (a.relation === 'explicit' && /继续|原事项|这个事项|就在这里|接着|合并到|归到/.test(user)) return 'continue';
  const goal = t.title + ' ' + (t.goal ?? '');
  // A new numbered incident or an independently requested diagnosis should not disappear into an umbrella project.
  const subject = source.match(/(?:工单\s*#?|#)(\d{3,})/);
  if (subject && !goal.includes(subject[1]) && /查|排查|卡住|故障|修复|验证码/.test(source)) return 'new';
  if (/(?:查一下|排查|为什么|慢在|查清原因|什么原因)/.test(source) &&
      !/排查|调查|查明|查.*原因|为什么|定位/.test(goal) && !/^(?:补充|刚才|之前|这个|还是)/.test(source)) return 'new';
  if (repairOrder(source)) return 'continue';
  if (/查明|排查|只读|查.*原因/.test(goal) && /修一下|修复|修了|改好|部署上线/.test(source) && !/继续|本事项|这里|原事项/.test(source)) return 'new';
  if (/^(?:顺便|另外|还有一件事|再帮我|再查一[下件]|还有个问题)/.test(source) && a.relation !== 'answer') return 'new';
  return 'continue';
}
export function routeMatch(list: TaskInfo[], seq: number, part: string) {
  if (!seq || !part) return;
  return list.find(t => t.workLog?.routes?.some(r => r.seq === seq && norm(r.intent) === norm(part)));
}
/** 转话被去重拦下时的说明：写明这次没有发送、是哪个事项 */
export function relayDupNote(t: Pick<TaskInfo, 'no' | 'title'>) {
  return `没有发送：${t.no ? `#${t.no} ` : ''}「${t.title}」已经收到过用户这句话，这次没有再发`;
}
export function recordRoute(t: TaskInfo, seq: number, part: string, reason: string, from?: string): WorkLog {
  const w = logOf(t);
  return { ...w, routes: [...(w.routes ?? []), { seq, intent: part, reason, from }] };
}
export function canStart(t: TaskInfo, trigger: string) {
  if (t.pauseState || t.status === 'closed') return false;
  if (trigger === 'user') return true;
  return !t.awaiting && !t.confirm;
}
