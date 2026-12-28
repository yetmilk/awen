// 电脑端自动更新的节奏（2026-12-24 用户定）：每台电脑每天最多自动更新一次，等手上没活再重启，不到点强制打断。
// 管理员自己选了“立即更新”的电脑不限次数（先更新、先踩坑）；用户点的更新也不算、不受限。
// 起因：12-24 频繁上线，成员的电脑跟着反复重启；没设过更新时机的老账号还按“立即重启”处理，直接打断在跑的活。
// 纯逻辑，接线在 server.ts 的 autoUpdateTick。
import type { AutoUpdateState } from './autoupdate';

/** 在线、该更新、却一直有活换不上，攒够这么久提醒一次（离线、当天已经更新过的时间不算） */
export const LONG_BUSY_MS = Number(process.env.AUTO_UPDATE_LONG_BUSY_MS) || 48 * 3600_000;

const day = (ts: number, tz: string) => new Date(ts).toLocaleDateString('en-CA', { timeZone: tz });

/** 今天（用户的时区）已经自动更新、重启过了 */
export const doneToday = (st: Pick<AutoUpdateState, 'restartedAt'>, now: number, tz: string) => !!st.restartedAt && day(st.restartedAt, tz) === day(now, tz);

/** 因为自动更新重启过了（换成了、退回了、外壳换了都算一次打断） */
export function noteRestarted(st: AutoUpdateState, at: number) {
  st.restartedAt = at;
  st.waitedMs = undefined;
}

/** 又等了一会儿。返回要不要存盘（每满一小时） */
export function noteWaited(st: AutoUpdateState, ms: number): boolean {
  const was = st.waitedMs ?? 0;
  st.waitedMs = was + ms;
  return Math.floor(st.waitedMs / 3600_000) !== Math.floor(was / 3600_000);
}

/** 等太久了：提醒一次，要不要现在更新由用户定。返回这次要不要新提醒 */
export function longBusy(st: AutoUpdateState, now: number): boolean {
  if ((st.waitedMs ?? 0) < LONG_BUSY_MS || st.notify) return false;
  st.notify = { key: 'longbusy', text: `新版本等了 ${Math.round(LONG_BUSY_MS / 3600_000)} 小时还没换上：这台电脑一直有活在跑，系统不会强行打断。方便时到设置里点「更新」，会等手上的活最多 30 分钟`, at: now };
  return true;
}
