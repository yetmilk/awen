/**
 * 通话抗干扰纯逻辑模块（前后端语义一致，便于单测）。
 *
 * 1. isTrivialUtterance：判断识别文本是否只是“嗯/哦/啊/哈”等极短语气词或无意义叹词，
 *    避免思考期、播报期因为一声叹气/轻哼误打断 Awen。
 * 2. isLikelyToBystander：明显不是对着 Awen 说的极短旁白（仅配合低/灰声纹分使用，
 *    绝不误伤高声纹分的用户本人发言）。
 */

const PUNCT_RE = /[\s，,。.！？!?、：:；;—\-…·()（）[\]【】""''「」『』《》]+/g;

/** 纯语气词 / 应声 / 咳嗽拟声：单独出现时不打断思考或播报 */
const TRIVIAL_FILLER_RE = /^(?:嗯+|呃+|额+|啊+|哦+|喔+|噢+|唉+|哎+|诶+|哎呀|哎哟|哈+|呵+|嘿+|嘶+|啧+|唔+|嗯哼|嗯嗯|哦哦|好好|对对|行行|是的|好|对|行|嗯哪|好的|知道了|ok|okay|yeah|yep|uh|um|hm+|hmm+|ah+|oh+)$/i;

/** 思考/播报期明确指向打断或追问的短指令（即使很短也要放行） */
const DIRECT_INTERRUPT_RE = /^(?:停|停一下|停下|等等|等一下|等会|打住|先停|别说了|闭嘴|不对|不是|错了|换一个|重新|算了|取消|听我说|阿温|awen)/i;

export function stripPunct(text: string): string {
  return String(text || '').replace(PUNCT_RE, '').trim();
}

/** 是否属于极短语气词/应声（不应用来打断 Awen 思考或播报） */
export function isTrivialUtterance(text: string): boolean {
  const clean = stripPunct(text);
  if (!clean) return true;
  if (DIRECT_INTERRUPT_RE.test(clean)) return false;
  if (clean.length <= 1 && !/[停等错否换不]/.test(clean)) return true;
  return TRIVIAL_FILLER_RE.test(clean);
}

/** 是否属于明确面向 Awen 的打断词（播报/思考期可加速确认） */
export function isDirectInterrupt(text: string): boolean {
  const clean = stripPunct(text);
  return !!clean && DIRECT_INTERRUPT_RE.test(clean);
}

export interface ZeroRegEnrollCheckInput {
  text: string;
  voicedSec: number;
  voicedRms: number;
  ambientRms?: number;
  forceEnroll?: boolean;
}

export interface ZeroRegEnrollCheckResult {
  allow: boolean;
  reason: string;
}

/**
 * 未注册固定声纹时的零注册首句建底板门限：
 * - 手动打断 / 按住说（forceEnroll）：放宽为 >= 0.45s 且非纯语气词；
 * - 自动首句建底板：排除短促碎词（至少 4 个汉字或 6 个字符、有效人声 >= 0.85s），
 *   且要求近场音量明显高于环境底噪（voicedRms >= 0.015，有底噪时 >= min(0.045, ambientRms * 2.2)），
 *   避免刚接通时旁边零碎人声（如 "Mini." / 远处对话）锁成整通电话的声纹底板。
 */
export function canEnrollZeroRegAnchor(input: ZeroRegEnrollCheckInput): ZeroRegEnrollCheckResult {
  const { text, voicedSec, voicedRms, ambientRms = 0, forceEnroll = false } = input;
  if (!text || isTrivialUtterance(text)) return { allow: false, reason: 'trivial_text' };
  if (forceEnroll) {
    if (voicedSec < 0.45) return { allow: false, reason: 'short_audio' };
    return { allow: true, reason: 'force_enroll' };
  }
  if (voicedSec < 0.85) return { allow: false, reason: 'short_audio' };
  const clean = stripPunct(text);
  const cjkCount = (clean.match(/[\u4e00-\u9fff]/g) || []).length;
  if (cjkCount < 4 && clean.length < 6) return { allow: false, reason: 'short_text' };
  const minRms = ambientRms > 0.002 ? Math.max(0.015, Math.min(0.045, ambientRms * 2.2)) : 0.015;
  if (voicedRms < minRms) return { allow: false, reason: 'low_snr' };
  return { allow: true, reason: 'ok' };
}

/**
 * 未建立声纹锚点前（接通初期）的明显旁人碎词/远场串音过滤：
 * 避免刚接通用户还没开口时，旁边的单字/碎词或远场低信噪比背景声被直接发给 Awen。
 */
export function shouldIgnoreUnanchoredFragment(input: Omit<ZeroRegEnrollCheckInput, 'forceEnroll'>): { ignore: boolean; reason: string } {
  const { text, voicedSec, voicedRms, ambientRms = 0 } = input;
  const clean = stripPunct(text);
  if (!clean) return { ignore: true, reason: 'empty' };
  if (isDirectInterrupt(clean)) return { ignore: false, reason: 'direct' };
  const cjkCount = (clean.match(/[\u4e00-\u9fff]/g) || []).length;
  if (ambientRms > 0.004 && voicedRms < Math.min(0.036, ambientRms * 1.65)) {
    return { ignore: true, reason: 'low_snr_fragment' };
  }
  if (voicedSec < 0.65 && cjkCount < 3 && clean.length < 5) {
    return { ignore: true, reason: 'short_fragment' };
  }
  return { ignore: false, reason: 'ok' };
}

export interface ProbeDecisionInput {
  phase: 'think' | 'speak';
  verdict: 'primary' | 'bystander' | 'uncertain' | 'no_anchor';
  score: number;
  voicedSec: number;
  text: string;
  /** 是否已经停声（最终判定） */
  final?: boolean;
}

export interface ProbeDecision {
  /** interrupt: 确认打断/续听；ignore: 确认旁人/噪音可静默丢弃；wait: 拿不准继续听 */
  action: 'interrupt' | 'ignore' | 'wait';
  reason: string;
}

/**
 * 思考期 & 播报期后台探测（probe）的统一决策函数：
 * - 原则 1：拿不准先不停（uncertain 且非明确高分，保持 wait；停声了仍 uncertain 则 ignore）。
 * - 原则 2：播报期无降音量过渡，必须足够快：主说话人 >= 0.45s 且高置信（score >= 0.40）或带明确打断词（score >= 0.35）立即 interrupt。
 * - 原则 3：思考期允许稍多一点确认时间，结合文字判断是否只是“嗯/哦”这类短声，避免误作废正在想的轮次。
 */
export function decideProbeAction(input: ProbeDecisionInput): ProbeDecision {
  const { phase, verdict, score, voicedSec, text, final = false } = input;
  const trivial = isTrivialUtterance(text);
  const direct = isDirectInterrupt(text);
  const cleanLen = stripPunct(text).length;

  // 尚未建立通话主说话人锚点（比如首轮就被打断）：退化为按文字+时长保守判断
  if (verdict === 'no_anchor') {
    if (direct && voicedSec >= 0.35) return { action: 'interrupt', reason: 'no_anchor_direct' };
    if (!trivial && cleanLen >= 3 && voicedSec >= 0.6) return { action: 'interrupt', reason: 'no_anchor_text' };
    return final ? { action: 'ignore', reason: 'no_anchor_short' } : { action: 'wait', reason: 'no_anchor_wait' };
  }

  // 明确判为旁人
  if (verdict === 'bystander') {
    // 播报期如果已经攒够 0.5s 仍明确是旁人，直接忽略；思考期攒够 0.6s 明确旁人，直接忽略
    if (voicedSec >= (phase === 'speak' ? 0.48 : 0.6) || final) {
      return { action: 'ignore', reason: `bystander:${score.toFixed(2)}` };
    }
    return { action: 'wait', reason: 'bystander_short_wait' };
  }

  if (phase === 'speak') {
    // 播报期：追求最短停播延迟（~0.5s），同时挡住“嗯/哦”短哼声和旁人
    if (verdict === 'primary') {
      if (direct) return { action: 'interrupt', reason: `speak_direct:${score.toFixed(2)}` };
      if (!trivial && cleanLen >= 2) return { action: 'interrupt', reason: `speak_primary_text:${score.toFixed(2)}` };
      // 火山 ASR 首字可能比声纹晚 150-250ms：若主说话人声纹分很高且持续 >= 0.55s，直接打断不干等文字
      if (score >= 0.42 && voicedSec >= 0.55 && (!cleanLen || !trivial)) {
        return { action: 'interrupt', reason: `speak_primary_fast:${score.toFixed(2)}` };
      }
      if (final) {
        return trivial ? { action: 'ignore', reason: 'speak_trivial_final' } : { action: 'interrupt', reason: 'speak_primary_final' };
      }
      return { action: 'wait', reason: 'speak_primary_wait_text' };
    }
    // uncertain：拿不准先不停
    if (direct && score >= 0.32 && voicedSec >= 0.45) {
      return { action: 'interrupt', reason: `speak_uncertain_direct:${score.toFixed(2)}` };
    }
    return final ? { action: 'ignore', reason: `speak_uncertain_final:${score.toFixed(2)}` } : { action: 'wait', reason: 'speak_uncertain_wait' };
  }

  // phase === 'think'：思考期不轻易作废正在想的轮次
  if (verdict === 'primary') {
    if (direct && voicedSec >= 0.4) return { action: 'interrupt', reason: `think_direct:${score.toFixed(2)}` };
    if (!trivial && cleanLen >= 2 && voicedSec >= 0.45) {
      return { action: 'interrupt', reason: `think_primary_text:${score.toFixed(2)}` };
    }
    if (score >= 0.48 && voicedSec >= 0.85 && (!cleanLen || !trivial)) {
      return { action: 'interrupt', reason: `think_primary_sustained:${score.toFixed(2)}` };
    }
    if (final) {
      return trivial ? { action: 'ignore', reason: 'think_trivial_final' } : { action: 'interrupt', reason: 'think_primary_final' };
    }
    return { action: 'wait', reason: 'think_primary_wait' };
  }

  // think + uncertain：拿不准先不停，继续让原思考轮跑完
  return final ? { action: 'ignore', reason: `think_uncertain_final:${score.toFixed(2)}` } : { action: 'wait', reason: 'think_uncertain_wait' };
}
