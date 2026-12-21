// 执行 AI 交给 Awen 的事（ask_awen 工具，电脑端见 agent/src/askbridge.ts）。12-19 用户定的切法：
// 事项 AI 只跟 Awen 对接；Awen 是唯一面向用户的总管，她先按用户的规矩过一遍，自己能办的办掉，要用户本人授权 / 动手 / 拍板 / 验收的再挂进“待你处理”。
// 排查和方案见 docs/proposals/awen-ask-route/。
//
// 这里只管表和系统机制（不替 Awen 判断，接线在 server.ts）：
//  - 交给 Awen：进表、叫醒她；同一个 id 再交是更新。
//  - 防漏兜底：她叫不醒、到点没回、回得不对、推满了上限，系统按执行 AI 的原样挂进“待你处理”（标“Awen 没接上，原样转给你”）。
//    有时效的（授权码）按剩余时间的 1/3 算，免得等她等到过期。
//  - 码、链接不过模型的手：她挂卡片时指向原件（from），链接、码、倒计时、截图视频由系统原样拷过去。
//  - 防失控上限：一个会话同时挂几件、一小时交几次、同一件被她推回几次。
import fs from 'node:fs';
import path from 'node:path';
import type { AwenAskEvent, AwenAskKind, UserAsk, UserAskKind } from '../../shared/userask';
import { awenAskId } from './askdedup';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const AASK = {
  /** 等 Awen 多久，没回就按原样转给用户（比她一轮判断的超时 60 秒长一点，免得她刚回就被兜底抢先） */
  fallbackMs: num('AASK_FALLBACK_MS', 90_000),
  /** 她看过、先不动的：多久后再叫她看一次（她写了 look_again_min 就按她的） */
  holdMs: num('AASK_HOLD_MS', 30 * 60_000),
  /** 有时效的最少等她几秒 */
  fallbackMinMs: num('AASK_FALLBACK_MIN_MS', 5_000),
  /** 防失控：一个会话同时交给 Awen 几件、一小时交几次、同一件被她推回几次后不再叫她 */
  perSession: 5,
  perHour: 12,
  maxBounces: 3,
  /** 处理完的留多久（看推回了几次） */
  keepMs: num('AASK_KEEP_MS', 24 * 3600_000),
};

export const AWEN_ASK_KINDS: AwenAskKind[] = ['auth', 'act', 'decision', 'accept', 'machine', 'stuck'];
export const AWEN_ASK_LABEL: Record<AwenAskKind, string> = { auth: '要用户授权', act: '要用户动手', decision: '要用户拍板', accept: '要用户验收', machine: '要动电脑端', stuck: '卡住了' };
const USER_KINDS: UserAskKind[] = ['auth', 'act', 'decision', 'accept'];

/**
 * 交给 Awen 的一件。state：judging 等 Awen 判断 / held 她看过了、先不动（她回头再看）/ handled 她办了（推了执行 AI、重启了……）/
 * forwarded 已经挂进“待你处理”（她挂的或系统兜底转的）
 */
export interface AwenAsk {
  id: string;
  sessionId: string;
  taskId?: string;
  kind: AwenAskKind;
  title: string;
  text?: string;
  url?: string;
  code?: string;
  options?: string[];
  recommend?: string;
  expiresAt?: number;
  media?: string[];
  since: number;
  updatedAt: number;
  state: 'judging' | 'held' | 'handled' | 'forwarded';
  /** judging：到这个时间她还没回就原样转给用户；held：到这个时间再叫她看一次 */
  dueAt?: number;
  /** 什么时候办完 / 转出去的（过多久拿掉） */
  doneAt?: number;
  /** 她推回执行 AI（handled）之后执行 AI 又交了同一件，几次了 */
  bounces: number;
}

const str = (v: unknown, max: number) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);

/** 什么时候兜底：平常 fallbackMs；有时效的不超过剩余时间的 1/3（最少 fallbackMinMs） */
export function fallbackDue(now: number, expiresAt?: number): number {
  if (!expiresAt) return now + AASK.fallbackMs;
  return now + Math.max(AASK.fallbackMinMs, Math.min(AASK.fallbackMs, Math.floor((expiresAt - now) / 3)));
}

/** 执行 AI 交来的那件：清洗成表里的一条；prev 是同 id 的旧一条（更新） */
export function awenAskOf(ev: Extract<AwenAskEvent, { kind: 'awen_ask' }>, sessionId: string, taskId: string | undefined, now: number, prev?: AwenAsk): AwenAsk | { error: string } {
  const title = str(ev.title, 120);
  if (!title) return { error: 'title 不能为空' };
  const id = str(ev.id, 80);
  if (!id) return { error: 'id 不能为空' };
  const kind = AWEN_ASK_KINDS.includes(ev.ask) ? ev.ask : 'stuck';
  const url = str(ev.url, 1000);
  const secs = Number(ev.expiresInSec);
  const options = (Array.isArray(ev.options) ? ev.options : []).map(o => str(o, 40)).filter(Boolean).slice(0, 4);
  const rec = str(ev.recommend, 40);
  const media = (Array.isArray(ev.media) ? ev.media : []).map(m => str(m, 500)).filter(Boolean).slice(0, 3);
  const expiresAt = Number.isFinite(secs) && secs > 0 ? now + Math.min(secs, 7 * 24 * 3600) * 1000 : undefined;
  return {
    id, sessionId, ...(taskId ? { taskId } : {}), kind, title,
    ...(str(ev.text, 1500) ? { text: str(ev.text, 1500) } : {}),
    ...(/^https?:\/\//i.test(url) ? { url } : {}),
    ...(str(ev.code, 60) ? { code: str(ev.code, 60) } : {}),
    ...(options.length ? { options } : {}),
    ...(rec && options.includes(rec) ? { recommend: rec } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    ...(media.length ? { media } : {}),
    since: prev?.since ?? now,
    updatedAt: now,
    state: 'judging',
    dueAt: fallbackDue(now, expiresAt),
    bounces: (prev?.bounces ?? 0) + (prev?.state === 'handled' ? 1 : 0),
  };
}

/** 给 Awen 看的这一件（她判断用） */
export function awenAskLine(a: AwenAsk, hhmm: (ts: number) => string) {
  return {
    id: a.id,
    kind: AWEN_ASK_LABEL[a.kind],
    title: a.title,
    ...(a.text ? { text: a.text } : {}),
    ...(a.url ? { url: a.url } : {}),
    ...(a.code ? { code: a.code } : {}),
    ...(a.options?.length ? { options: a.options } : {}),
    ...(a.recommend ? { recommend: a.recommend } : {}),
    ...(a.expiresAt ? { expires: hhmm(a.expiresAt) + ' 过期' } : {}),
    ...(a.media?.length ? { media: a.media } : {}),
    ...(a.bounces ? { bouncedBack: a.bounces } : {}),
  };
}

/** Awen 挂卡片时写的（被叫醒那一轮的 user_ask、聊天那一轮的 ask_user 工具） */
export interface AwenUserAskSpec {
  from?: string;
  id?: string;
  kind?: string;
  title?: string;
  text?: string;
  url?: string;
  code?: string;
  options?: string[];
  recommend?: string;
  expiresInSec?: number;
}

/** 清洗她写的 spec（manager 的 JSON、工具参数都走这里） */
export function cleanSpec(v: unknown): AwenUserAskSpec | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const options = Array.isArray(o.options) ? o.options.map(x => str(x, 40)).filter(Boolean).slice(0, 4) : [];
  const secs = Number(o.expires_in_sec ?? o.expiresInSec);
  const s: AwenUserAskSpec = {
    ...(str(o.from, 80) ? { from: str(o.from, 80) } : {}),
    ...(str(o.id, 80) ? { id: str(o.id, 80) } : {}),
    ...(str(o.kind, 20) ? { kind: str(o.kind, 20) } : {}),
    ...(str(o.title, 120) ? { title: str(o.title, 120) } : {}),
    ...(str(o.text, 1500) ? { text: str(o.text, 1500) } : {}),
    ...(str(o.url, 1000) ? { url: str(o.url, 1000) } : {}),
    ...(str(o.code, 60) ? { code: str(o.code, 60) } : {}),
    ...(options.length ? { options } : {}),
    ...(str(o.recommend, 40) ? { recommend: str(o.recommend, 40) } : {}),
    ...(Number.isFinite(secs) && secs > 0 ? { expiresInSec: Math.round(secs) } : {}),
  };
  return s.title || s.from ? s : undefined;
}

/**
 * 挂进“待你处理”的那一条。src 是执行 AI 交来的原件（有的话链接、码、倒计时、截图视频从原件拷，不用她写的）；
 * by：awen 她挂的 / direct 兜底原样转的
 */
export function userAskFrom(spec: AwenUserAskSpec, src: AwenAsk | undefined, by: 'awen' | 'direct', sessionId: string, taskId: string | undefined, now: number): UserAsk | { error: string } {
  const title = spec.title || src?.title;
  if (!title) return { error: 'title 不能为空' };
  const k = (spec.kind ?? '') as UserAskKind;
  const kind: UserAskKind = USER_KINDS.includes(k) ? k : src && USER_KINDS.includes(src.kind as UserAskKind) ? src.kind as UserAskKind : 'act';
  const url = src?.url ?? (/^https?:\/\//i.test(spec.url ?? '') ? spec.url : undefined);
  const code = src?.code ?? spec.code;
  const expiresAt = src?.expiresAt ?? (spec.expiresInSec ? now + Math.min(spec.expiresInSec, 7 * 24 * 3600) * 1000 : undefined);
  const options = spec.options?.length ? spec.options : src?.options;
  const rec = spec.recommend ?? (spec.options?.length ? undefined : src?.recommend);
  const text = spec.text ?? src?.text;
  return {
    // 有原件就用原件的 id：执行 AI 撤回、刷新码时对得上；都没有的按事项固定（再挂是更新那一张，不另开）
    id: src?.id || spec.id || awenAskId(taskId, now),
    sessionId,
    ...(taskId ? { taskId } : {}),
    kind,
    title,
    ...(text ? { text } : {}),
    ...(url ? { url } : {}),
    ...(code ? { code } : {}),
    ...(options?.length ? { options } : {}),
    ...(rec && options?.includes(rec) ? { recommend: rec } : {}),
    since: now,
    ...(expiresAt && expiresAt > now ? { expiresAt } : {}),
    state: 'open',
    by,
    ...(src?.media?.length ? { files: src.media } : {}),
  };
}

type Store = { asks: AwenAsk[] };

/** 一个账号一张表，存在 DATA_DIR/awenasks/<账号>.json；一小时交几次只记在内存里 */
export class AwenAsks {
  private by = new Map<string, Store>();
  private calls = new Map<string, number[]>();
  constructor(private dir: string | null) {}

  private load(acc: string): Store {
    let s = this.by.get(acc);
    if (s) return s;
    s = { asks: [] };
    if (this.dir) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(this.dir, acc + '.json'), 'utf8'));
        if (Array.isArray(j.asks)) s = { asks: j.asks };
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
      console.warn('[awenasks] 存盘失败', err);
    }
  }

  list(acc: string): AwenAsk[] {
    return [...this.load(acc).asks];
  }
  get(acc: string, sessionId: string, id: string): AwenAsk | undefined {
    return this.load(acc).asks.find(a => a.sessionId === sessionId && a.id === id);
  }
  /** 这个会话还没办完的（judging / held） */
  open(acc: string, sessionId: string): AwenAsk[] {
    return this.load(acc).asks.filter(a => a.sessionId === sessionId && (a.state === 'judging' || a.state === 'held'));
  }

  /** 防失控：这次交不交得进来（同 id 的更新不算新的一件，但算一次调用） */
  admit(acc: string, sessionId: string, id: string, now: number): { ok: true } | { ok: false; why: string } {
    const key = acc + ':' + sessionId;
    const hist = (this.calls.get(key) ?? []).filter(t => now - t < 3600_000);
    if (hist.length >= AASK.perHour) return { ok: false, why: `一小时内已经交给 Awen ${AASK.perHour} 次了` };
    const isNew = !this.get(acc, sessionId, id) || !['judging', 'held'].includes(this.get(acc, sessionId, id)!.state);
    if (isNew && this.open(acc, sessionId).length >= AASK.perSession) return { ok: false, why: `已经有 ${AASK.perSession} 件交给 Awen 还没办完` };
    hist.push(now);
    this.calls.set(key, hist);
    return { ok: true };
  }

  put(acc: string, a: AwenAsk): AwenAsk {
    const s = this.load(acc);
    const i = s.asks.findIndex(x => x.sessionId === a.sessionId && x.id === a.id);
    if (i >= 0) s.asks[i] = a;
    else s.asks.push(a);
    if (s.asks.length > 200) s.asks = s.asks.slice(-200);
    this.save(acc);
    return a;
  }
  /**
   * 改状态（不动 updatedAt：它只记执行 AI 最后一次交 / 更新的时间，用来认出她判断的是不是最新的那一版）。
   * held 带 dueAt（到点再叫她）；judging 重新开始等她（再看一次算推回一次）
   */
  mark(acc: string, sessionId: string, id: string, state: AwenAsk['state'], now: number, dueAt?: number): AwenAsk | undefined {
    const a = this.get(acc, sessionId, id);
    if (!a) return undefined;
    a.state = state;
    if (state === 'held') a.dueAt = dueAt ?? now + AASK.holdMs;
    else if (state === 'judging') { a.dueAt = fallbackDue(now, a.expiresAt); a.bounces++; }
    else delete a.dueAt;
    if (state === 'handled' || state === 'forwarded') a.doneAt = now;
    this.save(acc);
    return a;
  }
  remove(acc: string, pred: (a: AwenAsk) => boolean): AwenAsk[] {
    const s = this.load(acc);
    const gone = s.asks.filter(pred);
    if (!gone.length) return [];
    s.asks = s.asks.filter(a => !gone.includes(a));
    this.save(acc);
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
  /** 到点：judging 过了 dueAt 的该兜底，held 过了 dueAt 的该再叫她看；办完太久的拿掉 */
  due(acc: string, now: number): AwenAsk[] {
    const s = this.load(acc);
    const old = s.asks.filter(a => (a.state === 'handled' || a.state === 'forwarded') && now - (a.doneAt ?? a.updatedAt) >= AASK.keepMs);
    if (old.length) {
      s.asks = s.asks.filter(a => !old.includes(a));
      this.save(acc);
    }
    return s.asks.filter(a => (a.state === 'judging' || a.state === 'held') && a.dueAt != null && now >= a.dueAt);
  }
}
