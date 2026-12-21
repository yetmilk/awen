// 收件箱的外部接入令牌（设置 › 外部接入，方案见 docs/proposals/inbox/README.md）：
// 每个来源一个（飞书工单群、每日构建脚本……），能单独吊销，和 90 天的登录令牌完全分开——拿着它只能往收件箱投东西。
// 明文只在建好时给一次，存的是 sha256。限流：每个令牌每分钟 perMinute 条、每天 perDay 条。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { InboxTokenView } from '../../shared/inbox';

export const TOKENS = { perMinute: 30, perDay: 500, perAccount: 20, prefix: 'awi_' };

interface Tok {
  id: string;
  acc: string;
  name: string;
  hash: string;
  createdAt: number;
  lastAt?: number;
  count: number;
  revokedAt?: number;
  minute?: { t: number; n: number };
  day?: { d: string; n: number };
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export class InboxTokens {
  private toks: Tok[] = [];
  private dirty?: NodeJS.Timeout;
  constructor(private file: string | null) {
    if (file) {
      try {
        const j = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (Array.isArray(j.tokens)) this.toks = j.tokens;
      } catch {}
    }
  }
  private save(now = true) {
    if (!this.file) return;
    const write = () => {
      this.dirty = undefined;
      try {
        fs.mkdirSync(path.dirname(this.file!), { recursive: true });
        fs.writeFileSync(this.file + '.tmp', JSON.stringify({ tokens: this.toks }));
        fs.renameSync(this.file + '.tmp', this.file!);
      } catch (err) {
        console.warn('[inboxtokens] 存盘失败', err);
      }
    };
    if (now) {
      if (this.dirty) clearTimeout(this.dirty);
      return write();
    }
    // 计数类的改动（上次用的时间、条数）攒一下再写
    this.dirty ??= setTimeout(write, 2000);
    this.dirty.unref?.();
  }

  list(acc: string): InboxTokenView[] {
    return this.toks.filter((t) => t.acc === acc).map((t) => ({ id: t.id, name: t.name, createdAt: t.createdAt, ...(t.lastAt ? { lastAt: t.lastAt } : {}), count: t.count, ...(t.revokedAt ? { revokedAt: t.revokedAt } : {}) }));
  }

  create(acc: string, name: string, now: number): { token: string; view: InboxTokenView } {
    const n = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!n) throw new Error('给这个来源起个名，比如：飞书产品群');
    const live = this.toks.filter((t) => t.acc === acc && !t.revokedAt);
    if (live.length >= TOKENS.perAccount) throw new Error(`最多 ${TOKENS.perAccount} 个，先吊销不用的`);
    if (live.some((t) => t.name === n)) throw new Error(`已经有叫「${n}」的了，换个名字`);
    const token = TOKENS.prefix + crypto.randomBytes(24).toString('base64url');
    const t: Tok = { id: 'tk' + crypto.randomBytes(5).toString('hex'), acc, name: n, hash: sha(token), createdAt: now, count: 0 };
    this.toks.push(t);
    this.save();
    return { token, view: this.list(acc).find((x) => x.id === t.id)! };
  }

  revoke(acc: string, id: string, now: number): boolean {
    const t = this.toks.find((x) => x.acc === acc && x.id === id);
    if (!t) throw new Error('没有这个令牌');
    if (t.revokedAt) return false;
    t.revokedAt = now;
    this.save();
    return true;
  }

  /** 认令牌：吊销的、不认识的都是 undefined */
  verify(token: string | null | undefined): { id: string; acc: string; name: string } | undefined {
    const s = String(token ?? '').trim();
    if (!s.startsWith(TOKENS.prefix) || s.length > 100) return undefined;
    const h = sha(s);
    const t = this.toks.find((x) => !x.revokedAt && crypto.timingSafeEqual(Buffer.from(x.hash), Buffer.from(h)));
    return t ? { id: t.id, acc: t.acc, name: t.name } : undefined;
  }

  /** 记一次推送；超了限流返回原因（不记） */
  hit(id: string, now: number, day: string): string | undefined {
    const t = this.toks.find((x) => x.id === id);
    if (!t) return '令牌不存在';
    const minute = Math.floor(now / 60_000);
    if (t.minute?.t !== minute) t.minute = { t: minute, n: 0 };
    if (t.day?.d !== day) t.day = { d: day, n: 0 };
    if (t.minute.n >= TOKENS.perMinute) return `太频繁了：每分钟最多 ${TOKENS.perMinute} 条`;
    if (t.day.n >= TOKENS.perDay) return `今天推得太多了：每天最多 ${TOKENS.perDay} 条`;
    t.minute.n++;
    t.day.n++;
    t.count++;
    t.lastAt = now;
    this.save(false);
    return undefined;
  }
}
