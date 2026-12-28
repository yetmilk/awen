// 秘书逐条核对用户连发的消息：每条用户消息都要有个着落（开事项 / 转给事项 / 回答 / 确认不用办），不靠提示词自觉。
//
// 以前的漏法（2026-12-11 15:01 那次就是第 1 种）：
// 1. 一轮秘书出错（电脑重连、超时、模型报错）时，这一轮的用户消息只在聊天里提示“出错了”，下一轮不再带上——消息就丢了。
//    那次 15:01:26 开的一轮赶上电脑端重连（15:02:01 新连接挤掉旧连接），relay 不知道这一轮已经没了，干等 5 分钟超时，
//    “把我们聊的这些候选都真正做完”这一条就再也没人管。
// 2. 一轮带了几条新消息，秘书只回了其中一条，系统也当全部处理过了。
// 3. relay 重启后“上次处理到哪条”丢了（只在内存里），按上一个用户轮的结束位置兜底，会跳过那一轮跑着时到的消息；
//    请你确认时回的“同意”、“现在复盘”把处理位置直接挪到这条，夹在前面还没处理的消息也被跳过。
//
// 现在：
// - 每条新消息在秘书输入里单独一行、带编号（#seq）；新版电脑端（feature sec_handled）上秘书在 post_message 的 handled
//   或 mark_handled 里逐条标“处理了哪几条、怎么处理的”（标“开了事项 / 转了话”而这一轮没开没转，relay 当场退回）。
// - 一轮结束后核对（planUserRound）：没着落的放回去（redo），再开一轮“补处理”只处理这几条；补处理有次数上限，
//   用完还没着落就在秘书聊天里提示“这条还没处理：…”，记一条摩擦（secretary_miss）。
// - 处理位置（after）、补处理清单、正在跑的那一轮带了哪些消息（inflight）都存盘：relay 重启后接着补，不丢。

import fs from 'node:fs';
import path from 'node:path';

export const USERTURN = {
  /** 一条消息跟着出错的轮次失败几次就放弃（提示用户） */
  failMax: 3,
  /** 一条消息在成功的轮次里几次没着落就放弃（原来那一轮 + 1 轮补处理） */
  missMax: 2,
  /** 补处理清单里放了多久的不再补（电脑一直不在线等），直接提示用户 */
  staleMs: 6 * 3600_000,
  /** 记着多少条“已经用掉的消息”（同意确认、现在复盘） */
  keepConsumed: 50,
};

/** 秘书标的“怎么处理的” */
export const HANDLED_HOW = ['task', 'relay', 'reply', 'none'] as const;
export type HandledHow = (typeof HANDLED_HOW)[number];
export const HANDLED_LABEL: Record<HandledHow, string> = { task: '开了事项', relay: '转给了事项', reply: '回答了', none: '不用办' };

export interface TurnMsg {
  seq: number;
  text: string;
  /** 不是用户自己打的字（按钮、分享） */
  source?: string;
  at?: number;
}

export interface RedoItem {
  seq: number;
  /** 跟着出错的轮次失败了几次 */
  fails: number;
  /** 成功的轮次里没着落几次 */
  misses: number;
  /** 第一次放进补处理清单的时间 */
  at: number;
  /** 为什么要补（给秘书看） */
  why?: string;
}

export interface GiveUp {
  seq: number;
  why: string;
}

const ATTACH_SPLIT = /\n*📎\s*附件[:：]/;
/** 去掉附件块之后的正文 */
export function bodyText(text: string): string {
  return String(text ?? '').split(ATTACH_SPLIT)[0].trim();
}

const ACK_RE = /^(好的?|好吧|好嘞|嗯+|嗯嗯|哦+|噢+|喔+|ok|okay|k|行|行吧|可以|收到|知道了|明白了?|了解|懂了|谢谢|谢了|多谢|辛苦了?|thx|thanks?|👍|🙏|👌)[\s!！。.~～,，]*$/i;

/**
 * 一条消息是什么样的：
 * ack 纯确认（“好的”“谢谢”）——没有要办的；attach 只发了附件（正文空着或者是默认的“请看附件”）——是给这一轮的其他话 / 回复看的材料；
 * normal 其他（要有着落的）。
 */
export function msgKind(m: Pick<TurnMsg, 'text'>): 'ack' | 'attach' | 'normal' {
  const raw = String(m.text ?? '');
  const body = bodyText(raw);
  const hasAtt = ATTACH_SPLIT.test(raw);
  if (hasAtt && (!body || /^请看附件[。.！!]?$/.test(body))) return 'attach';
  if (!hasAtt && body.length <= 12 && ACK_RE.test(body)) return 'ack';
  return 'normal';
}

export interface RoundOutcome {
  ok: boolean;
  error?: string;
  /** 电脑端能逐条标（feature sec_handled） */
  supported: boolean;
  /** 这一轮在聊天里回了话（post_message，或者没调用时 relay 把最后一段回复显示出来） */
  replied: boolean;
  /** 这一轮开了事项 / 转给了事项 / 给工人传了话 */
  acted: boolean;
  /** 这一轮对外做过事（回话、开事项、转话、请确认、记忆……）：出错时用来判断能不能放心重来 */
  touched: boolean;
  /** 秘书标了处理的消息：seq -> 怎么处理的 */
  marked: Map<number, HandledHow>;
}

/**
 * 一轮用户轮结束：这一轮带的每条消息（items，带着之前补处理的次数）分成 处理过了 / 再补一轮 / 放弃（提示用户）。
 * - 标过的都算处理过了。
 * - 纯确认：这一轮没出错就算处理过了（没有要办的）；只发附件的：这一轮回了话 / 办了事就算（附件是给这一轮看的材料）。
 * - 出错的轮：没标的都再补（次数用完才放弃）；旧版电脑端标不了，已经对外做过一部分的没法确定哪些办了，放弃并提示（不重来，免得重复开事项）。
 * - 成功的轮：旧版电脑端照旧算全部处理过；新版的，这一轮只带了一条消息时回了话 / 办了事也算，
 *   带了几条（附件 + 文字也算几条）必须逐条标，没标的再补一轮（补的那一轮秘书看了已经办过的，标一下就行，不重复办）。
 */
export function planUserRound(items: (TurnMsg & Partial<Pick<RedoItem, 'fails' | 'misses' | 'at'>>)[], o: RoundOutcome, now = Date.now()): { done: number[]; redo: RedoItem[]; giveUp: GiveUp[] } {
  const done: number[] = [];
  const redo: RedoItem[] = [];
  const giveUp: GiveUp[] = [];
  // 只带了一条（纯确认不算）：回了话 / 办了事就是对它的；带了附件 + 文字、或者几条文字，都要逐条标（截图回了、文字漏了正是要防的）
  const single = items.filter((m) => msgKind(m) !== 'ack').length <= 1;
  const err = clip(String(o.error || '未知错误'), 80);
  for (const m of items) {
    const kind = msgKind(m);
    const fails = m.fails ?? 0;
    const misses = m.misses ?? 0;
    const base = { seq: m.seq, at: m.at ?? now };
    if (o.marked.has(m.seq)) {
      done.push(m.seq);
      continue;
    }
    if (o.ok && kind === 'ack') {
      done.push(m.seq);
      continue;
    }
    if (o.ok && kind === 'attach' && (o.replied || o.acted)) {
      done.push(m.seq);
      continue;
    }
    if (!o.ok) {
      if (o.touched && !o.supported) {
        giveUp.push({ seq: m.seq, why: `Awen 那一轮出错了（${err}），已经做了一部分，不确定这条办了没有` });
        continue;
      }
      if (fails + 1 >= USERTURN.failMax) giveUp.push({ seq: m.seq, why: `Awen 处理这条时出错了 ${fails + 1} 次（${err}）` });
      else redo.push({ ...base, fails: fails + 1, misses, why: `之前那一轮出错了（${err}），没处理完${o.touched ? '：那一轮已经做了一部分，先看聊天和事项，办过的别重复' : ''}` });
      continue;
    }
    // 旧版电脑端（标不了）：成功的轮照旧算全部处理过（只补出错的轮）
    if (!o.supported) {
      done.push(m.seq);
      continue;
    }
    if (o.replied || o.acted) {
      // 之前已经因为“回了话但没标”补过的，补的这一轮必须标（不然回一句“嗯”也算办了）
      if (single && kind === 'normal' && !misses) {
        done.push(m.seq);
        continue;
      }
    }
    const why = o.replied || o.acted ? '之前那一轮你回了话，但没标这条处理了' : '之前那一轮没回话也没办事';
    if (misses + 1 >= USERTURN.missMax) giveUp.push({ seq: m.seq, why: o.replied || o.acted ? 'Awen 回了话，但补处理之后还是没对上这条' : 'Awen 两次都没回话也没办' });
    else redo.push({ ...base, fails, misses: misses + 1, why });
  }
  return { done, redo, giveUp };
}

/**
 * 秘书标“处理了”：核对编号是这一轮带的、说的处理方式这一轮真做了（标“开了事项”而这一轮没开、标“转了话”而这一轮没转，退回）。
 * 返回要记下的 seq -> how；不对就抛错（错误信息给秘书看）。
 */
export function parseMarks(raw: unknown, how: unknown, allowed: Set<number>, did: { creates: number; relays: number; actions: number }): Map<number, HandledHow> {
  const ids = (Array.isArray(raw) ? raw : raw == null ? [] : [raw]).map((x) => Number(String(x).replace(/^#/, ''))).filter((n) => Number.isFinite(n));
  if (!ids.length) throw new Error('ids 不能为空：写这一轮“用户的新消息”里的编号（#后面的数字）');
  const bad = ids.filter((n) => !allowed.has(n));
  if (bad.length) throw new Error(`#${bad.join('、#')} 不是这一轮要处理的消息编号（看“用户的新消息”里每条前面的 #编号）`);
  const h = (HANDLED_HOW as readonly string[]).includes(String(how)) ? (String(how) as HandledHow) : 'reply';
  if (h === 'task' && !did.creates && !did.relays) throw new Error('这一轮还没有开事项（也没转给事项）：要动手的先 create_task（已经有事项在办的用 relay_to_task）再标');
  if (h === 'relay' && !did.relays && !did.actions) throw new Error('这一轮还没有转给任何事项：先 relay_to_task 再标');
  return new Map(ids.map((n) => [n, h]));
}

/** 放弃时在秘书聊天里提示用户的一句 */
export function unhandledText(items: { text: string; why: string }[]): string {
  const lines = items.slice(0, 5).map((x) => `- 「${clip(bodyText(x.text).replace(/\s+/g, ' ') || '（附件）', 80)}」：${x.why}`);
  const more = items.length > 5 ? `\n- ……还有 ${items.length - 5} 条` : '';
  return `${items.length > 1 ? `这 ${items.length} 条` : '这条'}还没处理：\n${lines.join('\n')}${more}\n要办的话再说一次。`;
}

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

interface AccState {
  /** 上一个用户轮开始时秘书聊天的最后一条 seq（之后的用户消息是新的） */
  after?: number;
  /** 已经用掉、不再交给秘书的消息（回确认的“同意”、“现在复盘”） */
  consumed?: number[];
  /** 要补处理的消息 */
  redo?: RedoItem[];
  /** 正在跑的用户轮带的消息（relay 重启时没跑完的，开机后放进补处理） */
  inflight?: { items: (Pick<RedoItem, 'seq' | 'fails' | 'misses' | 'at'>)[]; at: number };
}

/** 存在 DATA_DIR/userturns.json，按账号 */
export class UserTurnStore {
  private data: Record<string, AccState> = {};
  constructor(private file: string, now = Date.now()) {
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8')) ?? {};
    } catch {
      this.data = {};
    }
    // 上次关机时还在跑的用户轮：那一轮没跑完，消息放进补处理
    let changed = false;
    for (const st of Object.values(this.data)) {
      const f = st.inflight;
      if (!f) continue;
      st.inflight = undefined;
      changed = true;
      const redo = (st.redo ??= []);
      for (const it of f.items) {
        if (redo.some((r) => r.seq === it.seq)) continue;
        redo.push({ seq: it.seq, fails: (it.fails ?? 0) + 1, misses: it.misses ?? 0, at: it.at ?? now, why: '之前那一轮跑着时服务器重启了，没处理完：先看聊天和事项，办过的别重复' });
      }
    }
    if (changed) this.save();
  }

  private acc(acc: string): AccState {
    return (this.data[acc] ??= {});
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.warn('[userturn] 保存失败', err);
    }
  }

  after(acc: string): number | undefined {
    return this.data[acc]?.after;
  }
  setAfter(acc: string, seq: number) {
    const st = this.acc(acc);
    if (st.after === seq) return;
    st.after = seq;
    this.save();
  }

  consume(acc: string, seq: number) {
    const st = this.acc(acc);
    st.consumed = [...(st.consumed ?? []).filter((x) => x !== seq), seq].slice(-USERTURN.keepConsumed);
    st.redo = st.redo?.filter((r) => r.seq !== seq);
    this.save();
  }
  consumed(acc: string): Set<number> {
    return new Set(this.data[acc]?.consumed ?? []);
  }

  /** 要补处理的（不管多久） */
  redo(acc: string): RedoItem[] {
    return [...(this.data[acc]?.redo ?? [])];
  }

  /** 开一轮用户轮时：拿出要补的（太久的拿出来放弃，交给调用方提示用户） */
  takeRedo(acc: string, now = Date.now()): { items: RedoItem[]; stale: RedoItem[] } {
    const all = this.redo(acc);
    const stale = all.filter((r) => now - r.at > USERTURN.staleMs);
    if (stale.length) {
      this.acc(acc).redo = all.filter((r) => !stale.includes(r));
      this.save();
    }
    return { items: all.filter((r) => !stale.includes(r)), stale };
  }

  /** 开始一轮：记下这一轮带的消息（重启时用；并行双通道按 seq 合并，互不覆盖） */
  begin(acc: string, items: Pick<RedoItem, 'seq' | 'fails' | 'misses' | 'at'>[], now = Date.now()) {
    if (!items.length) return;
    const st = this.acc(acc);
    const merged = new Map((st.inflight?.items ?? []).map((x) => [x.seq, x]));
    for (const it of items) merged.set(it.seq, it);
    st.inflight = { items: [...merged.values()].sort((a, b) => a.seq - b.seq), at: st.inflight?.at ?? now };
    this.save();
  }

  /** 一轮结束：按核对结果更新补处理清单（只移除这一轮带的 seq，保留并行通道的 inflight） */
  finish(acc: string, seqs: number[], plan: { redo: RedoItem[] }) {
    const st = this.acc(acc);
    if (st.inflight) {
      const left = st.inflight.items.filter((x) => !seqs.includes(x.seq));
      st.inflight = left.length ? { items: left, at: st.inflight.at } : undefined;
    }
    const rest = (st.redo ?? []).filter((r) => !seqs.includes(r.seq));
    st.redo = [...rest, ...plan.redo].sort((a, b) => a.seq - b.seq);
    if (!st.redo.length) delete st.redo;
    this.save();
  }

  /** 去掉补处理里不存在的消息（例如聊天记录被清了） */
  drop(acc: string, seqs: number[]) {
    if (!seqs.length) return;
    const st = this.acc(acc);
    st.redo = st.redo?.filter((r) => !seqs.includes(r.seq));
    this.save();
  }
}

/**
 * 话说完就收工（2026-12-20，agent/src/roundend.ts）：post_message / mark_handled 之后，这一轮要是现在结束，还有哪几条用户消息没着落。
 * 空的就在工具结果里写 end: true，电脑端等这一批调用跑完就结束这一轮，不再调一次模型写收尾（以前那段收尾会被丢掉）。
 * 没有 turn 时返回空（server.ts 那边没有要处理的消息就不提前收工）。
 */
export function leftIfEndNow(turn: { items: (TurnMsg & Partial<Pick<RedoItem, 'fails' | 'misses' | 'at'>>)[]; marked: Map<number, HandledHow>; supported: boolean } | undefined, did: { replied: boolean; acted: boolean }): number[] {
  if (!turn) return [];
  const plan = planUserRound(turn.items, { ok: true, supported: turn.supported, replied: did.replied, acted: did.acted, touched: true, marked: turn.marked });
  return [...plan.redo.map((x) => x.seq), ...plan.giveUp.map((x) => x.seq)];
}

/** 工具结果里要加的：可以收工了 { end: true }，或者还有哪几条没着落 */
export function endMark(left: number[]): { end: true } | { notMarkedYet: string[] } {
  return left.length ? { notMarkedYet: left.map((n) => `#${n}`) } : { end: true };
}
