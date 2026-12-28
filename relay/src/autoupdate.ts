// 电脑端落后于 origin/main 时自动更新（不再推“更新电脑端 · 某电脑，落后 N 个提交，点卡片去更新”）：
// relay 定期看每台电脑，落后了就替你发一键更新（self_update）。电脑端自己拉代码（git merge --ff-only）、
// 按账号设置的时机（autowhen.ts：立即 / 等空闲 / 不自动更新，Awen 用 set_auto_update 改）退出，由 launchd / start.ps1 拉起新版本（见 agent/src/selfupdate.ts）。
//
// 成功：静默，只在电脑卡片（update 状态）和 relay 日志里留痕。
// 失败（不受 launchd / start.ps1 管不能自己重启、电脑端太旧、拉代码冲突 / 有没提交的改动、重启后没连上、重启后版本没变）：
// 退避重试、同一个目标版本限次；要你处理时在秘书聊天里提醒一次（同一种失败只提醒一次，成功后清掉）。
//
// 这里只有纯逻辑（状态 + 决定），接线在 server.ts。状态记在电脑上（machines.json），relay 重启（部署）后接着用。

/** 失败后多久再试（按这个目标版本失败的次数） */
export const AUTO_BACKOFF_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 3600_000];
/** 要你处理的失败（改动没提交、分叉了……）：隔这么久悄悄再试一次（你可能已经处理好了），不再提醒 */
export const AUTO_PERMANENT_RETRY_MS = 6 * 3600_000;
/** 同一个目标版本最多试几次（之后等 main 有新提交再试） */
export const AUTO_MAX_ATTEMPTS = 5;
/** 能重试的失败连续这么多次才提醒你 */
export const AUTO_NOTIFY_AFTER = 3;
/** 说了“马上重启”之后这么久还没以新进程连上：算重启后没上线 */
export const AUTO_RESTART_TIMEOUT_MS = 10 * 60_000;

export interface AutoFail {
  /** 失败的种类（同一种只提醒一次） */
  code: string;
  text: string;
  at: number;
  /** 要你处理才会好（重试也没用） */
  permanent: boolean;
}

export interface AutoUpdateState {
  /** 最近一次尝试要更新到的 origin/main */
  target?: string;
  /** 对这个目标版本失败了几次 */
  attempts: number;
  /** 下次可以再试的时间 */
  nextAt?: number;
  /** 正在进行的自动更新：发出时的目标、电脑原来的提交；exitingAt：电脑说马上重启的时间 */
  inflight?: { target: string; from?: string; at: number; exitingAt?: number };
  /** 最近一次失败 */
  fail?: AutoFail;
  /** 要提醒你的失败（key 一样的只提醒一次；成功后清掉） */
  notify?: { key: string; text: string; at: number };
  /** 最近一次自动发起更新的时间（立即重启的两次之间至少隔一段，见 autowhen.ts） */
  lastAt?: number;
  /** 最近一次因为自动更新重启的时间（每天最多一次，见 updatepace.ts） */
  restartedAt?: number;
  /** 在线、该更新、却一直有活换不上，累计了多久（updatepace.ts） */
  waitedMs?: number;
}

export const newAutoState = (): AutoUpdateState => ({ attempts: 0 });

/** 判断要不要自动更新时看的电脑情况 */
export interface AutoMachineView {
  online: boolean;
  /** 比最新的 origin/main 落后 */
  outdated: boolean;
  /** 最新的 origin/main（这个账号的电脑看到的） */
  latest?: string;
  /** 电脑现在的提交 */
  commit?: string;
  /** 电脑端会一键更新（features 有 self_update） */
  selfUpdate: boolean;
  managed?: 'launchd' | 'windows' | 'windows-old' | 'manual' | 'app';
  /** 正在更新 / 等空闲后重启（不管是谁发起的） */
  busy: boolean;
}

/** 发之前就知道做不成的（不发请求，直接要你处理） */
const PRECHECK_CODES = new Set(['manual', 'old']);

export type AutoDecision = { act: 'none' } | { act: 'start' } | { act: 'blocked'; code: string; text: string };

/** 这次看要不要自动更新（会顺带更新状态：目标版本变了重新计数、前置条件好了清掉对应的失败） */
export function autoDecide(st: AutoUpdateState, m: AutoMachineView, now: number): AutoDecision {
  if (st.inflight || m.busy || !m.online || !m.outdated || !m.latest) return { act: 'none' };
  if (!m.selfUpdate) return { act: 'blocked', code: 'old', text: '电脑端的 Awen 太旧，不会自己更新：要手动更新一次（git pull 后重启 agent），之后就能自动更新了' };
  if (m.managed === 'manual' || !m.managed)
    return { act: 'blocked', code: 'manual', text: '这台电脑的 agent 是手动启动的（不受 launchd / start.ps1 管），退出后不会自己起来，没法自动重启：手动 git pull 后重启 agent，或者改成用 launchd / start.ps1 启动' };
  // 前置条件好了（换成 launchd 启动、更新了电脑端）：之前那条“做不成”不算了
  if (st.fail && PRECHECK_CODES.has(st.fail.code)) {
    st.fail = undefined;
    if (st.notify && PRECHECK_CODES.has(st.notify.key)) st.notify = undefined;
  }
  // main 有了新提交：重新计数（要你处理的失败照样按退避，免得每次部署都试一遍）
  if (st.target !== m.latest) {
    st.target = m.latest;
    st.attempts = 0;
    if (!st.fail?.permanent) st.nextAt = undefined;
  }
  if (st.attempts >= AUTO_MAX_ATTEMPTS) return { act: 'none' };
  if (st.nextAt && now < st.nextAt) return { act: 'none' };
  return { act: 'start' };
}

/** 发出自动更新了 */
export function autoStarted(st: AutoUpdateState, target: string, from: string | undefined, now: number) {
  st.target = target;
  st.lastAt = now;
  st.inflight = { target, ...(from ? { from } : {}), at: now };
}

/** 发前就知道做不成：记下、提醒一次（不算尝试次数） */
export function autoBlocked(st: AutoUpdateState, code: string, text: string, now: number) {
  if (st.fail?.code === code && st.notify?.key === code) return false;
  st.fail = { code, text, at: now, permanent: true };
  st.notify = { key: code, text, at: now };
  return true;
}

/** 电脑端（或发请求时）报的失败原因：哪一种、要不要你处理 */
export function classifyFailure(text: string, phase?: 'failed' | 'manual_restart'): { code: string; permanent: boolean } {
  if (phase === 'manual_restart' || /手动启动/.test(text)) return { code: 'manual', permanent: true };
  if (/太旧，不会自己更新|不在 git 仓库/.test(text)) return { code: 'old', permanent: true };
  if (/没提交的改动/.test(text)) return { code: 'dirty', permanent: true };
  if (/没推送的提交|分叉|merge --ff-only|不能快进/.test(text)) return { code: 'conflict', permanent: true };
  if (/不在 \S+ 上|游离的 HEAD/.test(text)) return { code: 'branch', permanent: true };
  if (/start\.ps1 是旧版/.test(text)) return { code: 'winold', permanent: true };
  if (/npm ci 失败/.test(text)) return { code: 'npm', permanent: false };
  if (/起不来|退回/.test(text)) return { code: 'crash', permanent: false };
  return { code: 'error', permanent: false };
}

/**
 * 这次自动更新失败了：记次数、算下次什么时候再试；要你处理的、或者重试了几次还不行的，提醒一次。
 * 返回这次要不要新提醒你（key 和上次提醒的一样就不再提醒）。
 */
export function autoFailed(st: AutoUpdateState, code: string, text: string, permanent: boolean, now: number): boolean {
  const target = st.inflight?.target ?? st.target;
  st.inflight = undefined;
  st.attempts += 1;
  st.fail = { code, text, at: now, permanent };
  st.nextAt = now + (permanent ? AUTO_PERMANENT_RETRY_MS : AUTO_BACKOFF_MS[Math.min(st.attempts - 1, AUTO_BACKOFF_MS.length - 1)]);
  if (!permanent && st.attempts < AUTO_NOTIFY_AFTER && st.attempts < AUTO_MAX_ATTEMPTS) return false;
  // 要你处理的按种类提醒一次（换了目标版本也不再提醒）；能重试的按目标版本提醒一次
  const key = permanent ? code : `retry:${target ?? ''}`;
  if (st.notify?.key === key) return false;
  st.notify = { key, text: permanent ? text : `自动更新试了 ${st.attempts} 次都没成：${text}`, at: now };
  return true;
}

/** 更新成功（以新版本连上了 / 已经不落后了）：清掉失败和提醒 */
export function autoSucceeded(st: AutoUpdateState) {
  st.inflight = undefined;
  st.attempts = 0;
  st.nextAt = undefined;
  st.fail = undefined;
  st.notify = undefined;
}

/** 电脑说马上重启了：开始算“重启后没上线”的超时 */
export function autoExiting(st: AutoUpdateState, now: number) {
  if (st.inflight && !st.inflight.exitingAt) st.inflight.exitingAt = now;
}

/** 电脑以新进程连上了：版本没变就算失败（返回失败原因），否则成功（返回 undefined） */
export function autoRestartedResult(st: AutoUpdateState, commit: string | undefined): string | undefined {
  const f = st.inflight;
  if (!f) return undefined;
  if (f.from && commit && commit === f.from) return `重启后版本没变（还是 ${f.from.slice(0, 7)}），仍然落后：可能新版本在这台电脑上起不来、被退回了，看看电脑端日志`;
  return undefined;
}

/** 说了马上重启，过了很久还没以新进程连上 */
export function autoRestartTimedOut(st: AutoUpdateState, now: number): boolean {
  const e = st.inflight?.exitingAt;
  return !!e && now - e > AUTO_RESTART_TIMEOUT_MS;
}
