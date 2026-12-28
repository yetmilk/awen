// 模型档位（高/中/低）与三家平权低档快模型挑选（Claude / Codex / Gemini）。
// 纯函数，relay / agent / 前端均可复用；只提供事实分档与同厂低档候选，不替 AI 做切换决策。
import { providerOf, type ProviderId } from './routing';

export type ModelTier = 'high' | 'mid' | 'low';

export const MODEL_TIER_LABEL: Record<ModelTier, string> = {
  high: '高档',
  mid: '中档',
  low: '低档',
};

/** 按原始型号 ID 识别高 / 中 / 低档位（Claude / Codex / Gemini 三家平权） */
export function classifyModelTier(id: string): ModelTier {
  const s = String(id ?? '').trim().toLowerCase();
  if (!s) return 'mid';
  const prov = providerOf(s);
  if (prov === 'claude') {
    if (/haiku/.test(s)) return 'low';
    if (/opus/.test(s)) return 'high';
    return 'mid'; // sonnet / default
  }
  if (prov === 'google') {
    // 低档：明确带 -low、flash、lite、carbon-low、hydrogen-low 等
    if (/(^|-)low$|-lite\b|flash/.test(s)) return 'low';
    // 高档：明确带 -high / -xhigh / -max / ultra 或 pro-preview
    if (/(^|-)(xhigh|high|max)$|ultra/.test(s)) return 'high';
    // 中档：-medium、2.5-pro、3.1-pro 等
    return 'mid';
  }
  if (prov === 'openai') {
    // 低档：mini / nano / spark / lite / -low
    if (/(^|[-_])(mini|nano|spark|lite|low)($|[-_])/.test(s)) return 'low';
    // 高档：pro / max / xhigh / 旗舰主干（gpt-5.4 / gpt-6.* / o3）
    if (/(^|[-_])(pro|max|xhigh|high)($|[-_])|^o3$/.test(s)) return 'high';
    return 'mid';
  }
  return 'mid';
}

/** 型号的档位事实条目（供 set_my_model 查看模式透传给 Awen） */
export function modelTierInfo(id: string): { id: string; provider: ProviderId | 'none'; tier: ModelTier; tierLabel: string } {
  const tier = classifyModelTier(id);
  return { id, provider: providerOf(id), tier, tierLabel: MODEL_TIER_LABEL[tier] };
}

/**
 * 在线可用型号里，按三家平权为指定厂家挑一个最合适的低档快模型（出厂默认省流用）。
 * - Claude：优先 haiku，其次 sonnet
 * - OpenAI / Codex：优先 mini / spark / nano（低档），其次其他低档
 * - Gemini：优先 carbon-low，其次 flash / 其他 -low 低档
 * 若该厂家没有任何可用低档模型则返回 undefined（由调用方回退到聊天模型）。
 */
export function pickLowTierModel(provider: ProviderId, available: readonly string[]): string | undefined {
  const sameProv = available.filter((id) => providerOf(id) === provider);
  if (!sameProv.length) return undefined;
  if (provider === 'claude') {
    return (
      sameProv.find((id) => /haiku/i.test(id)) ??
      sameProv.find((id) => /sonnet/i.test(id))
    );
  }
  if (provider === 'openai') {
    return (
      sameProv.find((id) => /(^|[-_])(mini|spark|nano)($|[-_])/i.test(id)) ??
      sameProv.find((id) => classifyModelTier(id) === 'low')
    );
  }
  if (provider === 'google') {
    return (
      sameProv.find((id) => /carbon-low$/i.test(id)) ??
      sameProv.find((id) => /flash/i.test(id)) ??
      sameProv.find((id) => classifyModelTier(id) === 'low')
    );
  }
  return undefined;
}
