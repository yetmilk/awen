// Awen 聊天续聊只发增量（2026-12-20）：
// 电脑端真接上了上一轮的会话（Gemini：agy --conversation 同一个会话）时，前几轮的输入模型都看过了，
// 这一轮不再重复喂最近 40 条聊天和没变的状态，只发：现在几点、上一轮之后新增的聊天、变了的那几节（事项、电脑、用户此刻在哪……）、用户的新消息。
// 安全退回全量：
// - relay 每轮都同时带全量输入（prompt）和增量输入（delta）；用哪份由电脑端定：只有它手里真有 delta.conv 这个会话、接上了才用增量，
//   首次会话、热备池里的空进程、续聊失败重开、换了型号 / 账号，电脑端一律用全量，并在 sup_done.conv 里报 continued: false。
// - relay 这边：换了电脑 / 型号、会话太老、轮数或累计字数超了、上一轮出错或没报会话，就不发增量（下一轮电脑端也就开新会话）。
// - 同一个会话里不可信数据标记沿用开会话时那一个（前几轮的数据是用它包的；标记只在模型上下文里，数据里看不到）。
import crypto from 'node:crypto';
import type { PromptPart } from './secretary';

export const SUPCONV = {
  /** 一个会话最多接几轮（之后开新会话，全量重来） */
  maxRounds: Number(process.env.SUPCONV_MAX_ROUNDS) || 12,
  /** 一个会话累计输入最多多少字（全量那轮 + 之后每轮的增量） */
  maxChars: Number(process.env.SUPCONV_MAX_CHARS) || 160_000,
  /** 会话开了多久就换新的 */
  maxAgeMs: Number(process.env.SUPCONV_MAX_AGE_MS) || 3 * 3600_000,
  /** 上一轮过去多久就不接了（电脑端的续聊备用进程也到时候换掉了） */
  idleMs: Number(process.env.SUPCONV_IDLE_MS) || 45 * 60_000,
};

/** 每轮都带的节（不比较变没变） */
const ALWAYS = new Set(['head', 'chat', 'backs', 'new']);

export interface SupConvState {
  /** 电脑端报的会话 id */
  id: string;
  machineKey: string;
  model: string;
  /** 这个会话的不可信数据标记 */
  nonce: string;
  /** 已经发到哪条聊天 */
  chatMax: number;
  /** 每节上次发出去的内容摘要 */
  hashes: Record<string, string>;
  rounds: number;
  chars: number;
  startedAt: number;
  lastAt: number;
}

/** 这一轮打算怎么发（结束时按电脑端的回报记下） */
export interface SupConvPlan {
  chatMax: number;
  hashes: Record<string, string>;
  fullChars: number;
  /** 发了增量：接的哪个会话、增量多少字 */
  delta?: { conv: string; chars: number };
}

const hash = (t: string) => crypto.createHash('sha256').update(t).digest('base64').slice(0, 16);

export function partHashes(parts: PromptPart[]): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const p of parts) {
    if (!ALWAYS.has(p.key)) hashes[p.key] = hash(p.text);
    for (const row of p.rows ?? []) hashes['task:' + row.id] = hash(row.text);
  }
  return hashes;
}

/** 能不能接着这个会话（relay 这边的条件；电脑端还会再核一次手里有没有这个会话） */
export function convUsable(c: SupConvState | undefined, now: { machineKey: string; model: string; at: number }): c is SupConvState {
  if (!c) return false;
  return (
    c.machineKey === now.machineKey &&
    c.model === now.model &&
    c.rounds < SUPCONV.maxRounds &&
    c.chars < SUPCONV.maxChars &&
    now.at - c.startedAt < SUPCONV.maxAgeMs &&
    now.at - c.lastAt < SUPCONV.idleMs
  );
}

/** 增量输入：每轮都带的几节 + 变了的节；没变的列个名字 */
export function deltaPrompt(parts: PromptPart[], c: Pick<SupConvState, 'hashes'>): string {
  const now = partHashes(parts);
  const keep: PromptPart[] = [];
  const same: string[] = [];
  const previous = Object.keys(c.hashes).filter(k => k.startsWith('task:'));
  for (const p of parts) {
    if (p.rows && previous.length && now[p.key] !== c.hashes[p.key]) {
      const changed = p.rows.filter(r => now['task:' + r.id] !== c.hashes['task:' + r.id]);
      const removed = previous.filter(k => !(k in now)).map(k => '[' + k + ']');
      const text = [`## 事项变更（当前未关闭 ${p.rows.length} 个，其余沿用上轮）`,
        ...changed.map(r => r.text), ...(removed.length ? ['移出未关闭列表：' + removed.join('、')] : [])].join('\n');
      if (text.length < p.text.length) { keep.push({ key: p.key, text }); continue; }
    }
    if (ALWAYS.has(p.key) || now[p.key] !== c.hashes[p.key]) keep.push(p);
    else same.push(titleOf(p.text));
  }
  const gone = Object.keys(c.hashes).filter((k) => !k.startsWith('task:') && !(k in now));
  const head =
    '（接着前面几轮的对话：前面几轮的输入你都看过了，这一轮只带上一轮之后新增的聊天、有变化的几节和用户的新消息' +
    (same.length ? `；没变、不再重复的：${same.join('、')}` : '') +
    (gone.length ? '；前面几轮有、这一轮没有的节，现在已经没有了（比如没有在等用户的工人了）' : '') +
    '。有变化的节以这一轮的为准。）';
  return [head, ...keep.map((p) => p.text)].filter((x) => x != null).join('\n\n');
}

/** 节的标题（“## 事项（3 个…）”取“事项”） */
function titleOf(text: string): string {
  if (text.startsWith('本轮不可信数据标记：')) return '不可信数据标记';
  const m = /^##\s*([^\n（(]+)/.exec(text);
  return (m?.[1] ?? text.split('\n')[0]).trim().slice(0, 20);
}

/** 一轮结束：按电脑端的回报更新会话状态（没报 / 出错就不再接；通话打断/取消且电脑端保留热进程会话时继续保留） */
export function convAfter(
  prev: SupConvState | undefined,
  plan: SupConvPlan | undefined,
  r: { ok: boolean; canceled?: boolean; conv?: { id?: unknown; continued?: unknown; kept?: unknown } },
  at: { machineKey: string; model: string; nonce: string; now: number; advanceOnCancel?: boolean },
): SupConvState | undefined {
  if (!plan || !r.conv || typeof r.conv.id !== 'string' || !r.conv.id) return undefined;
  const id = r.conv.id.slice(0, 200);
  if (!r.ok) {
    // 通话期被打断或思考期接着说取消：热进程与会话仍存活时保留续聊状态，避免下一句重灌全量上下文
    if (!r.canceled && r.conv.kept !== true) return undefined;
    if (prev && prev.id === id) {
      if (at.advanceOnCancel) {
        return { ...prev, chatMax: plan.chatMax, hashes: plan.hashes, lastAt: at.now };
      }
      return { ...prev, lastAt: at.now };
    }
    if (r.conv.kept === true) {
      const startedAt = prev && prev.nonce === at.nonce ? prev.startedAt : at.now;
      return { id, machineKey: at.machineKey, model: at.model, nonce: at.nonce, chatMax: plan.chatMax, hashes: plan.hashes, rounds: 1, chars: plan.fullChars, startedAt, lastAt: at.now };
    }
    return undefined;
  }
  if (r.conv.continued === true && prev && plan.delta && prev.id === id && plan.delta.conv === id)
    return { ...prev, chatMax: plan.chatMax, hashes: plan.hashes, rounds: prev.rounds + 1, chars: prev.chars + plan.delta.chars, lastAt: at.now };
  // 新会话沿用了旧会话的标记（这一轮发了增量、电脑端没接上）：开会话的时间也沿用，标记到时候照样会换
  const startedAt = prev && prev.nonce === at.nonce ? prev.startedAt : at.now;
  return { id, machineKey: at.machineKey, model: at.model, nonce: at.nonce, chatMax: plan.chatMax, hashes: plan.hashes, rounds: 1, chars: plan.fullChars, startedAt, lastAt: at.now };
}
