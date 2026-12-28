// 讨论方案阶段（delivery.phase === 'plan' / TaskInfo.discussing）的进入、退出与状态判定。
// 纯函数模块，集中管理规则，server.ts 只做接线。
import type { TaskInfo } from '../../shared/protocol';
import { isImplement } from './draftgate';

/** 会话菜单【先讨论方案】与讨论条【开始实施】的固定文案（app.js 使用） */
export const DISCUSS_TEXT = '先讨论方案，先别动代码。';
export const PLAN_START_TEXT = '按这个方案开始实施';

/** 去掉引号/反引号里的引用片段，避免把规矩原文、功能名或举例误判成“本轮只要讨论/立刻开做” */
export function stripQuotes(text: string): string {
  return String(text ?? '')
    .replace(/“[^”\n]{0,200}”|「[^」\n]{0,200}」|『[^』\n]{0,200}』|"[^"\n]{0,200}"|`[^`\n]{0,200}`/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 当前事项是否处于讨论方案阶段 */
export function isDiscussingTask(t?: Pick<TaskInfo, 'workLog' | 'discussing'>): boolean {
  return t?.workLog?.delivery?.phase === 'plan' || !!t?.discussing;
}

const DISCUSS_META = /(?:先讨论方案|讨论方案|讨论态|独立事项深聊|先别动代码)(?:这个|那个|该|的)?(?:按钮|功能|逻辑|文案|边界|状态|机制|提示|开关|模式)/;
const DISCUSS_NEG = /(?:不用|不需要|别|不要)(?:再)?(?:先)?(?:讨论|聊方案|只讨论)/;
const DISCUSS_ASK = /^(?:怎么|什么|为什么|为何|如何|能否|是否).*[?？]$/;
const DISCUSS_INTENT = new RegExp(
  [
    '(?:先|只|仅)(?:单线)?(?:讨论|聊聊?)(?:一下)?(?:方案|思路|设计|可行性|方向)',
    '(?:只|仅)(?:讨论|聊|出方案|看方案|设计|分析不改|只读不改)',
    '先(?:出方案|看方案|给.{0,5}方案|单线(?:深)?聊|深聊|讨论一下|别动代码|不动代码|别动手|不动手|别改代码|不改代码|别做|不做|不要做|不动|别动)',
    '(?:不要动代码|别动代码|不动代码|不要改代码|别改代码|不改代码|未拍板前(?:不|别)(?:动手|改|动代码|做)|拍板前(?:不|别)(?:动手|改|动代码|做)|暂时不做|暂不执行|不要执行)',
    '(?:切进|进入|进|开(?:个|一个)?)(?:独立)?事项(?:先)?(?:单线)?(?:深聊|聊(?:聊)?方案|讨论)',
    '^先讨论(?:一下)?(?:[，,。！!\\s]|$)',
  ].join('|'),
);

/**
 * 判断用户亲口说的话是否明确要求进入「讨论方案 / 先不动手」阶段。
 * 只用于收窄到更保守的讨论态（不改代码、后台不自动推进）；忽略引号里的规矩或举例。
 */
export function wantsDiscussionStart(words: string): boolean {
  const raw = String(words ?? '').trim();
  if (!raw) return false;
  if (raw.startsWith(DISCUSS_TEXT)) return true;
  const s = stripQuotes(raw).replace(/^#?\d+[，, ]*/, '').trim();
  if (!s || DISCUSS_ASK.test(s) || DISCUSS_NEG.test(s) || DISCUSS_META.test(s)) return false;
  return DISCUSS_INTENT.test(s);
}

const PLAN_HOLD = /(?:先别|不要|先不|暂不|暂时不|暂缓|别急|等我|还没定|再聊|再讨论|再想想|不动代码|别动代码|不改代码|别改|先不动|只讨论|仅讨论|先看方案|先出方案)/;
const PLAN_HYPO = /(?:如果|假如|要是|假设|举例|模拟|比如)/;
const PLAN_QUESTION = /[?？]$|(?:吗|么|行不行|可以吗|好不好|好吗|行吗|可不可以|要不要|能不能)$/;
const PLAN_PREFIX =
  '(?:就?按(?:照)?(?:这个|该|上面|刚才的|确认的|原|这套|定好[的]?|你说的|第?[一二三四1234ABCD])?(?:方案|思路|设计|版|方向)?[一二三四1234ABCD]?|' +
  '就这[样么]办?|方案(?:确定|确认|定了|定稿|没问题|就这样)[了]?|定稿[了]?|拍板[了]?)';
const PLAN_CONFIRM = new RegExp(
  '^(?:(?:好[的啊]?|行|可以|没问题|嗯|ok|OK|收到)[，,、 ]*)?' +
  '(?:' +
  `(?:${PLAN_PREFIX}[，, ]*){1,2}` +
  '(?:你|直接|现在|可以|就|去|请|马上|立刻)*' +
  '(?:开做|开工|开干|开始(?:做|实施|实现|开发|改|动手)|动手(?:做|改|实施|实现)?|实施|实现|执行|落代码|落地|推进到终点|做|改|来)|' +
  '(?:你|直接|现在|可以|就|去|请|马上|立刻)*' +
  '(?:开做|开工|开干|开始(?:做|实施|实现|开发|改|动手)|动手(?:做|改|实施|实现)?|实施|实现|执行|落代码|落地|推进到终点|直接(?:做|改|修|实施|实现|上线|部署))' +
  ')' +
  '(?:吧|了|起来|下去)?(?:[，, ]*(?:并|然后|做完|改完)?(?:测试|验证|合入|合并|推送|上线|部署|到终点|提交).{0,20})?$',
);

/**
 * 判断用户在讨论方案阶段亲口说的话是否明确拍板开做（退出讨论态、按事项终点继续推进）。
 * 只认明确的拍板/开工指令，普通追问、附和（“好”“有道理”）或带条件/疑问的话不触发。
 */
export function wantsPlanStart(words: string): boolean {
  const raw = String(words ?? '').trim();
  if (!raw) return false;
  if (raw === PLAN_START_TEXT || isImplement(raw)) return true;
  const s = stripQuotes(raw).replace(/^#?\d+[，, ]*/, '').replace(/[。！!\s]+$/g, '').trim();
  if (!s) return false;
  if (PLAN_QUESTION.test(s) || PLAN_HOLD.test(s) || PLAN_HYPO.test(s) || wantsDiscussionStart(raw)) return false;
  return PLAN_CONFIRM.test(s);
}
