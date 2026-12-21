// 秘书 / 负责 AI 安排的更新 / 重启电脑端默认“立即”：不等工人做完，在跑的工人被打断（电脑端报成“电脑端程序重启，任务已中断”），
// relay 在电脑重启回来后按“被打断后自动继续”让它们接着做（见 server.ts planAutoResume），续不上的告诉事项的负责 AI 接着派。
// 显式 whenIdle 才等空闲；自动更新的时机按账号设置（autowhen.ts），你在设置里点的“更新”按钮照旧等空闲。
// 这里放不依赖 server.ts 状态的小函数（方便测试）。
import type { AutoResume, UpdateStatus } from '../../shared/protocol';
import { type RestartWait, waitAlive } from './restartwait';

/** 原来在等空闲后重启，这次改成立即时，电脑状态上显示的话 */
export const ESCALATED_TEXT = '改成立即重启（在跑的工人会被打断，重启后自动接着做）';

/**
 * 原来在等空闲后更新 / 重启、这次改成立即时，结果里怎么说：如实说重启用的是哪份代码。
 * catchup：电脑端在等的是更新、而且会在重启前再拉一次最新代码（新版电脑端）；否则在等的是更新的话，用的是当初拉下来的代码，重启后可能还落后。
 */
export function escalatedText(name: string, kind: 'self_update' | 'restart_agent', catchup: boolean, waitingUpdate = true): string {
  if (catchup) return `${name} 原来在等空闲后更新，改成立即：重启前先再拉一次最新代码，拉好再重启（结果以电脑报的“代码已更新到 …”为准）`;
  if (!waitingUpdate || kind === 'restart_agent') return `${name} 原来在等空闲后重启，改成立即重启了`;
  return `${name} 原来在等空闲后更新，改成立即重启了：这台电脑端版本旧，重启用的是之前拉下来的代码，等待期间 main 有新提交的话重启后还会落后，要再更新一次`;
}

/** 卡片 / 标签里说什么时候重启 */
export function restartWhen(whenIdle: boolean): string {
  return whenIdle ? '等手上的活做完再重启' : '立即重启，在跑的工人会被打断、重启后自动接着做';
}

/**
 * 电脑已经在等空闲后重启，这次又要立即：要不要再发一次（带 now）让它不再等工人。
 * 在等的是重启、或者这次要的也是更新才行（在等的是“只重启”、这次要更新：照旧说明在等，重启完再更新）。
 */
export function shouldEscalate(kind: 'self_update' | 'restart_agent', update: UpdateStatus | undefined, wait: RestartWait | undefined, now: number): boolean {
  if (update?.phase !== 'waiting_idle' || now - update.at > 30 * 60_000) {
    // 电脑上报的状态旧了，只看 relay 记下的等待
    if (!waitAlive(wait, now) || update?.phase !== 'waiting_idle') return false;
  }
  const waitingFor = waitAlive(wait, now) ? wait.kind : 'self_update';
  return kind === 'restart_agent' || waitingFor === 'self_update';
}

/** restart：更新时已是最新也照样重启（电脑端有 update_restart、relay 要了）；没有的话已是最新时电脑端不会重启 */
type Started = { machineId: string; ok: boolean; already?: boolean; now?: boolean; restart?: boolean };

/** 已是最新时不会重启的（旧版电脑端）：提示里说清楚，别让人以为一定会重启 */
export const NO_RESTART_IF_LATEST = '已是最新的话这台电脑端版本旧，不会重启，要新进程生效改用重启';

/** 开始了的电脑，分“立即”和“等空闲”（更新还分已是最新时重不重启）各说一句 */
export function startedTexts(results: Started[], name: (id: string) => string, kind: 'self_update' | 'restart_agent', wantNow: boolean): string[] {
  const started = results.filter((x) => x.ok && !x.already);
  const group = (now: boolean, restart: boolean) => started.filter((x) => !!x.now === now && (kind !== 'self_update' || !!x.restart === restart)).map((x) => name(x.machineId));
  const when = (now: boolean) => (now ? '立即重启，在跑的工人会被打断，重启后自动接着做' : `等手上的活做完再重启${wantNow ? '：这台电脑端版本旧，不支持立即重启' : ''}`);
  const line = (ids: string[], text: string) => (ids.length ? `${ids.join('、')} ${text}` : '');
  if (kind === 'restart_agent') return [line(group(true, false), `开始重启了（${when(true)}）`), line(group(false, false), `开始重启了（${when(false)}）`)].filter(Boolean);
  return [true, false]
    .flatMap((now) => [
      line(group(now, true), `开始更新了（有新版本先更新，已是最新也照样重启；${when(now)}）`),
      line(group(now, false), `开始更新了（有新版本就更新完${when(now)}；${NO_RESTART_IF_LATEST}）`),
    ])
    .filter(Boolean);
}

/** 更新不用重启就结束了（电脑端报“已经是最新”，进程没换）：说清楚没有重启 */
export function noRestartText(text: string): string {
  return /没有重启/.test(text) ? text : `${text || '已经是最新'}，电脑端没有重启（进程没换）`;
}

/** 求助的事项等的电脑都结束了：告诉它的负责 AI 的话（有没重启的要说清楚，提醒改用 restart_agent） */
export function helpSettledMessage(label: string, done: string[], allOk: boolean): string {
  const head = `${label}：${done.join('；')}。`;
  if (!allOk) return `${head}没有全部做成，看看怎么处理（需要用户做什么就 say(awaitUser) 告诉用户）`;
  if (done.some((x) => /没有重启/.test(x))) return `${head}代码已是最新，但上面写着“没有重启”的电脑端进程没换：要新进程生效就用 restart_agent（带 forTaskId）重启它，再接着做`;
  return `${head}电脑端已经是新的了，接着做（需要的话让工人或 check_commit 核对）`;
}

/**
 * 工人被电脑端重启打断后怎么告诉负责 AI：会自动续上的只记一句；续不上的（自动继续次数用完 / 取消了 / 还没有 Claude 会话，
 * 发“继续”会变成一个没有上下文的新会话）叫它接着派。
 */
export function restartNotePlan(meta: { claudeSessionId?: string }, ar: AutoResume | undefined): { resume: true } | { resume: false; why: string } {
  if (!meta.claudeSessionId) return { resume: false, why: '它这一轮还没真正开始（没有 Claude 会话可以接着），' };
  if (!ar) return { resume: false, why: '' };
  if (ar.off === 'exhausted') return { resume: false, why: `已经连续被打断 ${ar.total ?? ar.attempt} 次、自动继续的次数用完了，` };
  if (ar.off === 'cancelled') return { resume: false, why: '用户取消过自动继续，' };
  return { resume: true };
}
