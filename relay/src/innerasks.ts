// “待你处理”只放用户看得懂、真要他处理的事（12-23 用户：“问了我很多，我没有上下文，没有信息的，很奇怪的待我处理”）。
// 在 #549（starter.ts，Awen 自己起的事项先归她）的基础上，把所有事项都覆盖到。只有规则，接线在 server.ts：
//  - 执行 AI 交给 Awen 的分三种（askOwner）：有时效的授权、登录（timed）没接上马上给用户；要用户处理的（user）再叫她两次，还没接上才转；
//    写给 Awen 办的（inner：动电脑端、卡住了、点名她的工具）不转给用户：隔一阵再叫，叫够次数交给聊天里带工具的她办一次，还不行就记在事项页、告诉执行 AI。
//  - 她说“过会儿再看”的不算没接上，也不算推回去（以前三次就转给用户，#537 #559）；另有上限防空转。
//  - 收尾只差“执行 AI 没说整件事做完”“还没人核对过终点”的（closeStep）：她和执行 AI 核对，不出验收卡。
//  - 她给用户挂的卡：起因 / 为什么找他、每个选项点完会怎样（cardLack），缺了退给她补。
import type { AwenAskKind } from '../../shared/userask';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v > 0 ? v : def;
};

export const INNER = {
  /** 写给 Awen 办的：没接上隔多久再叫（每次翻倍），最多几次 */
  retryMs: num('AASK_OWN_RETRY_MS', 5 * 60_000),
  tries: 5,
  /** 要用户处理、没时效的：再叫她几次（隔多久），还没接上才转给用户 */
  userRetryMs: num('AASK_USER_RETRY_MS', 60_000),
  userTries: 2,
  /** 她说“过会儿再看”最多连着几次 */
  looks: 8,
  /** 收尾没核对上：隔多久再核对（每次乘 4，封顶 closeMaxMs），最多几次 */
  closeMaxMs: 6 * 3600_000,
  closeTries: num('AWEN_CLOSE_TRIES', 10),
  /** 只差核对分支（电脑离线等）：重查几次还不行就请用户定 */
  branchTries: Math.min(4, num('AWEN_CLOSE_TRIES', 4)),
};

interface Ask { kind: AwenAskKind; title: string; text?: string; url?: string; code?: string; expiresAt?: number }

/** 只有 Awen 用得上的工具名、写法：用户看不懂，也办不了 */
const INNER_WORDS = /\b(?:to_awen|follow_up|ask_user|ask_awen|user_ask|reply_feedback|delete_inbox|mark_inbox|list_inbox|post_message|mark_handled|update_task|close_task|create_task|run_readonly|report_status|resolve_ask|update_ask|hand_over_task)\b/;
/** 明说了不用找用户 */
const NOT_USER = /不(?:用|需要|必)(?:找|打扰|惊动)?用户/;
export const innerWords = (s: string) => INNER_WORDS.test(s) || NOT_USER.test(s);

/** 交给 Awen 的这一件归谁：timed 有时效、必须及时送到用户 / user 要用户处理 / inner 写给 Awen 办的 */
export function askOwner(a: Ask): 'timed' | 'user' | 'inner' {
  const forUser = a.kind === 'auth' || a.kind === 'act' || a.kind === 'decision' || a.kind === 'accept';
  if (a.kind === 'auth' || a.expiresAt || a.code || (a.url && forUser)) return 'timed';
  const said = a.title + '\n' + (a.text ?? '');
  // 拍板、验收的正文里提到工具名不算（做 Awen 自己的事项常有），明说不用找用户才算
  return forUser && !(a.kind === 'act' ? innerWords(said) : NOT_USER.test(said)) ? 'user' : 'inner';
}

/**
 * 她没接上（misses 含这一次）：retry 隔 ms 再叫 / awen 交给聊天里的她办 / user 转给用户 / end 不再叫，记在事项页。
 * own：她自己起的事项（用户没交代过，多叫几次）；spent：不用再叫判断轮了（没有判断轮能看、推回太多次、看太多次）；handed：已经交给聊天里的她办过
 */
export function missStep(a: Ask, o: { misses: number; own?: boolean; spent?: boolean; handed?: boolean }): { to: 'retry'; ms: number } | { to: 'awen' | 'user' | 'end' } {
  const who = askOwner(a);
  if (who === 'timed') return { to: 'user' };
  const slow = who === 'inner' || !!o.own;
  if (!o.spent && !o.handed && o.misses <= (slow ? INNER.tries : INNER.userTries)) return { to: 'retry', ms: (slow ? INNER.retryMs : INNER.userRetryMs) * 2 ** (o.misses - 1) };
  return { to: who === 'user' ? 'user' : o.handed ? 'end' : 'awen' };
}

/** 转给用户的那张（Awen 没来得及改写）：系统照记着的事实补上停在哪、点完会怎样 */
export function directText(text: string | undefined, t: { no?: number; title: string; goal?: string } | undefined): string {
  const goal = t?.goal?.replace(/\s+/g, ' ').trim();
  return [text, t ? `**这件事**：${t.no ? `#${t.no} ` : ''}「${t.title}」${goal ? `，要做到：${goal.length > 120 ? goal.slice(0, 119) + '…' : goal}` : ''}` : ''].filter(Boolean).join('\n\n');
}

/** 收尾前没核对清楚，下一步：worker 请执行 AI 说清楚还差什么 / again 过一阵再请 Awen 核对 / stop 核对了很多次，不再自动叫 / user 要用户定 */
export function closeStep(why: 'awen_only' | 'unverified' | 'unchecked' | 'leftover', o: { n: number; own: boolean }): 'worker' | 'again' | 'stop' | 'user' {
  if (why === 'awen_only') return 'worker';
  if (why === 'leftover') return o.own && o.n < 3 ? 'again' : 'user';
  if (why === 'unchecked') return o.n < INNER.branchTries ? 'again' : 'user';
  return o.n < INNER.closeTries ? 'again' : 'stop';
}
/**
 * 决策日志里看效果用：要用户处理的里头，有几件是本不该找他的（按卡片上的字和谁挂的认，部署前后同一把尺子）。
 * asked：他没定、反过来问是什么意思的
 */
export function noiseOf(rows: { question: string; by?: string; kind?: string; result?: string; choice?: string }[]) {
  const raw = rows.filter(r => r.by === 'direct'), at = (re: RegExp) => rows.filter(r => re.test(r.question)).length;
  return {
    directForwarded: raw.length,
    innerRequests: rows.filter(r => innerWords(r.question) || (r.by === 'direct' && /请(?:把|挂|列|写)|电脑端|接活程序/.test(r.question))).length,
    awenFailed: at(/^(?:Awen 没办成|没能重启电脑端)/),
    unverifiedClose: at(/收尾前请你看一眼：(?:还没人核对过终点|Awen 判断到终点了，但执行 AI 没说整件事做完|已完成核对，但还有几项收尾待你确认)/),
    userAskedBack: rows.filter(r => r.result === 'replied' && /啥意思|什么意思|啥问题|再(?:详细|细|说)|为什么|没(?:有)?印象|看不懂|没看懂|不(?:太)?明白|没上下文|懵/.test(r.choice ?? '')).length,
  };
}

export const closeDelay = (n: number, baseMs: number) => Math.min(baseMs * 4 ** n, INNER.closeMaxMs);

export const closeAskText = (reason: string) =>
  `Awen 对照记录觉得这件事到终点了${reason ? `（${reason}）` : ''}，但你还没说整件事做完。请对着事项目标核对一遍，不用重做：都办完了就用 report_status 报 done、goal_done 写 true；还有没做、没验证的，写清楚是哪几项、现在能不能接着做，能做的直接做完；只能等的用 waiting 写明在等什么。`;

/** 她挂的卡缺什么（空的 = 齐了）。有时效的不拦；一个按钮的不用写选项后果 */
export function cardLack(c: { kind?: string; title?: string; text?: string; why?: string; options?: string[]; effects?: string[]; timed?: boolean }): string {
  if (c.timed) return '';
  const lack: string[] = [];
  if (innerWords([c.title, c.text, c.why].join('\n'))) lack.push('标题和说明里有只有你用得上的工具名 / 内部话，换成用户看得懂的');
  if (!c.why?.trim()) lack.push('why（这件事怎么来的、为什么要他）');
  const n = c.options?.length ?? 0;
  if (n >= 2 && ((c.effects?.length ?? 0) !== n || c.effects!.some(x => !x.trim()))) lack.push('effects（和 options 一一对应，每个点完会怎样）');
  return lack.join('；');
}
