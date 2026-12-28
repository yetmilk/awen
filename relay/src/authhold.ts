// 电脑上的 Claude 没登录 / 登录失效：这台电脑上跑的秘书 / 负责 AI 每一轮都在几秒内失败（“登录已失效或无法使用”），重试没用。
// 挑电脑跑秘书 / 负责 AI 时避开它，有别的电脑就换过去（2026-12-15 15:06：新装的 Mac mini 还没登录 Claude，
// 按电脑 id 排序 mac-mini 排在 macbook-pro 前面，秘书和负责 AI 全被派过去，一直报登录失效）。
// 两种情况都算：电脑端报上来的账号状态全都不能用（usage 消息里的 claudeAccounts），或者刚有一轮（Claude 跑的）因为登录失效失败。
// 只有它一台能跑时照旧用它（不让秘书 / 负责 AI 彻底没电脑可用）。纯逻辑（不碰网络和存储），server.ts 在选电脑和一轮结束时调用。

import type { ClaudeAccountsInfo } from '../../shared/protocol';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const AUTHHOLD = {
  /** 一轮因登录失效失败后避开这台电脑多久；过了再试。跑成功一轮、或电脑报上来的账号状态变了（重新登录过）也马上解除 */
  avoidMs: num('AUTHHOLD_AVOID_MS', 30 * 60_000),
};

/** 电脑端（agent/src/accounts.ts）在 Claude 账号登录失效时报的错。“当前没有可用的 Claude 账号”不算：额度用完也报它；账号全没登录的看 claudeAccounts */
const AUTH_FAIL = /登录已失效或无法使用|登录失效|not logged in|please run \/login|authentication_failed|authentication_error|invalid api key|oauth.*expired|token.*expired|unauthorized|\b401\b/i;

export function isAuthFail(error: string | undefined): boolean {
  return !!error && AUTH_FAIL.test(error);
}

/** 电脑报上来的 Claude 账号全都不能用（都查过、都不是已登录）。没报 / 没查过的当作能用 */
export function claudeLoggedOut(info: ClaudeAccountsInfo | undefined): boolean {
  const ps = info?.profiles ?? [];
  return ps.length > 0 && ps.every((p) => !!p.auth && p.auth !== 'signed_in');
}

const sig = (info: ClaudeAccountsInfo | undefined) => JSON.stringify((info?.profiles ?? []).map((p) => [p.id, p.auth ?? '', p.loginOkAt ?? 0, p.switchedAt ?? 0]));

type AuthM = { key: string; claudeAccounts?: ClaudeAccountsInfo };

/** 哪些电脑（按 Machine.key）的 Claude 登录不能用 */
export class AuthHolds {
  private holds = new Map<string, { until: number; sig: string }>();
  private oks = new Map<string, number>();
  constructor(private cfg: typeof AUTHHOLD = AUTHHOLD) {}

  /** 这一轮结束：登录失效就记下（返回 true），成功了就解除 */
  note(m: AuthM, r: { ok: boolean; error?: string }, now = Date.now()): boolean {
    if (r.ok) {
      this.oks.set(m.key, now);
      this.holds.delete(m.key);
      return false;
    }
    if (!isAuthFail(r.error)) return false;
    this.holds.set(m.key, { until: now + this.cfg.avoidMs, sig: sig(m.claudeAccounts) });
    return true;
  }

  /** 这台电脑现在不该跑秘书 / 负责 AI：账号全不能用，或者刚因登录失效失败过（之后账号状态没变） */
  blocked(m: AuthM | undefined, now = Date.now()): boolean {
    if (!m) return false;
    return claudeLoggedOut(m.claudeAccounts) || this.failed(m, now);
  }

  /** 最近一轮 Claude 跑成功的时间（relay 重启后没有） */
  okAt(m: AuthM): number | undefined {
    return this.oks.get(m.key);
  }

  /** 刚有一轮因登录失效失败过（之后账号状态没变）。和“从没登录过”分开：自动换模型只认这种 */
  failed(m: AuthM, now = Date.now()): boolean {
    const h = this.holds.get(m.key);
    if (!h) return false;
    if (h.until <= now || h.sig !== sig(m.claudeAccounts)) {
      this.holds.delete(m.key);
      return false;
    }
    return true;
  }

  /** 候选电脑里去掉登录不能用的；全不能用就原样返回（总得有台电脑跑） */
  prefer<T extends AuthM>(list: T[], now = Date.now()): T[] {
    const ok = list.filter((m) => !this.blocked(m, now));
    return ok.length ? ok : list;
  }
}
