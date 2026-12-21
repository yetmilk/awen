import { repairOrder } from './delivery';
import { createHash } from 'node:crypto';
import type { TaskInfo, WorkLog } from '../../shared/protocol';

export type Fields = Record<string, unknown>;
export const line = (v: unknown, n = 180) => typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, n) : '';
export const digest = (...v: unknown[]) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32);
const norm = (v: string) => v.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
export const logOf = (t: TaskInfo): WorkLog => t.workLog ?? { actions: [] };
export function command(text: string) {
  const v = text.trim().replace(/的自动推进/, '').replace(/保留现场$/, '，保留现场').replace(/[，,]+/g, '，').replace(/[。！!，,\s]+$/g, '');
  if (/^(?:请|帮我)?(?:先|暂时)?(?:暂停|停下|停一下|别做了|别修了|停止推进|停止本事项|暂停推进|停工)(?:本事项|这个事项|一下|来)?(?:[，, ]+(?:我来|我让|保留现场|等我|交给别人).*)?$/.test(v.replace(/^你/, ''))) return 'pause';
  if (/^(?:请|现在)?(?:恢复(?:推进|执行|本事项|这个事项|工作)?|解除暂停|继续(?:执行|推进|工作|做|吧)?)$/.test(v)) return 'resume';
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
export function recordRoute(t: TaskInfo, seq: number, part: string, reason: string, from?: string): WorkLog {
  const w = logOf(t);
  return { ...w, routes: [...(w.routes ?? []), { seq, intent: part, reason, from }] };
}
export function canStart(t: TaskInfo, trigger: string) {
  if (t.pauseState || t.status === 'closed') return false;
  if (trigger === 'user') return true;
  return !t.awaiting && !t.confirm;
}
