// 电脑能不能调通它用的模型引擎（电脑端探测报的 net，见 agent/src/netprobe.ts、shared/netcheck.ts 的 ENGINE_PROBES）：
// - 用到的引擎全不通（没开 VPN 时 HTTP 403 地区拦截 / 连不上）→ 这台电脑按离线处理：不派新工人、不跑秘书 / 负责 AI，秘书 / 负责 AI 看到的状态写明原因；
// - 只有部分引擎不通 → 照常在线，只是不往它派那个引擎的活（engineDown），界面写明是哪个引擎、什么原因；
// 恢复后自动转回（排着的工人接着开始，见 server.ts 的 netChanged）。
// 旧版电脑端（没有 net 探测）：最近一轮报了同类 403（netblock.ts 记的）也算，过期或成功一轮就解除；旧版报的 net 没有 engines，按只用默认引擎算。
// 纯逻辑，server.ts 接线。

import type { EngineNet, NetKind, NetStatus } from '../../shared/protocol';
import { DEFAULT_ENGINE, blockedEngine, engineLabel, netDownText, netText } from '../../shared/netcheck';
import { providerOf } from '../../shared/routing';

const KINDS: NetKind[] = ['blocked', 'refused', 'timeout', 'unreachable'];
const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const time = (v: unknown, now: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(v, now) : now);

function cleanOne(x: Record<string, unknown>, engine: string, label: string, now: number): EngineNet {
  const ok = x.ok === true;
  const kind = KINDS.includes(x.kind as NetKind) ? (x.kind as NetKind) : undefined;
  const reason = str(x.reason, 200);
  const ip = str(x.ip, 64);
  const loc = str(x.loc, 8);
  return {
    engine,
    label,
    ok,
    ...(kind ? { kind } : {}),
    ...(!ok ? { reason: reason ?? netText(engine, kind ?? 'unreachable') } : {}),
    at: time(x.at, now),
    ...(ip ? { ip } : {}),
    ...(loc ? { loc } : {}),
    ...(x.source === 'run' || x.source === 'probe' ? { source: x.source } : {}),
  };
}

/** agent 上报的 net：类型和长度检查一遍；旧版电脑端没报 engines 的，按只用默认引擎算补一项 */
export function cleanNet(v: unknown, now = Date.now()): NetStatus | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const x = v as Record<string, unknown>;
  if (typeof x.ok !== 'boolean') return undefined;
  const { engine: _e, label: _l, ...top } = cleanOne(x, DEFAULT_ENGINE, '', now);
  let engines: EngineNet[] = [];
  if (Array.isArray(x.engines)) {
    for (const e of x.engines.slice(0, 8)) {
      if (!e || typeof e !== 'object' || typeof (e as { ok?: unknown }).ok !== 'boolean') continue;
      const r = e as Record<string, unknown>;
      const id = typeof r.engine === 'string' && /^[a-z0-9_-]{1,32}$/.test(r.engine) ? r.engine : undefined;
      if (!id || engines.some((y) => y.engine === id)) continue;
      engines.push(cleanOne(r, id, str(r.label, 40) ?? engineLabel(id), now));
    }
  } else engines = [{ ...top, engine: DEFAULT_ENGINE, label: engineLabel(DEFAULT_ENGINE) }];
  if (!top.ok && !x.reason && engines.some((e) => !e.ok)) top.reason = engines.filter((e) => !e.ok).map((e) => e.reason).join('；');
  return { ...top, engines };
}

export interface NetMachine {
  key: string;
  ws?: unknown;
  net?: NetStatus;
}

export interface NetBlockView {
  blocked(key: string | undefined, now?: number): boolean;
}

/** 在线电脑的网络状态（给网页看）：电脑端报的优先；旧版电脑端没报过时看最近有没有被拦的报错（秘书 / 负责 AI 的，算默认引擎的） */
export function netView(m: NetMachine, nb?: NetBlockView, now = Date.now()): NetStatus | undefined {
  if (!m.ws) return undefined;
  if (m.net) return m.net;
  if (nb?.blocked(m.key, now)) {
    const reason = netText(DEFAULT_ENGINE, 'run').replace('，正在重新检查', '');
    return { ok: false, kind: 'blocked', reason, at: now, source: 'run', engines: [{ engine: DEFAULT_ENGINE, label: engineLabel(DEFAULT_ENGINE), ok: false, kind: 'blocked', reason, at: now, source: 'run' }] };
  }
  return undefined;
}

/** 在线、但用到的模型引擎全调不通：返回给人看的一句（“网络不可用：…”）；能用 / 离线返回 undefined */
export function netDown(m: NetMachine | undefined, nb?: NetBlockView, now = Date.now()): string | undefined {
  if (!m) return undefined;
  const v = netView(m, nb, now);
  return v && !v.ok ? netDownText(v) : undefined;
}

/** 这台电脑上某个引擎调不通：返回“网络不可用：<引擎> …”；这台电脑没用这个引擎 / 能用 / 离线返回 undefined */
export function engineDown(m: NetMachine | undefined, engine: string, nb?: NetBlockView, now = Date.now()): string | undefined {
  if (!m) return undefined;
  const v = netView(m, nb, now);
  const e = v?.engines?.find((x) => x.engine === engine);
  if (e) return e.ok ? undefined : netDownText({ reason: e.reason, ip: e.ip ?? v!.ip, loc: e.loc ?? v!.loc });
  return v && !v.ok && !v.engines?.length ? netDownText(v) : undefined;
}

/** 电脑还算在线、但有部分引擎调不通：每个一句（“网络不可用：OpenAI / Codex 被拦截…”）；全不通（按离线）或都通返回 [] */
export function partialDown(m: NetMachine | undefined, nb?: NetBlockView, now = Date.now()): string[] {
  if (!m) return [];
  const v = netView(m, nb, now);
  if (!v || !v.ok) return [];
  return (v.engines ?? []).filter((e) => !e.ok).map((e) => netDownText({ reason: e.reason, ip: e.ip ?? v.ip, loc: e.loc ?? v.loc }));
}

/** 网络状态的指纹（变了才通知、才重新派排队的活） */
export function netSig(m: NetMachine | undefined, nb?: NetBlockView, now = Date.now()): string | undefined {
  const all = netDown(m, nb, now);
  if (all) return all;
  const part = partialDown(m, nb, now);
  return part.length ? part.join('\n') : undefined;
}

/**
 * 网络的“实质状态”（变了才记日志、发提醒、重新派排队的活）：都通 → undefined；全不通 → all:<不通的引擎>；部分不通 → part:<不通的引擎>。
 * 不含原因文字：同样是不通，只是 超时 ↔ 403 来回变，不算变化（网页卡片照样能看到最新原因，见 server.ts 的 netChanged）。
 */
export function netKey(m: NetMachine | undefined, nb?: NetBlockView, now = Date.now()): string | undefined {
  if (!m) return undefined;
  const v = netView(m, nb, now);
  if (!v) return undefined;
  const down = (v.engines ?? []).filter((e) => !e.ok).map((e) => e.engine).sort();
  if (!v.ok) return `all:${(down.length ? down : [DEFAULT_ENGINE]).join(',')}`;
  return down.length ? `part:${down.join(',')}` : undefined;
}

/** 型号 → 跑它的引擎（OpenAI 型号由 Codex 跑，其余 / 没写按默认的 Claude） */
export function engineOfModel(model: string | undefined): string {
  const p = model ? providerOf(model) : 'none';
  return p === 'none' ? DEFAULT_ENGINE : p;
}

/** 工人的事件里有没有“网络被拦”的报错（给旧版电脑端兜底；新版电脑端自己会报 net）：返回报错和所属引擎 */
export function eventNetError(ev: { kind?: string; message?: unknown; summary?: unknown; ok?: unknown; text?: unknown } | undefined): { text: string; engine: string } | undefined {
  if (!ev) return undefined;
  const s = ev.kind === 'error' ? ev.message : ev.kind === 'result' && ev.ok === false ? ev.summary : ev.kind === 'text' && /^\s*API Error/i.test(String(ev.text ?? '')) ? ev.text : undefined;
  const engine = blockedEngine(s);
  return engine ? { text: String(s), engine } : undefined;
}
