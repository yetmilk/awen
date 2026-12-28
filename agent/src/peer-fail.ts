// 借出去的一轮没跑成：额度、登录、网络这几类换成固定说法告诉对方（不带账号、路径），别的照旧只说没跑成。
// 2026-12-23 23:05、23:11 对方只看到“协作模型运行失败”，其实是出借方的 Claude 5 小时额度用完了。
import { codexNetFail } from './leadcodex';
import { PeerFail } from './peer-gemini';
import { quotaError } from './terminalquota';

const two = (n: number) => String(n).padStart(2, '0');
/** 恢复时间（出借方电脑的时区） */
export function resetClock(until?: number, now = Date.now()): string {
  const at = until && until < 1e12 ? until * 1000 : until;
  if (!at || at <= now) return '';
  const d = new Date(at);
  return `，预计 ${d.getMonth() + 1} 月 ${d.getDate()} 日 ${two(d.getHours())}:${two(d.getMinutes())} 恢复（对方电脑的时间）`;
}

/** Claude：AccountAttempt 认出来的额度 / 登录问题 */
export const claudeFail = (f: { reason: 'quota' | 'login'; until?: number }) => new PeerFail(f.reason === 'quota'
  ? `对方的 Claude 额度或请求频率到上限了${resetClock(f.until)}。可以先换个型号接着跑`
  : '对方电脑的 Claude 登录失效了，要对方重新登录。可以先换个型号接着跑');

/** Codex：runLeadCodex 报的错；认不出来的原样留给日志 */
export function codexFail(error = ''): Error {
  if (codexNetFail(error) || /^连不上 OpenAI/.test(error)) return new PeerFail('对方电脑现在连不上 OpenAI，稍后再试，或换个型号接着跑');
  if (/^Codex 登录失效/.test(error)) return new PeerFail('对方电脑的 Codex 登录失效了，要对方重新登录。可以先换个型号接着跑');
  if (quotaError(error)) return new PeerFail('对方的 Codex 额度到上限了，等恢复后再试，或换个型号接着跑');
  return Error('Codex 未完成：' + error);
}
