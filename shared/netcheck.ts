// 这台电脑当前的网络能不能调通它要用的模型引擎（Claude / Codex(OpenAI) …）：地区拦截、没开 VPN、代理 / 防火墙拦截、连不上。
// 引擎抽象成一张探测表（ENGINE_PROBES）：每项写名称、探测哪个地址、怎么认“被拦”、运行时哪些报错算被拦、提示文案。
// 以后加别的引擎只需在表里加一项（agent 端如要特殊环境再在 agent/src/netprobe.ts 的 ENGINE_ENV 补一个）。
// 电脑端（agent/src/netprobe.ts）对这台电脑用到的每个引擎定期发一个不带鉴权的轻量请求（不耗额度），工人 / 秘书 / 负责 AI 报出同类 403 时按所属引擎马上标成不可用；
// relay（relay/src/netstate.ts）：用到的引擎全不通 → 这台电脑按离线处理；只有部分不通 → 只是不往它派那个引擎的活。纯逻辑，两边共用。

import type { EngineNet, NetKind, NetStatus } from './protocol';

export interface ProbeResponse {
  status: number;
  /** 取响应头（不区分大小写） */
  header: (name: string) => string | null | undefined;
  /** 响应正文（可能截断；没读就没有） */
  body?: string;
}

export interface ProbeTarget {
  url: string;
  method: 'GET' | 'POST';
  body?: string;
  /** 出口 IP / 地区（Cloudflare 的 /cdn-cgi/trace，仅展示）；没有就不取 */
  trace?: string;
}

/** 一个引擎的探测项 */
export interface EngineProbe {
  /** 引擎 id（和 shared/routing.ts 的 ProviderId 对应：claude / openai …） */
  id: string;
  /** 给人看的名字（“Claude API”“OpenAI / Codex”） */
  label: string;
  /** 探测哪个地址；用户配了自定义网关等不用探测时返回 undefined（按可用算） */
  target(env: Record<string, string | undefined>): ProbeTarget | undefined;
  /** 拿到了 HTTP 响应：通，还是被拦（blocked：引擎的边缘节点按地区 / 网络拦；refused：本机网络的代理 / 防火墙拦） */
  judge(res: ProbeResponse): { ok: true } | { ok: false; kind: 'blocked' | 'refused' };
  /** 运行时（工人 / 秘书 / 负责 AI）的报错是不是这个引擎“网络被拦”（不是额度、登录、模型出错） */
  runBlocked(text: string): boolean;
  /** 提示文案（不写的按 netText 的通用说法，带上 label） */
  text?: Partial<Record<NetKind | 'run', string>>;
}

const baseOf = (url: string | undefined, def: string, host: string) => {
  const base = (url || def).replace(/\/+$/, '');
  try {
    return new URL(base).hostname === host ? base : undefined;
  } catch {
    return undefined;
  }
};

/** OpenAI 的“不支持的地区”报错 */
const UNSUPPORTED_REGION = /unsupported_country_region_territory|country, region, or territory not supported/i;

/**
 * Claude（Anthropic API）：判断规则照 Claude Code 自己的（2.1.x 里 “Request blocked before it reached Anthropic's API (HTTP 403)” 那条）：
 * HTTP 403，而且响应头里没有 Anthropic 源站的 request-id ——是半路的边缘节点 / 代理拦下的；带 cf-ray 或 server: cloudflare 是 Anthropic 的 CDN
 * 按地区 / 网络拦的（多半没开 VPN），否则是本机网络上的代理 / 防火墙。源站回的任何状态（不带鉴权一般是 401）都说明网络是通的。
 */
const CLAUDE: EngineProbe = {
  id: 'claude',
  label: 'Claude API',
  target(env) {
    if (env.CLAUDE_CODE_USE_BEDROCK || env.CLAUDE_CODE_USE_VERTEX || env.CLAUDE_CODE_USE_FOUNDRY) return undefined;
    const base = baseOf(env.ANTHROPIC_BASE_URL, 'https://api.anthropic.com', 'api.anthropic.com');
    return base ? { url: `${base}/v1/messages`, method: 'POST', body: '{}', trace: `${base}/cdn-cgi/trace` } : undefined;
  },
  judge(res) {
    if (res.status !== 403) return { ok: true };
    const rid = res.header('request-id');
    if (rid && /^req_\w+/.test(rid.trim())) return { ok: true }; // 源站回的 403（不是网络问题）
    return edgeOrProxy(res);
  },
  runBlocked(s) {
    if (!/\b403\b/.test(s)) return false;
    if (/request blocked before it reached/i.test(s) || /network this request came from isn'?t allowed/i.test(s)) return true;
    // “不支持的地区”：OpenAI 的报错（unsupported_country_region_territory）也长这样，交给 OpenAI 那项认
    return /unsupported[_ ]country|unsupported region/i.test(s) && !UNSUPPORTED_REGION.test(s);
  },
};

/**
 * OpenAI（Codex 工人、OpenAI 型号）：不带鉴权 GET /v1/models，源站回 401（JSON 的 error）；
 * 不支持的地区源站回 403 + unsupported_country_region_territory；Cloudflare 的拦截页（HTML）同样算地区拦截，其他的 403 算本机代理 / 防火墙。
 * 只探 api.openai.com（ChatGPT 订阅登录的 Codex 走 chatgpt.com，未登录探不了，地区限制和 API 一致）。
 */
const OPENAI: EngineProbe = {
  id: 'openai',
  label: 'OpenAI / Codex',
  target(env) {
    const base = baseOf(env.OPENAI_BASE_URL, 'https://api.openai.com/v1', 'api.openai.com');
    if (!base) return undefined;
    const origin = new URL(base).origin;
    return { url: `${base.replace(/\/v1$/, '')}/v1/models`, method: 'GET', trace: `${origin}/cdn-cgi/trace` };
  },
  judge(res) {
    if (res.status !== 403) return { ok: true };
    const body = res.body ?? '';
    if (UNSUPPORTED_REGION.test(body)) return { ok: false, kind: 'blocked' };
    if (/^\s*\{[\s\S]*"error"/.test(body)) return { ok: true }; // 源站回的 403（权限之类，不是网络问题）
    return edgeOrProxy(res);
  },
  runBlocked: (s) => UNSUPPORTED_REGION.test(s),
};

function edgeOrProxy(res: ProbeResponse): { ok: false; kind: 'blocked' | 'refused' } {
  const cf = !!res.header('cf-ray') || /cloudflare/i.test(res.header('server') ?? '');
  return { ok: false, kind: cf ? 'blocked' : 'refused' };
}

/** 探测表：今后加引擎在这里加一项 */
export const ENGINE_PROBES: EngineProbe[] = [CLAUDE, OPENAI];

/** 没报“用了哪些引擎”时按 Claude 算（旧版电脑端、只认 Claude 的地方） */
export const DEFAULT_ENGINE = 'claude';

export const engineProbe = (id: string | undefined) => ENGINE_PROBES.find((p) => p.id === id);
export const engineLabel = (id: string | undefined) => engineProbe(id)?.label ?? (id || '模型引擎');

/** 提示文案：探测项自己写的优先，否则通用说法 */
export function netText(engine: string | undefined, kind: NetKind | 'run'): string {
  const own = engineProbe(engine)?.text?.[kind];
  if (own) return own;
  const l = engineLabel(engine);
  switch (kind) {
    case 'blocked':
      return `${l} 被拦截（HTTP 403，可能没开 VPN 或所在地区不支持）`;
    case 'refused':
      return `${l} 被本机网络的代理 / 防火墙拦截（HTTP 403）`;
    case 'timeout':
      return `连不上 ${l}（超时，可能没开 VPN）`;
    case 'unreachable':
      return `连不上 ${l}`;
    case 'run':
      return `${l} 请求被拦截（HTTP 403，可能没开 VPN），正在重新检查`;
  }
}

/** 运行时的报错是哪个引擎的“网络被拦”；不是返回 undefined */
export function blockedEngine(error: unknown): string | undefined {
  const s = String(error ?? '');
  return ENGINE_PROBES.find((p) => p.runBlocked(s))?.id;
}

/** 报的错是不是“网络被拦”（任一引擎） */
export const isNetBlocked = (error: unknown) => !!blockedEngine(error);

/** 探测的结果 → 这个引擎的网络状态（at 由调用方填） */
export function classifyProbe(spec: EngineProbe, r: { res?: ProbeResponse; error?: string; timeout?: boolean }): Omit<EngineNet, 'at'> {
  const base = { engine: spec.id, label: spec.label };
  if (r.timeout) return { ...base, ok: false, kind: 'timeout', reason: netText(spec.id, 'timeout') };
  if (!r.res) {
    const t = netText(spec.id, 'unreachable');
    return { ...base, ok: false, kind: 'unreachable', reason: r.error ? `${t}（${String(r.error).slice(0, 80)}）` : t };
  }
  const j = spec.judge(r.res);
  return j.ok ? { ...base, ok: true } : { ...base, ok: false, kind: j.kind, reason: netText(spec.id, j.kind) };
}

/** 解析 https://<host>/cdn-cgi/trace 的出口 IP 和地区（只用来展示） */
export function parseTrace(text: string): { ip?: string; loc?: string } {
  const ip = /^ip=(.+)$/m.exec(text)?.[1]?.trim();
  const loc = /^loc=([A-Z]{2})$/m.exec(text)?.[1];
  return { ...(ip && ip.length <= 64 ? { ip } : {}), ...(loc ? { loc } : {}) };
}

/**
 * 各引擎的状态 → 这台电脑的网络状态：用到的引擎全不通才算不可用（ok: false，reason 列出各引擎的原因）；
 * 有一个通就算可用（不通的那几个在 engines 里，relay 只是不往这台电脑派那个引擎的活）。没探测任何引擎按可用算。
 */
export function aggregateNet(engines: EngineNet[], at: number): NetStatus {
  const ip = engines.find((e) => e.ip)?.ip;
  const loc = engines.find((e) => e.loc)?.loc;
  const where = { ...(ip ? { ip } : {}), ...(loc ? { loc } : {}) };
  const down = engines.filter((e) => !e.ok);
  if (!engines.length || down.length < engines.length) return { ok: true, at, ...where, engines };
  return {
    ok: false,
    kind: down[0].kind,
    reason: down.map((e) => e.reason || netText(e.engine, 'unreachable')).join('；'),
    at,
    ...where,
    ...(down.every((e) => e.source === 'run') ? { source: 'run' as const } : { source: 'probe' as const }),
    engines,
  };
}

/** 给人看的一句：“网络不可用：…（出口 1.2.3.4 · HK）” */
export function netDownText(n: Pick<NetStatus, 'reason' | 'ip' | 'loc'>): string {
  const where = [n.ip, n.loc].filter(Boolean).join(' · ');
  return `网络不可用：${n.reason || '连不上模型引擎'}${where ? `（出口 ${where}）` : ''}`;
}
