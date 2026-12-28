// 电脑端“等空闲后重启”的等待：relay 发了 self_update / restart_agent 之后记在电脑上（保存到 machines.json，relay 重启也不丢），
// 直到确认进程真的换了（或者明确失败）才结束。只是重新连上（网络断了又连、relay 重启）不算重启。
//
// 怎么确认进程换了：
// - 新版电脑端 hello 里带 bootAt（进程启动时间）：和发请求时记下的不一样就是换了；发请求时是没有 bootAt 的旧版、现在有了，也是换了。
// - 旧版电脑端（没有 bootAt，例如 0c14cdd / ab882b1）：只认它退出前发的 update_status restarting / installing（之后又回到 waiting_idle 就取消）。
//   relay 正好错过了这条（那时 relay 在重启）的话确认不了，会一直等到过期。
import type { UpdatePhase } from '../../shared/protocol';

export interface RestartWait {
  since: number;
  kind: 'self_update' | 'restart_agent';
  /** 发请求时电脑端进程的启动时间（旧版没有） */
  boot?: number;
  /** 收到了 restarting / installing：马上要退出了 */
  exiting?: boolean;
  /** 系统自动更新在等：只等手上没活，不到点强制重启；用户再点更新 / 重启就不算了 */
  hold?: boolean;
}

/** 等这么久还没确认，就当过期（可以重新发请求；在等的事项照 24 小时求助过期处理） */
export const RESTART_WAIT_MAX_MS = 24 * 3600_000;

/** 旧版电脑端已经在更新 / 等重启时，再收到请求会回的“失败”：其实是在等，不算失败 */
export const ALREADY_RE = /已经在更新|正在更新|更新完会自动重启/;

export const waitAlive = (w: RestartWait | undefined, now: number): w is RestartWait => !!w && ((!!w.hold && !w.exiting) || now - w.since < RESTART_WAIT_MAX_MS);

/** 电脑重新连上（hello）：进程是不是真的换了 */
export function restartedOnHello(w: RestartWait, bootAt: number | undefined): boolean {
  if (typeof bootAt === 'number' && Number.isFinite(bootAt)) return w.boot == null || bootAt !== w.boot;
  return !!w.exiting;
}

/**
 * 等重启时收到 update_status：
 * exiting 要退出了 / waiting 还在等（取消“要退出”）/ already 其实是在等（旧版的重复请求报错）/
 * done 不用重启就结束了（一键更新发现已经是最新）/ failed 失败 / manual 要手动重启 / ignore 和这次等待无关
 */
export function updateStatusEffect(w: RestartWait, phase: UpdatePhase, text: string): 'exiting' | 'waiting' | 'already' | 'done' | 'failed' | 'manual' | 'ignore' {
  if (phase === 'restarting' || phase === 'installing') return 'exiting';
  if (phase === 'waiting_idle' || phase === 'fetching' || phase === 'merging') return 'waiting';
  if (phase === 'failed') return ALREADY_RE.test(text) ? 'already' : 'failed';
  if (phase === 'manual_restart') return 'manual';
  if (phase === 'done') return w.kind === 'self_update' ? 'done' : 'ignore';
  return 'ignore';
}
