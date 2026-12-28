// 用户定规矩时，核对 Awen 做不做得到（12-24）。起因：用户说“没及时看就来聊天提醒我”，她先答应、后来才发现没有这种机制。
// 只管自己怎么判断、怎么说话的规矩，她照着做就行。要靠系统机制（什么时候叫醒她、经过什么渠道找用户、接哪个外部系统）的，
// remember / edit_rule 先不写，把下面这份现状交回去；她对照完写明做得到多少（support）、差什么（gap）再写。
// 做不到的那部分由系统接在她这一轮的消息后面，不靠她记得说。
// 改了机制要跟着改这份清单，数字从各处的常量取。
import { ASKWAKE } from './askwake';
import { AASK } from './awenasks';
import { CRON } from './cron';
import { WAKE } from './todowake';
import { UASK } from './userasks';

export const abilities = (): string[] => [
  `会叫醒你的：用户在聊天里说话；事项的执行 AI 停下、做完、卡住，或中途用 ask_awen 交来一件（每个会话一小时最多 ${AASK.perHour} 次）；用户在事项页说的话；你挂的定时（set_wake，重复的至少隔 ${CRON.minGapMin} 分钟，仅自主回查最多挂 ${WAKE.maxWakes} 个）；事项的回头看（follow_up，1 分钟起）；「待你处理」的卡片过了 wake_after_min 分钟还没处理（1 分钟起；处理了、撤了、过期了就不叫）；待办到点；收件箱来了新东西。`,
  '卡片处理没处理，系统随时知道。用户说卡片“没看”“没理”“没点”，意思就是还没处理：这样的规矩是 full，不用跟他分“看没看”。',
  '不会叫醒你的：电脑、网站、别的系统里发生的事，除非有事项的执行 AI 在盯着、或外部接入推进了收件箱。没人盯的只能挂定时去查，查到会晚。',
  `能找到用户的：手机和网页推送；聊天里的消息；「待你处理」的卡片（挂上推一次，有过期时间的到期前 ${Math.round(UASK.remindBeforeMs / 60_000)} 分钟再推一次）；待办到点推送。推送响不响、专注模式下弹不弹，由用户手机的设置定。`,
  `规矩要求时，事项中途也能来聊天喊他并带上那张卡片（post_message 的 ask、rule）：同一张卡最多 ${ASKWAKE.callsPerCard} 次，一小时最多 ${ASKWAKE.callsPerHour} 次。`,
  '没有的：主动打电话给用户、发短信、发邮件、发微信或飞书、响铃到用户接为止、知道用户在哪、知道用户手机上别的 App 的情况。',
  '要你的电脑在线：电脑端离线、睡眠、额度用完时叫不醒你，恢复后补上，会晚。',
];

export type RuleSupport = 'full' | 'part' | 'none';
/** 像在说系统机制的：她没归对类时兜一下，多核对一步 */
const HINT = /提醒|叫我|喊我|催我|通知|电话|短信|邮件|微信|飞书|推送|响铃|闹钟|定时|监控|盯着|自动|\d\s*(?:分钟|小时|秒|点)|每(?:天|周|月|小时|隔)|remind|call me|sms|e-?mail|notify|alert|every (?:day|week|hour)/i;

/**
 * 记这条之前要不要先核对。ask：还没写，先把现状交回去；gap：做不到的部分，要当场跟用户说；none：整条都做不到，不写进规矩
 */
export function abilityStep(a: Record<string, unknown>): { ask: { note: string; abilities?: string[] } } | { gap?: string; none?: true } {
  const support = ['full', 'part', 'none'].find((x) => x === a.support) as RuleSupport | undefined;
  if (!support) return a.needs === 'system' || HINT.test(String(a.text ?? ''))
    ? { ask: { note: '还没记：这条可能要靠系统机制。对照 abilities 和你的工具，同样的参数加上 support 再调一次：full 都做得到 / part 只做得到一部分 / none 做不到；part、none 要写 gap', abilities: abilities() } }
    : {};
  if (support === 'full') return {};
  const gap = String(a.gap ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!gap) return { ask: { note: '还没记：support 写了 part / none，gap 要写清做不到的是什么、现在最多能做到什么（系统会接在你这一轮的消息后面给用户看）' } };
  return { gap, ...(support === 'none' ? { none: true as const } : {}) };
}

/** 接在她消息后面给用户看的 */
export const gapText = (gaps: readonly { gap: string; none?: true }[]) =>
  gaps.map((x) => (x.none ? `⚠️ 这条现在做不到，先没记进规矩：${x.gap}` : `⚠️ 这条现在只能做到一部分：${x.gap}`)).join('\n');
/** 记下了、但有一部分做不到：告诉她系统会说，别再写一遍 */
export const GAP_TOLD = '。做不到的那部分系统会接在你这一轮的消息后面，你的话里不用再写一遍';
