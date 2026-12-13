// 这台电脑的网络能不能调通它用的模型引擎（shared/netcheck.ts 的 ENGINE_PROBES：Claude、OpenAI / Codex …）：
// 启动时、之后每分钟（有引擎不通时每 15 秒）把这台电脑用到的引擎各探测一次，变了就告诉 relay（net 消息）。
// relay：用到的引擎全不通 → 这台电脑按离线处理；部分不通 → 只是不派那个引擎的活（见 relay/src/netstate.ts）。
// 探测：对引擎的接口发一个不带鉴权的轻量请求（源站回 401，不耗额度），按探测项的规则认 403 地区拦截 / 代理拦截 / 超时 / 连不上；
// 顺带读 /cdn-cgi/trace 取出口 IP 和地区（仅展示）。
// 工人 / 秘书 / 负责 AI 调用时报出某个引擎的“网络被拦”：马上把那个引擎标成不可用、发给 relay、几秒后重新探测；
// 这样标的至少保持 holdMs（探测和实际调用走的网络可能不完全一样，免得来回跳）。
// 设了 HTTPS_PROXY 之类的代理时用 curl 探测（Node 的 fetch 不走环境代理）；引擎配了自定义网关等时它的探测项不探测，按可用算。

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentToRelay, EngineNet, NetStatus } from '../../shared/protocol';
import { DEFAULT_ENGINE, ENGINE_PROBES, aggregateNet, blockedEngine, classifyProbe, engineProbe, netText, parseTrace, type EngineProbe, type ProbeResponse } from '../../shared/netcheck';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] && Number.isFinite(v) && v > 0 ? v : def;
};

export const NETPROBE = {
  okMs: num('ERRAND_NET_OK_MS', 60_000),
  failMs: num('ERRAND_NET_FAIL_MS', 15_000),
  timeoutMs: num('ERRAND_NET_TIMEOUT_MS', 10_000),
  /** 调用时报的 403：至少保持这么久 */
  holdMs: num('ERRAND_NET_HOLD_MS', 3 * 60_000),
  /** 调用时报的 403：隔这么久重新探测 */
  recheckMs: num('ERRAND_NET_RECHECK_MS', 5_000),
  /** 出口 IP / 地区：隔这么久重新取一次（状态变了也重新取） */
  traceMs: 10 * 60_000,
};

const PROXY_KEYS = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy'];

/** Claude Code 实际用的环境：账号环境（或进程环境）+ 它的 settings.json 里的 env */
export function claudeEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const dir = base.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  try {
    const st = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    if (st?.env && typeof st.env === 'object') return { ...base, ...Object.fromEntries(Object.entries(st.env).map(([k, v]) => [k, String(v)])) };
  } catch {}
  return base;
}

/** 各引擎实际跑起来用的环境（探测按它找代理、网关）；没写的就用进程 / 账号环境 */
export const ENGINE_ENV: Record<string, (base: NodeJS.ProcessEnv) => NodeJS.ProcessEnv> = { claude: claudeEnv };

export const proxyOf = (env: NodeJS.ProcessEnv) => PROXY_KEYS.map((k) => env[k]).find((v) => v && v.trim());

type Fetched = { res?: ProbeResponse; error?: string; timeout?: boolean };

const BODY_MAX = 4096;

async function viaFetch(url: string, init: { method: string; body?: string }, timeoutMs: number): Promise<Fetched> {
  try {
    const r = await fetch(url, {
      method: init.method,
      ...(init.body != null ? { body: init.body, headers: { 'content-type': 'application/json' } } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await r.text().catch(() => '')).slice(0, BODY_MAX);
    return { res: { status: r.status, header: (n) => r.headers.get(n), body } };
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    if (e.name === 'TimeoutError' || e.name === 'AbortError') return { timeout: true };
    return { error: e.cause?.code || e.cause?.message || e.message };
  }
}

/** 用 curl（走环境里的代理）；输出：响应头 + 空行 + 正文 */
function viaCurl(url: string, init: { method: string; body?: string }, timeoutMs: number, env: NodeJS.ProcessEnv): Promise<Fetched> {
  const args = ['-s', '-S', '-i', '-m', String(Math.ceil(timeoutMs / 1000)), '-X', init.method, url];
  if (init.body != null) args.push('-H', 'content-type: application/json', '--data-raw', init.body);
  return new Promise((resolve) => {
    execFile(process.platform === 'win32' ? 'curl.exe' : 'curl', args, { env, timeout: timeoutMs + 5000, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err) {
        const code = (err as { code?: unknown }).code;
        if (code === 28) return resolve({ timeout: true });
        if (code === 'ENOENT') return resolve({ error: 'NO_CURL' });
        return resolve({ error: String(stderr || err.message).trim().split('\n').pop()?.slice(0, 120) });
      }
      resolve({ res: parseCurl(String(stdout)) });
    });
  });
}

/** 解析 curl -i 的输出（经过代理时前面可能多一段 “HTTP/1.1 200 Connection established”，取最后一段响应头） */
export function parseCurl(out: string): ProbeResponse {
  const parts = out.split(/\r?\n\r?\n/);
  let i = 0;
  while (i + 1 < parts.length && /^HTTP\/\S+\s+\d{3}/.test(parts[i + 1])) i++;
  const head = parts[i] ?? '';
  const status = Number(/^HTTP\/\S+\s+(\d{3})/.exec(head)?.[1] ?? 0);
  const headers = new Map<string, string>();
  for (const line of head.split(/\r?\n/).slice(1)) {
    const k = line.indexOf(':');
    if (k > 0) headers.set(line.slice(0, k).trim().toLowerCase(), line.slice(k + 1).trim());
  }
  return { status, header: (n) => headers.get(n.toLowerCase()), body: parts.slice(i + 1).join('\n\n').slice(0, BODY_MAX) };
}

/** 探测一个引擎一次（含出口 IP / 地区，trace 为 true 时才取）；它的探测项说不用探测时按可用算 */
export async function probeOnce(
  spec: EngineProbe,
  env: NodeJS.ProcessEnv,
  opts: { timeoutMs?: number; trace?: boolean; /** 测试用：把探测地址的源换成这个 */ base?: string } = {},
): Promise<EngineNet> {
  const at = Date.now();
  let tgt = spec.target(env);
  if (!tgt) return { engine: spec.id, label: spec.label, ok: true, at, source: 'probe' };
  if (opts.base) {
    const swap = (u: string) => opts.base!.replace(/\/+$/, '') + new URL(u).pathname;
    tgt = { ...tgt, url: swap(tgt.url), ...(tgt.trace ? { trace: swap(tgt.trace) } : {}) };
  }
  const timeoutMs = opts.timeoutMs ?? NETPROBE.timeoutMs;
  const proxy = proxyOf(env);
  const get = async (url: string, init: { method: string; body?: string }): Promise<Fetched> => {
    if (proxy) {
      const r = await viaCurl(url, init, timeoutMs, env);
      if (r.error !== 'NO_CURL') return r;
    }
    return viaFetch(url, init, timeoutMs);
  };
  const r = await get(tgt.url, { method: tgt.method, body: tgt.body });
  const st: EngineNet = { ...classifyProbe(spec, r), at, source: 'probe' };
  if (opts.trace && tgt.trace && r.res) {
    const t = await get(tgt.trace, { method: 'GET' });
    if (t.res?.status === 200 && t.res.body) Object.assign(st, parseTrace(t.res.body));
  }
  return st;
}

const sameEngines = (a: EngineNet[] | undefined, b: EngineNet[] | undefined) =>
  (a ?? []).length === (b ?? []).length && (a ?? []).every((x, i) => b![i].engine === x.engine && b![i].ok === x.ok && b![i].kind === x.kind && b![i].reason === x.reason);
const same = (a: NetStatus | undefined, b: NetStatus) => !!a && a.ok === b.ok && a.kind === b.kind && a.reason === b.reason && a.ip === b.ip && a.loc === b.loc && sameEngines(a.engines, b.engines);

export class NetProbe {
  status?: NetStatus;
  private engines = new Map<string, EngineNet>();
  private holdUntil = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private busy = false;
  private traceAt = 0;
  private stopped = false;

  constructor(
    /** 发给 relay（只在连着时发；连上时 main.ts 调 publish 补发最新的） */
    private send: (msg: AgentToRelay) => void,
    /** 当前账号的环境 */
    private env: () => NodeJS.ProcessEnv,
    /** 这台电脑实际会用到的引擎（ENGINE_PROBES 的 id；空 = 按默认的 Claude 算） */
    private used: () => string[] = () => [DEFAULT_ENGINE],
    private cfg: typeof NETPROBE = NETPROBE,
    private probe: (spec: EngineProbe, env: NodeJS.ProcessEnv, opts: { trace?: boolean }) => Promise<EngineNet> = (spec, env, opts) => probeOnce(spec, env, { ...opts, timeoutMs: cfg.timeoutMs }),
    private now: () => number = Date.now,
  ) {}

  start() {
    this.stopped = false;
    void this.tick();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  publish() {
    if (this.status) this.send({ t: 'net', net: this.status });
  }

  /** 要探测的引擎（探测表里有的，按表的顺序） */
  private specs(): EngineProbe[] {
    let ids: string[] = [];
    try {
      ids = this.used();
    } catch {}
    const list = ENGINE_PROBES.filter((p) => ids.includes(p.id));
    return list.length ? list : ENGINE_PROBES.filter((p) => p.id === DEFAULT_ENGINE);
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.tick(), ms);
    this.timer.unref?.();
  }

  async tick(): Promise<NetStatus | undefined> {
    if (this.busy) return this.status;
    this.busy = true;
    try {
      const specs = this.specs();
      const trace = !this.status || this.now() - this.traceAt > this.cfg.traceMs || !this.status.ok || !!this.status.engines?.some((e) => !e.ok);
      const base = this.env();
      const next = new Map<string, EngineNet>();
      for (const spec of specs) {
        const prev = this.engines.get(spec.id);
        let st = await this.probe(spec, (ENGINE_ENV[spec.id] ?? ((e) => e))(base), { trace });
        if (!trace && prev) st = { ...st, ...(prev.ip ? { ip: prev.ip } : {}), ...(prev.loc ? { loc: prev.loc } : {}) };
        // 调用时报了 403、还在保持期：探测说通也先不算恢复
        if (st.ok && prev && !prev.ok && prev.source === 'run' && this.now() < (this.holdUntil.get(spec.id) ?? 0)) st = { ...prev, ip: st.ip ?? prev.ip, loc: st.loc ?? prev.loc };
        next.set(spec.id, st);
      }
      if (trace) this.traceAt = this.now();
      this.engines = next;
      this.set(aggregateNet([...next.values()], this.now()));
    } catch (err) {
      console.warn(`[net] 检查模型引擎连通性失败：${(err as Error).message}`);
    } finally {
      this.busy = false;
      this.schedule(this.status?.ok === false || this.status?.engines?.some((e) => !e.ok) ? this.cfg.failMs : this.cfg.okMs);
    }
    return this.status;
  }

  private set(st: NetStatus) {
    const prev = this.status;
    this.status = st;
    if (same(prev, st)) return;
    for (const e of st.engines ?? []) {
      const was = prev?.engines?.find((x) => x.engine === e.engine);
      if (!e.ok && (!was || was.ok || was.reason !== e.reason)) console.warn(`[net] ${e.label} 不可用：${e.reason}${e.ip ? `（出口 ${e.ip}${e.loc ? ` · ${e.loc}` : ''}）` : ''}`);
      else if (e.ok && was && !was.ok) console.log(`[net] ${e.label} 恢复可用`);
    }
    if (!st.ok) console.warn(`[net] 用到的模型引擎都不可用，服务器会按离线处理`);
    this.send({ t: 'net', net: st });
  }

  /** 工人 / 秘书 / 负责 AI 报的错：是某个引擎的网络被拦就马上把它标成不可用，几秒后重新探测；返回认出的引擎 */
  noteError(text: unknown): string | undefined {
    const engine = blockedEngine(text);
    if (!engine) return undefined;
    this.holdUntil.set(engine, this.now() + this.cfg.holdMs);
    const cur = this.engines.get(engine);
    if (cur && !cur.ok) {
      this.schedule(this.cfg.recheckMs);
      return engine;
    }
    const spec = engineProbe(engine)!;
    const ip = cur?.ip ?? this.status?.ip;
    const loc = cur?.loc ?? this.status?.loc;
    this.engines.set(engine, { engine, label: spec.label, ok: false, kind: 'blocked', reason: netText(engine, 'run'), at: this.now(), source: 'run', ...(ip ? { ip } : {}), ...(loc ? { loc } : {}) });
    this.set(aggregateNet([...this.engines.values()], this.now()));
    this.schedule(this.cfg.recheckMs);
    return engine;
  }

  /** 发给 relay 的消息里找同类 403（工人的事件、秘书 / 负责 AI 一轮的结果） */
  watch(msg: AgentToRelay) {
    if (msg.t === 'sup_done') {
      if (!msg.ok) this.noteError(msg.error);
      return;
    }
    if (msg.t !== 'event') return;
    const e = msg.event;
    if (e.kind === 'error') this.noteError(e.message);
    else if (e.kind === 'result' && !e.ok) this.noteError(e.summary);
    // 模型自己的话里提到这句不算：只认运行器合成的 “API Error: …” 那条
    else if (e.kind === 'text' && /^\s*API Error/i.test(e.text)) this.noteError(e.text);
  }
}
