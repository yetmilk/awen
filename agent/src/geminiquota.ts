// Gemini 额度：问 agy 自己（`agy usage --json`，和 agy 里 /usage 看到的一样：每个型号组、每种限额剩多少、几点重置）。
// 官方文档没写 JSON 的字段名，这里按“有剩余比例 / 百分比 / 次数 + 名字 + 重置时间”的对象宽松地找；认不出来就写进 error，不影响执行。
import type { GeminiBucket, GeminiQuota } from '../../shared/gemini';
import { geminiEnv, runGemini, type GeminiCmd } from './gemini';

const pick = (o: Record<string, unknown>, re: RegExp) => Object.keys(o).find((k) => re.test(k));

/** 一个对象里的剩余比例（0–1）；没有返回 undefined */
function remainingOf(o: Record<string, unknown>): number | undefined {
  const num = (k?: string) => (k === undefined ? NaN : typeof o[k] === 'string' ? parseFloat(String(o[k])) : Number(o[k]));
  const frac = num(pick(o, /^(remaining_?fraction|fraction_?remaining|remainingFraction)$/i));
  if (Number.isFinite(frac)) return frac;
  const pct = num(pick(o, /(remaining|left).*(percent|pct)|(percent|pct).*(remaining|left)/i));
  if (Number.isFinite(pct)) return pct / 100;
  const usedPct = num(pick(o, /^(used|usage)_?(percent|pct)$/i));
  if (Number.isFinite(usedPct)) return 1 - usedPct / 100;
  const left = num(pick(o, /^(remaining|left|remaining_?(count|requests|quota))$/i));
  const limit = num(pick(o, /^(limit|total|max|quota|limit_?(count|value))$/i));
  if (Number.isFinite(left) && Number.isFinite(limit) && limit > 0) return left / limit;
  // 只有一个 0–1 之间的小数 remaining：当比例
  if (Number.isFinite(left) && !Number.isFinite(limit) && left >= 0 && left <= 1 && !Number.isInteger(left)) return left;
  return undefined;
}

function resetOf(o: Record<string, unknown>): number | undefined {
  const k = pick(o, /reset/i);
  if (!k) return;
  const v = o[k];
  if (typeof v === 'number') return v > 1e12 ? v : v > 1e9 ? v * 1000 : undefined;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
}

function labelOf(o: Record<string, unknown>, parent: string): string {
  const parts: string[] = [];
  for (const re of [/^(model|model_?id|modelId|model_?group|group|bucket|name|display_?name|label)$/i, /^(limit_?name|limit_?type|window|period|kind|type)$/i]) {
    const k = pick(o, re);
    const v = k && o[k];
    if (typeof v === 'string' && v && !parts.includes(v)) parts.push(v);
  }
  if (!parts.length && parent) parts.push(parent);
  return parts.join(' · ').slice(0, 80);
}

/** `agy usage --json` 的输出 → 额度条目（同名多条时取剩得最少的） */
export function parseAgyUsage(j: unknown): { buckets: GeminiBucket[]; tier?: string } {
  const out: GeminiBucket[] = [];
  let tier: string | undefined;
  const walk = (x: unknown, parent: string, depth: number) => {
    if (depth > 6 || !x || typeof x !== 'object') return;
    if (Array.isArray(x)) return x.forEach((y) => walk(y, parent, depth + 1));
    const o = x as Record<string, unknown>;
    const tk = pick(o, /^(tier|tier_?name|plan|plan_?name|subscription)$/i);
    if (!tier && tk && typeof o[tk] === 'string') tier = String(o[tk]).slice(0, 60);
    const r = remainingOf(o);
    const label = labelOf(o, parent);
    if (r !== undefined && label) {
      const resetsAt = resetOf(o);
      const one: GeminiBucket = { model: label, remaining: Math.max(0, Math.min(1, r)), ...(resetsAt ? { resetsAt } : {}) };
      const cur = out.findIndex((b) => b.model === one.model);
      if (cur < 0) out.push(one);
      else if (one.remaining < out[cur].remaining) out[cur] = one;
    }
    for (const [k, v] of Object.entries(o)) if (v && typeof v === 'object') walk(v, Array.isArray(v) ? (labelOf(o, parent) || parent) : k, depth + 1);
  };
  walk(j, '', 0);
  return { buckets: out.slice(0, 40), ...(tier ? { tier } : {}) };
}

/** 查额度 */
export async function fetchGeminiQuota(c: GeminiCmd | undefined, opts: { env?: NodeJS.ProcessEnv; now?: () => number } = {}): Promise<GeminiQuota> {
  const now = opts.now ?? Date.now;
  if (!c) return { at: now(), buckets: [], error: '这台电脑没装 Antigravity CLI' };
  const r = await runGemini(c, ['usage', '--json'], opts.env ?? geminiEnv(), 60_000);
  const text = r.out.trim();
  const i = text.search(/[[{]/);
  if (r.code !== 0 || i < 0) return { at: now(), buckets: [], error: `查不到额度：${(r.err || r.out).trim().split('\n').slice(-2).join(' ').slice(0, 160) || `退出码 ${r.code}`}` };
  try {
    // stream-json 时是多行，取最后一个能解析的
    const lines = text.slice(i).split(/\r?\n/).filter((l) => l.trim());
    let j: unknown;
    try {
      j = JSON.parse(text.slice(i));
    } catch {
      for (const l of lines.reverse()) {
        try {
          j = JSON.parse(l);
          break;
        } catch {}
      }
    }
    const p = parseAgyUsage(j);
    return { at: now(), ...(p.tier ? { tier: p.tier } : {}), buckets: p.buckets, ...(p.buckets.length ? {} : { error: '额度的格式没认出来' }) };
  } catch (err) {
    return { at: now(), buckets: [], error: `查不到额度：${(err as Error).message}`.slice(0, 200) };
  }
}
