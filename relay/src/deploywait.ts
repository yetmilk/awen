// 等上线的事项：常规改动合进 main 后等统一的上线时间（deploy/deploy.sh 的班次，见 deploy/DEPLOY.md）。
// 执行 AI 用 report_status 的 waiting 声明「等上线 <提交> 最晚 <时间>」（deploy.sh 排上队时会给出原话），然后结束这一轮；
// 这期间不叫醒它、也不叫 Awen 巡查，不耗额度。提交上线了叫醒它做线上核对；过了最晚时间还没上线，只叫醒一件去查，别的接着等。
// 哪些提交已经上线：部署时带上来的 COMMITS（线上这个版本包含的提交，一行一个）。
import fs from 'node:fs';
import path from 'node:path';

export interface DeployWait { commit: string; by?: number }

/** 认「等上线 <提交> 最晚 <ISO 时间>」；最晚时间可以没有 */
export function deployWaitOf(reason: string | undefined): DeployWait | undefined {
  const m = /等上线\s*[：:]?\s*([0-9a-f]{7,40})\b/.exec(reason ?? '');
  if (!m) return undefined;
  const by = Date.parse(/最晚\s*(\d{4}-\d\d-\d\dT[\d:]+(?:Z|[+-]\d\d:?\d\d))/.exec(reason!)?.[1] ?? '');
  return { commit: m[1], ...(Number.isFinite(by) ? { by } : {}) };
}

/** 线上版本包含的提交；没有这份清单（别人自己搭的、老部署）就是空的，不起作用 */
export function loadLiveCommits(relayDir: string): string[] {
  try {
    return fs.readFileSync(process.env.ERRAND_COMMITS_FILE || path.join(relayDir, 'COMMITS'), 'utf8').split('\n').filter((l) => /^[0-9a-f]{40}$/.test(l));
  } catch {
    return [];
  }
}
export const isLive = (live: readonly string[], commit: string) => live.some((c) => c.startsWith(commit));

/** 过了最晚时间的，隔这么久才再叫下一件去查 */
export const OVERDUE_GAP_MS = 2 * 3600_000;

export type DeployStep = { act: 'hold' } | { act: 'live' | 'overdue'; text: string };
/** 等上线的这一件现在怎么办。lastOverdue：上次为“过点没上线”叫醒过谁的时间 */
export function deployWaitStep(w: DeployWait, live: readonly string[], version: string | undefined, now: number, lastOverdue: number): DeployStep {
  const c = w.commit.slice(0, 12);
  if (isLive(live, w.commit)) {
    return { act: 'live', text: `系统：你等的提交 ${c} 已经上线了${version ? `（线上版本 ${version}）` : ''}。现在接着做线上核对，通过就交结果。` };
  }
  if (w.by && now > w.by && now - lastOverdue >= OVERDUE_GAP_MS) {
    return { act: 'overdue', text: `系统：过了约好的上线时间，提交 ${c} 还没上线。查一下这一班为什么没上成（deploy/deploy.sh --status，日志在 ~/.errand/deploy/log），能处理的处理掉；处理不了就说明卡在哪。别的等上线的事项没有叫醒。` };
  }
  return { act: 'hold' };
}
