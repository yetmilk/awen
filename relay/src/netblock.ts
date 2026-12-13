// 电脑的网络被 Anthropic 拦了（HTTP 403 “the network this request came from isn't allowed”：地区不支持、VPN / 代理 / 机房出口）：
// 这台电脑上跑的秘书 / 负责 AI 每一轮都在几秒内失败，换账号、重试都没用。记下这台电脑，一段时间内挑电脑跑秘书 / 负责 AI 时避开它，
// 有别的电脑就换过去（2026-12-13 11:08：家里台式机连上后，按电脑 id 排序它排在 MacBook 前面，秘书和负责 AI 全被派过去，一直 403）。
// 只有它一台能跑时照旧用它（不让秘书 / 负责 AI 彻底没电脑可用）。纯逻辑（不碰网络和存储），server.ts 在选电脑和一轮结束时调用。

import { isNetBlocked } from '../../shared/netcheck';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const NETBLOCK = {
  /** 被拦后避开这台电脑多久；过了再试（网络可能已经修好）。这台电脑跑成功一轮也会马上解除 */
  avoidMs: num('NETBLOCK_AVOID_MS', 30 * 60_000),
};

/** Claude Code 报的错是不是“网络被拦”（不是额度、登录、模型出错）；判断在 shared/netcheck.ts，电脑端探测也用它 */
export { isNetBlocked };

/** 哪些电脑（按 Machine.key）最近被拦过 */
export class NetBlocks {
  private until = new Map<string, number>();
  constructor(private cfg: typeof NETBLOCK = NETBLOCK) {}

  /** 这一轮结束：网络被拦就记下（返回 true），成功了就解除 */
  note(key: string, r: { ok: boolean; error?: string }, now = Date.now()): boolean {
    if (r.ok) {
      this.until.delete(key);
      return false;
    }
    if (!isNetBlocked(r.error)) return false;
    this.until.set(key, now + this.cfg.avoidMs);
    return true;
  }

  blocked(key: string | undefined, now = Date.now()): boolean {
    if (!key) return false;
    const t = this.until.get(key);
    if (t == null) return false;
    if (t <= now) {
      this.until.delete(key);
      return false;
    }
    return true;
  }

  /** 候选电脑里去掉被拦的；全被拦了就原样返回（总得有台电脑跑） */
  prefer<T extends { key: string }>(list: T[], now = Date.now()): T[] {
    const ok = list.filter((m) => !this.blocked(m.key, now));
    return ok.length ? ok : list;
  }
}
