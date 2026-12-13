// 思考强度（推理强度）：选模型时和型号一起选（会话、新会话、秘书、负责 AI）。
// - Claude：交给 Claude Agent SDK 的 options.effort（low / medium / high / max；型号不支持的档位 Claude Code 会自己降级）
// - Codex（OpenAI 型号）：codex exec -c model_reasoning_effort=…（“超高” = xhigh）
// 不设 = 跟随电脑上 Claude Code / Codex 自己的设置。型号能不能调、能调哪几档：agent 上报型号列表时带上（ModelEntry.efforts）。

export type EffortLevel = 'low' | 'medium' | 'high' | 'max';
export const EFFORT_LEVELS: EffortLevel[] = ['low', 'medium', 'high', 'max'];

/** 网页 / 存档里来的值整理一遍：不认识的当没设 */
export const cleanEffort = (v: unknown): EffortLevel | undefined => (EFFORT_LEVELS.includes(v as EffortLevel) ? (v as EffortLevel) : undefined);

/** Codex 的 model_reasoning_effort */
export const codexEffort = (e: EffortLevel) => (e === 'max' ? 'xhigh' : e);

/** Codex 型号缓存里的 supported_reasoning_levels（minimal / low / medium / high / xhigh）→ 我们的档位 */
export function fromCodexLevels(levels: unknown): EffortLevel[] | undefined {
  if (!Array.isArray(levels)) return undefined;
  const got = new Set(levels.map((x) => String(typeof x === 'object' && x ? (x as { effort?: unknown }).effort : x)).map((x) => (x === 'xhigh' ? 'max' : x)));
  const out = EFFORT_LEVELS.filter((e) => got.has(e));
  return out;
}

/**
 * 接口没说能调哪几档时按 ID 猜：
 * - Claude：Opus / Sonnet 4.5 起能调（四档）；Haiku 和更老的不能
 * - OpenAI：GPT-5 系列和 o 系列推理型号能调（低 / 中 / 高）；其他不能
 */
export function guessEfforts(id: string): EffortLevel[] {
  const c = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(id);
  if (c) {
    if (c[1].toLowerCase() === 'haiku') return [];
    const v = Number(c[2]) + Number(c[3] ?? 0) / 10;
    return v >= 4.5 ? [...EFFORT_LEVELS] : [];
  }
  if (/^claude/i.test(id)) return [];
  if (/^gpt-(5|[6-9])/i.test(id) || /^o\d/i.test(id)) return ['low', 'medium', 'high'];
  return [];
}
