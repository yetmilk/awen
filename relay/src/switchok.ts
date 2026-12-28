// 用户是不是亲口放行了“切分支”（执行 AI 在自己工作树以外的目录切分支会被电脑端拦下，见 agent/src/switchok.ts）。
// 只看用户本人的话 / 点的按钮；放行的是哪个目录、哪个分支由电脑端按被拦的那一次认，这里认错了、没有被拦的也放不出东西。
import type { MessageSource } from '../../shared/protocol';
import { splitQuoted } from '../../shared/quote';

/** 直接发给执行会话的、用户本人的话（打字、待你处理的按钮、聊天里的按钮） */
export const isOwnReply = (source?: MessageSource) => !source || source === 'user' || source === 'ask-answer' || source === 'supervisor-button';

const CARD_RE = /^（待你处理）「(.*)」(?:：(.*)|过期了.*)$/;
/** 说的是切分支这件事 */
const TOPIC_RE = /(?<!一)切[^，,。；;？?\n]{0,30}(?:分支|\bmain\b|\bmaster\b|主目录)|(?:主目录|分支)[^，,。；;？?\n]{0,16}(?<!一)切|换分支|git\b.{0,80}\b(?:switch|checkout)\b/i;
/** 有这些就不算放行，不管在哪一句 */
const HARD_NO_RE = /算了|取消|拒绝|自己|我来|我去|先别|等|之前|以前|[？?]|吗/;
/** 否定 / 有条件：在说切不切这件事、或者还没说放行就先说了，才不算（“放行，不过不要动别的文件”照样是放行） */
const NO_RE = /不(?!用再?(?:问|确认))|(?<!特)别(?!的)|没有|禁止|必须|谁|怎么|为什么|为啥|如果|要是|除非|先(?!切|放行)/;
const ABOUT_RE = /切|放行|允许|同意|分支/;
const YES_RE = /放行|允许|准许|批准|同意|(?:让|叫|由)[^，,。\n]{0,12}切|(?:可以|直接|你来?|帮我|就)切|^先?切(?:回|到|换)/;
const WEAK_YES_RE = /^(?:可以[的啊吧]?|好[的啊吧]?|行[的啊吧]?|ok|okay|没问题|确认|确定|是的?|嗯|切吧?)$/i;

/** 这句话是不是答应：strong 明说了放行 / 让切；weak 只是“可以”“好” */
function verdict(say: string): 'strong' | 'weak' | undefined {
  if (HARD_NO_RE.test(say)) return undefined;
  let r: 'strong' | 'weak' | undefined;
  for (const raw of say.split(/[，,。；;！!]/)) {
    const c = raw.trim();
    if (!c) continue;
    if (WEAK_YES_RE.test(c)) r ??= 'weak';
    else if (NO_RE.test(c)) { if (!r || c.length <= 3 || ABOUT_RE.test(c)) return undefined; }
    else if (YES_RE.test(c)) r = 'strong';
  }
  return r;
}

/** 放行了就返回交给电脑端的话（带卡片标题 / 在等的问题），没有返回 undefined。question：会话正在等用户定的那个问题 */
export function switchApproval(text: string, question?: string): string | undefined {
  const body = splitQuoted(String(text ?? '')).body.split('\n\n📎 附件：')[0];
  let ok: string | undefined;
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const card = CARD_RE.exec(line);
    const q = card ? card[1] : question ?? '';
    const say = card ? (card[2] ?? '').trim() : line;
    if (!say) continue;
    const v = verdict(say);
    if (!v && (HARD_NO_RE.test(say) || NO_RE.test(say)) && ABOUT_RE.test(say)) return undefined; // 多条消息里有一条说了不行
    // 光说“可以”：问的得是一件事（不是“你切还是我切”），而且问的就是放不放行
    if (!v || (v === 'weak' && !(/放行|允许|同意/.test(q) && !/还是/.test(q)))) continue;
    if (TOPIC_RE.test(say) || TOPIC_RE.test(q) || (!q && /^放行[^，,]{0,8}$/.test(say))) ok = q ? `${q}\n${say}` : say;
  }
  return ok?.slice(0, 2000);
}
