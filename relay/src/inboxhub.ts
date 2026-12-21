// 收件箱接到 relay 上（规则和存储在 inbox.ts、令牌在 inboxtokens.ts、HTTP 在 inboxhttp.ts）：
// 网页操作、广播、到点叫醒 Awen、文件送到 Awen 那台电脑、这一轮带哪几条、Awen 的工具。server.ts 只做接线。
import fs from 'node:fs';
import { EXT_BLOCKED_TOOLS, INBOX, inboxSection, type Inbox, type StoredFile, type StoredItem } from './inbox';
import type { InboxTokens } from './inboxtokens';
import type { InboxItemView, InboxOp, InboxOutcomeKind } from '../../shared/inbox';

export interface InboxHubDeps {
  inbox: Inbox;
  tokens: InboxTokens;
  tz: (acc: string) => string;
  fmt: (ts: number, tz: string) => string;
  broadcast: (acc: string, msg: unknown) => void;
  /** 叫醒 Awen（她这会儿没在跑就开一轮） */
  wake: (acc: string) => void;
  /** Awen 现在在哪台电脑上跑、那台支不支持收件箱（不支持的先攒着） */
  awenMachine: (acc: string) => { key: string; online: boolean; inbox: boolean } | undefined;
  /** 把文件送到那台电脑，返回附件行（- 图片 `路径`） */
  push: (acc: string, machineKey: string, name: string, buf: Buffer) => Promise<string>;
  askOpen: (acc: string, id: string) => boolean;
  /** 去向指向的东西：标题、编号；不存在是 undefined */
  ref: (acc: string, kind: InboxOutcomeKind, ref: string) => { title?: string; no?: number } | undefined;
  active: (acc: string) => boolean;
  fence: (text: unknown, nonce: string) => string;
}

/** 账号时区的日期 2026-12-21 */
export function dayOf(ts: number, tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

export class InboxHub {
  private sending = new Set<string>();
  constructor(private d: InboxHubDeps) {}

  views(acc: string, now = Date.now()): InboxItemView[] {
    const { inbox } = this.d;
    const due = { self: inbox.dueAt(acc, 'self', now), external: inbox.dueAt(acc, 'external', now) };
    return inbox.list(acc).map((x) => inbox.view(x, {
      askOpen: (id) => this.d.askOpen(acc, id),
      ref: (k, r) => this.d.ref(acc, k, r),
      dueAt: x.state === 'wait' ? (x.now ? now : due[x.trust]) : undefined,
    }));
  }
  broadcastAll(acc: string) {
    this.d.broadcast(acc, { t: 'inbox', items: this.views(acc) });
  }

  /** 网页操作 */
  op(acc: string, msg: InboxOp): unknown {
    const { inbox, tokens } = this.d;
    const now = Date.now();
    switch (msg.op) {
      case 'list': return { items: this.views(acc) };
      case 'now': { const n = inbox.nowAll(acc, msg.id); this.broadcastAll(acc); this.tick(acc, Date.now()); return { ok: true, n }; }
      case 'archive': inbox.archive(acc, String(msg.id ?? ''), now); this.broadcastAll(acc); return { ok: true };
      case 'redo': inbox.redo(acc, String(msg.id ?? '')); this.broadcastAll(acc); this.tick(acc, Date.now()); return { ok: true };
      case 'withdraw': { const ok = inbox.withdraw(acc, String(msg.id ?? '')); this.broadcastAll(acc); return { ok }; }
      case 'tokens': return { tokens: tokens.list(acc) };
      case 'token_create': { const r = tokens.create(acc, String(msg.name ?? ''), now); return { token: r.token, tokens: tokens.list(acc) }; }
      case 'token_revoke': tokens.revoke(acc, String(msg.id ?? ''), now); return { tokens: tokens.list(acc) };
    }
    throw new Error('不认识的操作');
  }

  /** 收下一条之后 */
  added(acc: string) {
    this.broadcastAll(acc);
    void this.deliver(acc);
  }

  /** 文件送到 Awen 那台电脑（攒着的条目里还没送的） */
  async deliver(acc: string) {
    const m = this.d.awenMachine(acc);
    if (!m?.online || !m.inbox) return;
    for (const x of this.d.inbox.list(acc)) {
      if (x.state !== 'wait') continue;
      for (const f of x.files) {
        if ((f.line && f.sentTo === m.key) || f.err || (f.tries ?? 0) >= INBOX.deliverTries) continue;
        const k = `${acc}\0${x.id}\0${f.blob}`;
        if (this.sending.has(k)) continue;
        this.sending.add(k);
        try {
          const p = this.d.inbox.filePath(acc, f);
          if (!p) throw new Error('relay 上没存这个文件');
          f.line = await this.d.push(acc, m.key, f.name, fs.readFileSync(p));
          f.sentTo = m.key;
        } catch (err) {
          f.tries = (f.tries ?? 0) + 1;
          if (f.tries >= INBOX.deliverTries) f.err = (err as Error).message.slice(0, 200);
        } finally {
          this.sending.delete(k);
        }
      }
    }
    this.d.inbox.save(acc);
  }

  /** 现在该看的（不支持的电脑、离线的不算） */
  private due(acc: string, now: number) {
    const m = this.d.awenMachine(acc);
    if (!m?.online || !m.inbox) return { self: [] as StoredItem[], ext: [] as StoredItem[] };
    return this.d.inbox.due(acc, now, dayOf(now, this.d.tz(acc)));
  }
  /** 有要 Awen 看的（supStart 用：要不要开一轮） */
  pending(acc: string, now = Date.now()): boolean {
    const d = this.due(acc, now);
    return d.self.length > 0 || d.ext.length > 0;
  }

  /**
   * 这一轮带哪几条：用户本人投的照带；外部来的只在这一轮没有别的事时单独带（那一轮收不回来的工具拦掉）。
   * others：这一轮还有用户的新消息 / 别的叫醒。
   */
  pick(acc: string, others: boolean, now = Date.now()): { items: StoredItem[]; extOnly: boolean } {
    const d = this.due(acc, now);
    if (d.self.length) return { items: d.self, extOnly: false };
    if (!others && d.ext.length) return { items: d.ext, extOnly: true };
    return { items: [], extOnly: false };
  }
  begin(acc: string, items: StoredItem[], roundId: string, now = Date.now()) {
    this.d.inbox.begin(acc, items.map((x) => x.id), roundId, dayOf(now, this.d.tz(acc)), now);
    this.broadcastAll(acc);
  }
  /** 这一轮结束；返回要不要再交一轮 */
  end(acc: string, ids: string[], ok: boolean): boolean {
    const retry = this.d.inbox.end(acc, ids, ok, Date.now());
    this.broadcastAll(acc);
    return retry;
  }
  /** 这一轮输入里的那一节和带图片的附件文字 */
  section(acc: string, items: StoredItem[], extOnly: boolean, D: (x: unknown) => string): { text: string; imageTexts: string[] } {
    const tz = this.d.tz(acc);
    return {
      text: inboxSection(items, (ts) => this.d.fmt(ts, tz), D, extOnly),
      imageTexts: items.filter((x) => x.files.some((f) => f.line)).map((x) => `📎 附件：\n${x.files.filter((f) => f.line).map((f) => f.line).join('\n')}`),
    };
  }

  /** 定时走一步：送文件、到点叫 Awen */
  tick(acc: string, now: number) {
    if (!this.d.active(acc)) return;
    const items = this.d.inbox.list(acc);
    if (items.some((x) => x.state === 'wait' && x.files.some((f) => !f.line && !f.err))) void this.deliver(acc).then(() => this.pending(acc) && this.d.wake(acc));
    if (this.pending(acc, now)) this.d.wake(acc);
  }
  tickAll(now = Date.now()) {
    for (const acc of this.d.inbox.accounts()) {
      try { this.tick(acc, now); } catch (err) { console.warn('[inbox] 检查失败', err); }
    }
  }

  /** 这一轮能不能用这个工具（只有外部来的那一轮拦掉收不回来的） */
  blocked(tool: string, extOnly: boolean | undefined): string | undefined {
    return extOnly && EXT_BLOCKED_TOOLS.has(tool)
      ? `这一轮只是外部推进收件箱的消息（别人说的话），${tool} 用不了。需要办的挂进“待你处理”（ask_user），用户点了以后再办。`
      : undefined;
  }

  /** Awen 的工具 */
  tool(acc: string, tool: 'list_inbox' | 'read_inbox' | 'mark_inbox', a: Record<string, unknown>, nonce: string): unknown {
    const { inbox } = this.d;
    const tz = this.d.tz(acc);
    const F = (t: unknown) => (nonce ? this.d.fence(t, nonce) : String(t ?? ''));
    const status = (x: StoredItem) => this.views(acc).find((v) => v.id === x.id)?.status ?? x.state;
    const who = (x: StoredItem) => (x.trust === 'self' ? `用户本人（${x.source}）` : `外部（接入「${x.source}」${x.from ? `，自称 ${x.from}` : ''}）`);
    const outs = (x: StoredItem) => x.outcomes.map((o) => `${o.kind}${o.ref ? ` ${o.ref}` : ''}：${o.text}`);
    if (tool === 'list_inbox') {
      const want = String(a.status ?? 'open');
      const lim = Math.min(Math.max(Number(a.limit) || 20, 1), 50);
      const list = inbox.list(acc).filter((x) => {
        const s = status(x);
        return want === 'all' || (want === 'open' ? ['wait', 'run', 'ask', 'seen'].includes(s) : s === want);
      }).slice(0, lim);
      return { items: list.map((x) => ({ id: x.id, at: this.d.fmt(x.at, tz), from: who(x), status: status(x), text: F(x.text.slice(0, 300)), files: x.files.length, outcomes: outs(x) })) };
    }
    const x = inbox.get(acc, String(a.id ?? ''));
    if (!x) throw new Error(`收件箱里没有这一条：${String(a.id ?? '')}（用 list_inbox 查 id）`);
    if (tool === 'read_inbox') {
      return {
        id: x.id, at: this.d.fmt(x.at, tz), from: who(x), status: status(x),
        ...(x.title ? { title: F(x.title) } : {}), ...(x.url ? { url: F(x.url) } : {}),
        text: F(x.text),
        files: x.files.map((f: StoredFile) => f.line ?? `${f.name}（${f.err ? `没送到电脑：${f.err}` : '还没送到电脑'}）`),
        outcomes: outs(x),
      };
    }
    const kind = String(a.outcome ?? '') as InboxOutcomeKind;
    const ref = a.ref != null && String(a.ref).trim() ? String(a.ref).trim() : undefined;
    if (ref && kind !== 'note' && kind !== 'archive' && !this.d.ref(acc, kind, ref)) throw new Error(`找不到 ${kind} ${ref}（写 list_todos / list_tasks / ask_user 返回的 id）`);
    inbox.mark(acc, x.id, { kind, ref, text: String(a.text ?? '') }, Date.now());
    this.broadcastAll(acc);
    return { ok: true };
  }
}
