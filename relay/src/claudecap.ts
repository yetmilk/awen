// Claude 并发上限：同一个 Claude 账号同时在跑的执行会话（含只读快速查询、别人借用你的型号跑的协作轮）最多几个。server.ts 只接线。
// - 只管 Claude；Codex、Gemini 不受限。Awen 自己的聊天、通话、后台判断不是执行会话，不算也不拦。
// - 按账号算：几台电脑登录同一个账号的合在一起；认不出是哪个账号的，按最保守算（算进每个账号）。
// - 只算正在跑的（含已经发给电脑、马上开始的）；在等条件、停靠、暂停的不占。停靠的会话被自己的后台任务唤醒时不经过服务器，
//   拦不住，但醒来就占名额：降到上限以下之前不会再开别的。
// - 满了：新开的先换到别家同档型号（quotaswitch.ts 的挑法）；没得换、已经在 Claude 上做过、点名用 Claude 的排队，空出来自动开始。
import type { ClaudeAccountsInfo, SessionMeta } from '../../shared/protocol';

export const CLAUDE_CAP = { max: 50, tickMs: Number(process.env.CLAUDE_CAP_TICK_MS) || 30_000 };

/** 设置里的值：1–50 的整数；别的（0、空）= 不限 */
export function cleanClaudeMax(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= CLAUDE_CAP.max ? n : undefined;
}

export const capReason = (n: number) => `Claude 同时在跑的已到上限（${n} 个），有空位自动开始`;

/** 这台电脑下一轮会用哪个 Claude 账号（和电脑端 accounts.ts 的挑法一致）：固定的；上次用的还在轮换里就接着用；再是当前的、轮换里的下一个 */
export function plannedAccount(ca: ClaudeAccountsInfo | undefined, o: { fixed?: string; previous?: string; model?: string } = {}, now = Date.now()): string | undefined {
  if (o.fixed || !ca) return o.fixed;
  const rotation = ca.rotation ?? [ca.active];
  const usable = (id: string) => {
    const p = ca.profiles.find((x) => x.id === id);
    return !!p && (!p.auth || p.auth === 'signed_in') && Math.max(p.limitedUntil ?? 0, p.limitedModels?.[o.model ?? 'default'] ?? 0) <= now;
  };
  return [...(o.previous && rotation.includes(o.previous) ? [o.previous] : []), ca.active, ...rotation].find(usable) ?? ca.active;
}

/** 账号的统一编号：几台电脑上登录的是同一个就一样；没报登录身份 = 不知道（undefined） */
export function accountKey(ca: ClaudeAccountsInfo | undefined, profile: string | undefined): string | undefined {
  return ca?.profiles.find((p) => p.id === profile)?.identity?.trim().toLowerCase() || undefined;
}

export interface CapDeps {
  limit(acc: string): number | undefined;
  sessions(acc: string): SessionMeta[];
  /** 占着名额：在跑 / 已发给电脑，而且是 Claude */
  holds(s: SessionMeta): boolean;
  /** 占着名额的那个会话用的账号 */
  using(s: SessionMeta): string | undefined;
  /** 这个会话要开始的话用哪个账号 */
  target(s: SessionMeta): string | undefined;
  /** 别人借这个账号的型号正在跑的协作轮，各用哪个账号 */
  lent(acc: string): (string | undefined)[];
  /** 排着的这个会话，除了名额以外都就绪了 */
  ready(s: SessionMeta): boolean;
  /** 试着开始排着的这个（会再过一遍 blocked） */
  start(s: SessionMeta): void;
}

const same = (a: string | undefined, b: string | undefined) => !a || !b || a === b;

export class ClaudeCap {
  /** 这一次放行里试过、因为别的原因没开起来的：不挡后面的 */
  private skip = new Set<string>();
  private kicking = new Set<string>();
  private soonAt = new Set<string>();

  constructor(private d: CapDeps) {}

  used(s: SessionMeta): number {
    return this.usedBy(s.accountId!, this.d.target(s), s.id);
  }

  /** 这个账号现在占着几个名额 */
  usedBy(acc: string, key: string | undefined, except?: string): number {
    return this.d.sessions(acc).filter((x) => x.id !== except && this.d.holds(x) && same(this.d.using(x), key)).length +
      this.d.lent(acc).filter((k) => same(k, key)).length;
  }

  /** 已经占满了（不看谁排在前面） */
  full(s: SessionMeta): number | undefined {
    const n = this.d.limit(s.accountId!);
    return n && this.used(s) >= n ? n : undefined;
  }

  /** 排队的先后：用户亲自发话的在前，再按先来后到 */
  waiters(acc: string): SessionMeta[] {
    return this.d.sessions(acc).filter((s) => s.resWait?.cap && this.d.ready(s))
      .sort((a, b) => Number(!!b.resWait!.user) - Number(!!a.resWait!.user) || a.resWait!.since - b.resWait!.since);
  }

  /** 现在不能开始（满了，或空位该给排在前面的）：返回上限；能开始返回 undefined */
  blocked(s: SessionMeta, user: boolean): number | undefined {
    const acc = s.accountId!, n = this.d.limit(acc);
    if (!n) return undefined;
    const since = s.resWait?.cap ? s.resWait.since : Infinity;
    const key = this.d.target(s);
    const ahead = this.waiters(acc).filter((w) => w.id !== s.id && !this.skip.has(w.id) && same(this.d.target(w), key) &&
      (!!w.resWait!.user === user ? w.resWait!.since <= since : !!w.resWait!.user)).length;
    return this.used(s) + ahead >= n ? n : undefined;
  }

  /** 名额可能空出来了：按先后一个个试 */
  kick(acc: string) {
    if (this.kicking.has(acc)) return this.soon(acc);
    this.kicking.add(acc);
    try {
      for (const s of this.waiters(acc)) {
        if (!s.resWait?.cap) continue;
        this.d.start(s);
        if (!this.d.holds(s)) this.skip.add(s.id);
      }
    } finally {
      this.skip.clear();
      this.kicking.delete(acc);
    }
  }

  /** 稍后再放行一次（同一轮事件里合并） */
  soon(acc: string) {
    if (this.soonAt.has(acc)) return;
    this.soonAt.add(acc);
    setImmediate(() => {
      this.soonAt.delete(acc);
      try { this.kick(acc); } catch (err) { console.warn('[claudecap] 放行失败', acc, err); }
    });
  }
}
