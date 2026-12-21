// 你在不在软件里：网页在前台时每分钟心跳一次（Awen 据此判断你在不在，见 server.ts 的 userOnline）。
// 以前的秘书定时汇报已经去掉了，这里只留心跳。

/** 环境变量里的数（测试时调小） */
const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const REPORT = {
  /** 心跳多久没来算你不在了（网页在前台时每分钟一次） */
  onlineMs: num('SECRETARY_ONLINE_MS', 150_000),
};

// ---------- 你在不在软件里：网页心跳 ----------

/** 每个网页连接最近一次“页面在前台”的心跳；一个账号有任何一个连接在心跳有效期内就算在 */
export class Beats<K> {
  private m = new Map<K, { acc: string; at: number }>();
  beat(key: K, acc: string, now = Date.now()) {
    this.m.set(key, { acc, at: now });
  }
  drop(key: K) {
    this.m.delete(key);
  }
  online(acc: string, now = Date.now(), ms = REPORT.onlineMs): boolean {
    for (const b of this.m.values()) if (b.acc === acc && now - b.at <= ms) return true;
    return false;
  }
  /** 现在在线的账号 */
  accounts(now = Date.now(), ms = REPORT.onlineMs): string[] {
    const out = new Set<string>();
    for (const b of this.m.values()) if (now - b.at <= ms) out.add(b.acc);
    return [...out];
  }
}
