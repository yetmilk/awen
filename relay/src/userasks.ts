// 待你处理：执行 AI 跑到一半登记的事（ask_user 工具）。12-19 用户选的方案 B（聊天 | 待你处理），排查见 docs/proposals/awen-chat-denoise/。
// 起因：#272 DemoApp 授权码 7 分钟过期，执行 AI 只在一轮中途说了一句，那一轮跑了 3 个多小时，系统只在一轮结束时才判断要不要找你，你没看见。
//
// 这里只管表和规则（不依赖 server 状态，接线在 server.ts）：
//  - 登记：执行 AI 随时登记一件（授权 / 动手 / 拍板 / 验收），不用等这一轮结束；同一个 id 再登记就是更新。
//  - 处理一条消一条：你点了按钮 / 执行 AI 撤掉 / 事项关了，这件就从表里拿掉。
//  - 有时效的：快到期前再强提醒一次；过期了标“过期”，留着等你点“让它重新发起”或“不用了”。
//  - 防失控上限：每个会话最多挂几件、每个账号最多几件。
import fs from 'node:fs';
import path from 'node:path';
import type { UserAsk, UserAskEvent, UserAskKind } from '../../shared/userask';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const UASK = {
  /** 到期前多久再强提醒一次 */
  remindBeforeMs: num('UASK_REMIND_BEFORE_MS', 2 * 60_000),
  /** 多久查一次到期 */
  tickMs: num('UASK_TICK_MS', 10_000) || 10_000,
  /** 防失控：一个会话最多挂几件、一个账号最多几件 */
  perSession: 5,
  perAccount: 30,
  /** 过期了一直没人管：多久后自动拿掉 */
  expiredKeepMs: num('UASK_EXPIRED_KEEP_MS', 24 * 3600_000),
};

const KINDS: UserAskKind[] = ['auth', 'act', 'decision', 'accept'];
export const KIND_LABEL: Record<UserAskKind, string> = { auth: '要你授权', act: '要你动手', decision: '等你拍板', accept: '等你验收' };

const str = (v: unknown, max: number) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);

/** 执行 AI 登记的那件：清洗成表里的一条（不合格的返回错误） */
export function askOf(ev: Extract<UserAskEvent, { kind: 'user_ask' }>, sessionId: string, taskId: string | undefined, now: number): UserAsk | { error: string } {
  const title = str(ev.title, 120);
  if (!title) return { error: 'title 不能为空' };
  const kind = KINDS.includes(ev.ask) ? ev.ask : 'act';
  const url = str(ev.url, 1000);
  const secs = Number(ev.expiresInSec);
  const options = (Array.isArray(ev.options) ? ev.options : []).map(o => str(o, 40)).filter(Boolean).slice(0, 4);
  return {
    id: str(ev.id, 80) || `${now}`,
    sessionId,
    ...(taskId ? { taskId } : {}),
    kind,
    title,
    ...(str(ev.text, 1500) ? { text: str(ev.text, 1500) } : {}),
    ...(/^https?:\/\//i.test(url) ? { url } : {}),
    ...(str(ev.code, 60) ? { code: str(ev.code, 60) } : {}),
    ...(options.length ? { options } : {}),
    since: now,
    ...(Number.isFinite(secs) && secs > 0 ? { expiresAt: now + Math.min(secs, 7 * 24 * 3600) * 1000 } : {}),
    state: 'open',
  };
}

/** 你点了按钮：发给执行 AI 的那句话 */
export function answerText(a: UserAsk, act: 'choice' | 'retry' | 'dismiss', choice?: string): string {
  if (act === 'retry') return `（待你处理）「${a.title}」过期了，用户没赶上。要用的时候再发起一次。`;
  if (act === 'dismiss') return `（待你处理）「${a.title}」：用户说不用了。`;
  const c = str(choice, 200) || '我弄好了';
  return `（待你处理）「${a.title}」：${c}`;
}

/** 推送的标题、正文 */
export function pushOf(a: UserAsk, taskName: string | undefined, now: number, again = false): { title: string; body: string } {
  const left = a.expiresAt ? Math.max(0, Math.round((a.expiresAt - now) / 60_000)) : undefined;
  const head = again ? `快过期了：${a.title}` : a.title;
  const body = [taskName ? `「${taskName}」${KIND_LABEL[a.kind]}` : KIND_LABEL[a.kind], a.code ? `码 ${a.code}` : '', left != null ? `${left} 分钟后过期` : ''].filter(Boolean).join(' · ');
  return { title: head, body };
}

type Store = { asks: UserAsk[]; reminded: string[] };

/** 一个账号一张表，存在 DATA_DIR/userasks/<账号>.json */
export class UserAsks {
  private by = new Map<string, Store>();
  /** 决策日志（decisions.ts）：挂上 / 更新、拿掉、过期都告诉它，谁来动表都漏不掉 */
  log?: Record<'put' | 'gone' | 'expired', (acc: string, a: UserAsk) => void>;
  constructor(private dir: string | null) {}

  private load(acc: string): Store {
    let s = this.by.get(acc);
    if (s) return s;
    s = { asks: [], reminded: [] };
    if (this.dir) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(this.dir, acc + '.json'), 'utf8'));
        if (Array.isArray(j.asks)) s = { asks: j.asks, reminded: Array.isArray(j.reminded) ? j.reminded : [] };
      } catch {}
    }
    this.by.set(acc, s);
    return s;
  }
  private save(acc: string) {
    if (!this.dir) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const f = path.join(this.dir, acc + '.json');
      fs.writeFileSync(f + '.tmp', JSON.stringify(this.load(acc)));
      fs.renameSync(f + '.tmp', f);
    } catch (err) {
      console.warn('[userasks] 存盘失败', err);
    }
  }

  list(acc: string): UserAsk[] {
    return [...this.load(acc).asks];
  }
  /** sessionId 给了就只认那个会话的（不同事项的执行 AI 可能起了一样的 id） */
  get(acc: string, id: string, sessionId?: string): UserAsk | undefined {
    return this.load(acc).asks.find(a => a.id === id && (sessionId == null || a.sessionId === sessionId));
  }
  /** 登记（同 id 更新）；超过上限挤掉同一会话里最早的 */
  add(acc: string, a: UserAsk): UserAsk {
    const s = this.load(acc);
    const old = s.asks.findIndex(x => x.id === a.id && x.sessionId === a.sessionId);
    const was = s.asks;
    // 过期后又发起、换了新码的是新的一回：以前挂的叫醒不带过来（askwake.ts）
    const again = old >= 0 && (s.asks[old].state === 'expired' || (s.asks[old].code ?? '') !== (a.code ?? ''));
    if (old >= 0) s.asks[old] = { ...(again ? { wake: { from: Date.now(), ...(s.asks[old].wake?.called ? { called: s.asks[old].wake!.called } : {}) } } : s.asks[old].wake ? { wake: s.asks[old].wake } : {}), ...(s.asks[old].chatKey ? { chatKey: s.asks[old].chatKey } : {}), ...a, since: s.asks[old].since };
    else {
      s.asks.push(a);
      const mine = s.asks.filter(x => x.sessionId === a.sessionId);
      // 不属于会话的（Awen 在聊天里挂的）只受账号上限
      if (a.sessionId && mine.length > UASK.perSession) s.asks = s.asks.filter(x => x !== mine[0]);
      if (s.asks.length > UASK.perAccount) s.asks = s.asks.slice(-UASK.perAccount);
    }
    s.reminded = s.reminded.filter(id => id !== a.id);
    this.save(acc);
    if (s.asks !== was) for (const x of was) if (!s.asks.includes(x)) this.log?.gone(acc, x);
    const saved = old >= 0 ? s.asks[old] : a;
    this.log?.put(acc, saved);
    return saved;
  }
  /** 就地改了某一件（叫醒的时间）：存盘 */
  touch(acc: string) { this.save(acc); }
  /** 拿掉（处理了 / 撤掉了），返回拿掉的那些 */
  remove(acc: string, pred: (a: UserAsk) => boolean): UserAsk[] {
    const s = this.load(acc);
    const gone = s.asks.filter(pred);
    if (!gone.length) return [];
    s.asks = s.asks.filter(a => !gone.includes(a));
    s.reminded = s.reminded.filter(id => !gone.some(a => a.id === id));
    this.save(acc);
    for (const a of gone) this.log?.gone(acc, a);
    return gone;
  }
  accounts(): string[] {
    if (this.dir) {
      try {
        for (const f of fs.readdirSync(this.dir)) if (f.endsWith('.json')) this.load(f.slice(0, -5));
      } catch {}
    }
    return [...this.by.keys()];
  }

  /** 到点走一步：快到期的再提醒一次（remind）、刚过期的（expired）、过期太久的拿掉（dropped） */
  tick(acc: string, now: number): { remind: UserAsk[]; expired: UserAsk[]; dropped: UserAsk[] } {
    const s = this.load(acc);
    const remind: UserAsk[] = [], expired: UserAsk[] = [];
    let changed = false;
    for (const a of s.asks) {
      if (a.state !== 'open' || !a.expiresAt) continue;
      if (now >= a.expiresAt) {
        a.state = 'expired';
        expired.push(a);
        changed = true;
      } else if (a.expiresAt - now <= UASK.remindBeforeMs && a.expiresAt - a.since > UASK.remindBeforeMs && !s.reminded.includes(a.id)) {
        s.reminded.push(a.id);
        remind.push(a);
        changed = true;
      }
    }
    const dropped = s.asks.filter(a => a.state === 'expired' && a.expiresAt && now - a.expiresAt >= UASK.expiredKeepMs);
    if (dropped.length) {
      s.asks = s.asks.filter(a => !dropped.includes(a));
      changed = true;
    }
    if (changed) this.save(acc);
    for (const a of expired) this.log?.expired(acc, a);
    return { remind, expired, dropped };
  }
}
