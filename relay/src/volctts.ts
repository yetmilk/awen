/**
 * 火山引擎 / 豆包语音大模型（Seed-TTS V3 HTTP 单向流式）客户端与配置加载。
 *
 * 官方接口：POST https://openspeech.bytedance.com/api/v3/tts/unidirectional
 * 鉴权支持两种官方方式（满足其一即可）：
 * 1. 新版 API Key：Header `X-Api-Key`
 * 2. 语音控制台 App ID + Access Token：Header `X-Api-App-Id` + `X-Api-Access-Key`
 * 均带 `X-Api-Resource-Id`（默认 `seed-tts-2.0`）和 `X-Api-Request-Id`（UUID）。
 *
 * 配置来源（优先级从高到低，热重载、改完不用重启 relay）：
 * 1. 环境变量：VOLC_TTS_API_KEY 或 VOLC_TTS_APP_ID + VOLC_TTS_ACCESS_TOKEN（兼容 VOLC_TTS_ACCESS_KEY）
 *    可选：VOLC_TTS_RESOURCE_ID、VOLC_TTS_SPEAKER、VOLC_TTS_ENDPOINT
 * 2. 运行时管理配置：<DATA_DIR>/voice/tts-cloud.json（管理员在网页设置里保存）
 * 3. 部署同步文件：VOLC_TTS_CONFIG 或 <部署根目录>/tts/volc.json（deploy.sh 从 ~/.config/errand/volc-tts.json 带上去）
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_VOLC_ENDPOINT = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional';
export const DEFAULT_VOLC_RESOURCE_ID = 'seed-tts-2.0';
export const DEFAULT_VOLC_SPEAKER = 'zh_female_vv_uranus_bigtts';

export interface VolcVoicePreset {
  id: string;
  name: string;
  desc: string;
}

/** 豆包语音合成模型 2.0 精选日常对话音色（均属 seed-tts-2.0 通用音色） */
export const VOLC_VOICES: readonly VolcVoicePreset[] = [
  { id: 'zh_female_vv_uranus_bigtts', name: 'Vivi（自然口语）', desc: '自然轻快像日常聊天，中英切换自然（默认）' },
  { id: 'zh_female_xiaohe_uranus_bigtts', name: '小何（温和亲切）', desc: '温和柔和、语气自然，长句听着舒服' },
  { id: 'zh_female_sophie_uranus_bigtts', name: '魅力苏菲（知性干练）', desc: '知性大气、自然耐听，适合日常交流与汇报' },
  { id: 'zh_male_taocheng_uranus_bigtts', name: '小天（轻松男声）', desc: '日常口语男声，自然不端着' },
  { id: 'zh_male_m191_uranus_bigtts', name: '云舟（沉稳男声）', desc: '吐字清晰沉稳，适合汇报和长内容' },
];

export interface VolcTtsSettings {
  authMode: 'apiKey' | 'appToken';
  apiKey?: string;
  appId?: string;
  accessToken?: string;
  resourceId: string;
  speaker: string;
  endpoint: string;
  source: 'env' | 'ui' | 'file';
}

export interface VolcConfigState {
  settings: VolcTtsSettings | null;
  problem: string;
}

export interface VolcConfigRaw {
  apiKey?: string;
  appId?: string;
  accessToken?: string;
  accessKey?: string;
  resourceId?: string;
  speaker?: string;
  endpoint?: string;
}

export class VolcTtsError extends Error {
  constructor(
    message: string,
    public readonly opts: { code?: number; httpStatus?: number; authOrQuota?: boolean; aborted?: boolean; timedOut?: boolean } = {},
  ) {
    super(message);
    this.name = 'VolcTtsError';
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
export const SPEAKER_RE = /^[\w.-]{1,80}$/;

/** 默认部署配置文件路径（同 apns.ts 的 <部署根目录>/ios/ios.json 约定） */
export function defaultVolcConfigFile(): string {
  return process.env.VOLC_TTS_CONFIG
    ? path.resolve(process.env.VOLC_TTS_CONFIG)
    : path.resolve(fileURLToPath(new URL('../..', import.meta.url)), 'tts', 'volc.json');
}

/** 把网页语速倍数（0.5~2.0）换算成火山 V3 的 speech_rate（-50~100 整数，0 为原速） */
export function rateToSpeechRate(rate: number): number {
  const clamped = Math.max(0.5, Math.min(2, Number(rate) || 1));
  return Math.round(Math.max(-50, Math.min(100, (clamped - 1) * 100)));
}

/** 掩码显示密钥，只保留前后少量字符用于核对 */
export function maskSecret(s?: string): string {
  const t = str(s);
  if (!t) return '';
  if (t.length <= 8) return `${t.slice(0, 2)}***`;
  return `${t.slice(0, 4)}***${t.slice(-4)}`;
}

function normalizeRaw(raw: VolcConfigRaw, source: 'env' | 'ui' | 'file'): VolcConfigState {
  const apiKey = str(raw.apiKey);
  const appId = str(raw.appId);
  const accessToken = str(raw.accessToken) || str(raw.accessKey);
  const resourceId = str(raw.resourceId) || DEFAULT_VOLC_RESOURCE_ID;
  const rawSpeaker = str(raw.speaker);
  const speaker = SPEAKER_RE.test(rawSpeaker) ? rawSpeaker : DEFAULT_VOLC_SPEAKER;
  const rawEndpoint = str(raw.endpoint) || DEFAULT_VOLC_ENDPOINT;
  const endpoint = /^https?:\/\//.test(rawEndpoint) ? rawEndpoint.replace(/\/+$/, '') : DEFAULT_VOLC_ENDPOINT;

  if (apiKey) {
    return {
      settings: { authMode: 'apiKey', apiKey, resourceId, speaker, endpoint, source },
      problem: '',
    };
  }
  if (appId && accessToken) {
    return {
      settings: { authMode: 'appToken', appId, accessToken, resourceId, speaker, endpoint, source },
      problem: '',
    };
  }
  if (appId || accessToken) {
    return {
      settings: null,
      problem: `火山豆包语音配置不完整：缺少 ${!appId ? 'App ID' : 'Access Token'}`,
    };
  }
  return { settings: null, problem: '' };
}

function readJsonFile(file: string): { raw?: VolcConfigRaw; problem?: string } {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { problem: `云端语音配置（${path.basename(file)}）格式不对` };
    // 允许嵌套在 volc / tts 字段下，或直接平铺在根对象
    const src = (j.volc && typeof j.volc === 'object' ? j.volc : j.tts && typeof j.tts === 'object' ? j.tts : j) as VolcConfigRaw;
    return { raw: src };
  } catch (err: any) {
    if (err?.code === 'ENOENT') return {};
    return { problem: `云端语音配置（${path.basename(file)}）读不了：${err.message}` };
  }
}

/** 读取当前生效的火山豆包 TTS 配置（env > uiFile > deployFile） */
export function readVolcConfig(opts: { uiFile?: string; deployFile?: string; env?: NodeJS.ProcessEnv } = {}): VolcConfigState {
  const env = opts.env ?? process.env;
  const fromEnv = normalizeRaw(
    {
      apiKey: env.VOLC_TTS_API_KEY,
      appId: env.VOLC_TTS_APP_ID,
      accessToken: env.VOLC_TTS_ACCESS_TOKEN || env.VOLC_TTS_ACCESS_KEY,
      resourceId: env.VOLC_TTS_RESOURCE_ID,
      speaker: env.VOLC_TTS_SPEAKER,
      endpoint: env.VOLC_TTS_ENDPOINT,
    },
    'env',
  );
  if (fromEnv.settings) return fromEnv;
  let problem = fromEnv.problem;

  if (opts.uiFile) {
    const f = readJsonFile(opts.uiFile);
    if (f.problem) problem ||= f.problem;
    else if (f.raw) {
      const r = normalizeRaw(f.raw, 'ui');
      if (r.settings) return r;
      if (r.problem) problem ||= r.problem;
    }
  }

  const deployFile = opts.deployFile ?? defaultVolcConfigFile();
  if (deployFile) {
    const f = readJsonFile(deployFile);
    if (f.problem) problem ||= f.problem;
    else if (f.raw) {
      const r = normalizeRaw(f.raw, 'file');
      if (r.settings) return r;
      if (r.problem) problem ||= r.problem;
    }
  }

  return { settings: null, problem: problem || '未配置火山豆包云端语音凭证' };
}

/** 带文件 mtime+size 缓存的配置读取器：deploy.sh 或网页更新后立即生效，不用重启 relay */
export function createVolcConfigLoader(opts: { uiFile?: string; deployFile?: string; env?: NodeJS.ProcessEnv } = {}) {
  let cached: { stamp: string; state: VolcConfigState } | null = null;

  const fileStamp = (f?: string) => {
    if (!f) return '-';
    try {
      const st = fs.statSync(f);
      return `${f}:${st.mtimeMs}:${st.size}`;
    } catch {
      return `${f}:none`;
    }
  };

  const stamp = () => {
    const env = opts.env ?? process.env;
    const deployFile = opts.deployFile ?? defaultVolcConfigFile();
    const envPart = ['VOLC_TTS_API_KEY', 'VOLC_TTS_APP_ID', 'VOLC_TTS_ACCESS_TOKEN', 'VOLC_TTS_ACCESS_KEY', 'VOLC_TTS_RESOURCE_ID', 'VOLC_TTS_SPEAKER', 'VOLC_TTS_ENDPOINT', 'VOLC_TTS_CONFIG']
      .map((k) => env[k] ?? '')
      .join('\0');
    return `${envPart}\n${fileStamp(opts.uiFile)}\n${fileStamp(deployFile)}`;
  };

  return {
    get(): VolcConfigState {
      const s = stamp();
      if (cached?.stamp !== s) {
        cached = { stamp: s, state: readVolcConfig({ uiFile: opts.uiFile, deployFile: opts.deployFile, env: opts.env }) };
      }
      return cached.state;
    },
    stamp,
    invalidate() {
      cached = null;
    },
  };
}

/** 构造可供管理接口返回的安全配置摘要（不含明文密钥） */
export function publicVolcConfig(state: VolcConfigState) {
  const s = state.settings;
  return {
    configured: !!s,
    source: s?.source ?? 'none',
    authMode: s?.authMode ?? null,
    apiKeyMasked: s?.apiKey ? maskSecret(s.apiKey) : '',
    appIdMasked: s?.appId ? maskSecret(s.appId) : '',
    accessTokenMasked: s?.accessToken ? maskSecret(s.accessToken) : '',
    resourceId: s?.resourceId ?? DEFAULT_VOLC_RESOURCE_ID,
    speaker: s?.speaker ?? DEFAULT_VOLC_SPEAKER,
    endpoint: s?.endpoint ?? DEFAULT_VOLC_ENDPOINT,
    problem: s ? '' : state.problem,
    voices: VOLC_VOICES,
  };
}

/** 语音列表：若服务端配置了自定义 speaker（不在预置列表里），排在最前方便选用 */
export function voicesFor(settings: VolcTtsSettings | null): VolcVoicePreset[] {
  const list = [...VOLC_VOICES];
  const cur = settings?.speaker;
  if (cur && !list.some((v) => v.id === cur)) {
    list.unshift({ id: cur, name: `自定义音色（${cur.slice(0, 24)}）`, desc: '服务端配置的默认音色' });
  }
  return list;
}

/** 判断火山错误码是否属于鉴权 / 额度 / 资源不匹配（适合触发短暂退避，避免每句都撞墙） */
function isAuthOrQuotaError(httpStatus?: number, code?: number): boolean {
  if (httpStatus === 401 || httpStatus === 403 || httpStatus === 429) return true;
  if (!code) return false;
  // 火山 V3：4500xxxx 参数/额度/鉴权类、5500xxxx 资源不匹配/配额类
  return (code >= 45000000 && code < 46000000) || (code >= 55000000 && code < 56000000);
}

/** 解析单行响应（兼容纯 JSON 行和 SSE `data: {...}`） */
export function parseVolcLine(rawLine: string): { audio?: Buffer; done?: boolean; error?: VolcTtsError } | null {
  let line = rawLine.trim();
  if (!line || line.startsWith(':') || line.startsWith('event:') || line.startsWith('id:')) return null;
  if (line.startsWith('data:')) line = line.slice(5).trim();
  if (!line || line === '[DONE]') return { done: true };
  let obj: any;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const code = typeof obj.code === 'number' ? obj.code : undefined;
  if (code === 20000000) return { done: true };
  if (code !== undefined && code !== 0) {
    const msg = String(obj.message || obj.error || '合成失败').trim();
    return {
      error: new VolcTtsError(`火山语音接口报错（${code}）：${msg}`, {
        code,
        authOrQuota: isAuthOrQuotaError(undefined, code),
      }),
    };
  }
  if (typeof obj.data === 'string' && obj.data.length > 0) {
    return { audio: Buffer.from(obj.data, 'base64') };
  }
  return null;
}

export interface VolcSynthParams {
  text: string;
  speaker?: string;
  rate?: number;
  uid?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** 调用火山豆包 V3 HTTP 单向流式接口合成一段 MP3 音频 */
export async function synthVolc(
  cfg: VolcTtsSettings,
  params: VolcSynthParams,
  fetchImpl: typeof fetch = fetch,
): Promise<{ buf: Buffer; mime: 'audio/mpeg'; speaker: string; speechRate: number; elapsedMs: number }> {
  const speaker = params.speaker && params.speaker !== 'default' && SPEAKER_RE.test(params.speaker) ? params.speaker : cfg.speaker;
  const speechRate = rateToSpeechRate(params.rate ?? 1);
  const timeoutMs = params.timeoutMs ?? 15_000;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Api-Resource-Id': cfg.resourceId,
    'X-Api-Request-Id': crypto.randomUUID(),
  };
  if (cfg.authMode === 'apiKey' && cfg.apiKey) {
    headers['X-Api-Key'] = cfg.apiKey;
  } else {
    headers['X-Api-App-Id'] = cfg.appId ?? '';
    headers['X-Api-Access-Key'] = cfg.accessToken ?? '';
  }

  const payload = {
    user: { uid: params.uid || 'awen-user' },
    req_params: {
      text: params.text,
      speaker,
      audio_params: {
        format: 'mp3',
        sample_rate: 24000,
        speech_rate: speechRate,
        loudness_rate: 0,
      },
    },
  };

  if (params.signal?.aborted) {
    throw new VolcTtsError('火山语音请求已取消', { aborted: true });
  }

  const ac = new AbortController();
  let timedOut = false;
  const onAbort = () => ac.abort(new Error('aborted'));
  params.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort(new Error('timeout'));
  }, timeoutMs);
  const t0 = Date.now();

  try {
    const res = await fetchImpl(cfg.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: ac.signal,
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      let msg = bodyText.slice(0, 200).trim();
      let code: number | undefined;
      try {
        const j = JSON.parse(bodyText);
        const c = typeof j.code === 'number' ? j.code : typeof j.header?.code === 'number' ? j.header.code : undefined;
        if (c !== undefined) code = c;
        const m = j.message || j.error || j.header?.message;
        if (m) msg = String(m);
      } catch {}
      throw new VolcTtsError(`火山语音 HTTP ${res.status}${code ? `（${code}）` : ''}：${msg || res.statusText}`, {
        httpStatus: res.status,
        code,
        authOrQuota: isAuthOrQuotaError(res.status, code),
      });
    }

    const audioParts: Buffer[] = [];
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let rest = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        rest += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = rest.indexOf('\n')) >= 0) {
          const line = rest.slice(0, nl);
          rest = rest.slice(nl + 1);
          const parsed = parseVolcLine(line);
          if (parsed?.error) throw parsed.error;
          if (parsed?.audio) audioParts.push(parsed.audio);
        }
      }
      rest += decoder.decode();
      if (rest.trim()) {
        for (const line of rest.split('\n')) {
          const parsed = parseVolcLine(line);
          if (parsed?.error) throw parsed.error;
          if (parsed?.audio) audioParts.push(parsed.audio);
        }
      }
    } else {
      const full = await res.text();
      for (const line of full.split('\n')) {
        const parsed = parseVolcLine(line);
        if (parsed?.error) throw parsed.error;
        if (parsed?.audio) audioParts.push(parsed.audio);
      }
    }

    const buf = Buffer.concat(audioParts);
    if (!buf.length) {
      throw new VolcTtsError('火山语音没有返回音频数据');
    }
    return { buf, mime: 'audio/mpeg', speaker, speechRate, elapsedMs: Date.now() - t0 };
  } catch (err) {
    if (err instanceof VolcTtsError) throw err;
    if (params.signal?.aborted && !timedOut) {
      throw new VolcTtsError('火山语音请求已取消', { aborted: true });
    }
    if (timedOut || (err as Error)?.name === 'AbortError') {
      throw new VolcTtsError(`火山语音超时（${timeoutMs}ms）`, { timedOut: true });
    }
    throw new VolcTtsError(`火山语音请求失败：${(err as Error)?.message || err}`);
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onAbort);
  }
}

export interface VolcStreamPcmParams extends VolcSynthParams {
  sampleRate?: number;
  onChunk: (pcm: Buffer) => void | Promise<void>;
}

/**
 * 调用火山豆包 V3 HTTP 单向流式接口，真流式输出裸 24kHz 16-bit 单声道 PCM：
 * 每收到一行 base64 音频块就立即回调 onChunk，供 LiveKit WebRTC AudioSource 边收边播。
 */
export async function streamVolcPcm(
  cfg: VolcTtsSettings,
  params: VolcStreamPcmParams,
  fetchImpl: typeof fetch = fetch,
): Promise<{ speaker: string; speechRate: number; firstChunkMs: number; totalMs: number; totalBytes: number; chunks: number }> {
  const speaker = params.speaker && params.speaker !== 'default' && SPEAKER_RE.test(params.speaker) ? params.speaker : cfg.speaker;
  const speechRate = rateToSpeechRate(params.rate ?? 1);
  const sampleRate = params.sampleRate ?? 24000;
  const timeoutMs = params.timeoutMs ?? 15_000;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Api-Resource-Id': cfg.resourceId,
    'X-Api-Request-Id': crypto.randomUUID(),
  };
  if (cfg.authMode === 'apiKey' && cfg.apiKey) {
    headers['X-Api-Key'] = cfg.apiKey;
  } else {
    headers['X-Api-App-Id'] = cfg.appId ?? '';
    headers['X-Api-Access-Key'] = cfg.accessToken ?? '';
  }

  const payload = {
    user: { uid: params.uid || 'awen-user' },
    req_params: {
      text: params.text,
      speaker,
      audio_params: {
        format: 'pcm',
        sample_rate: sampleRate,
        speech_rate: speechRate,
        loudness_rate: 0,
      },
    },
  };

  if (params.signal?.aborted) {
    throw new VolcTtsError('火山语音请求已取消', { aborted: true });
  }

  const ac = new AbortController();
  let timedOut = false;
  const onAbort = () => ac.abort(new Error('aborted'));
  params.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort(new Error('timeout'));
  }, timeoutMs);
  const t0 = Date.now();

  try {
    const res = await fetchImpl(cfg.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: ac.signal,
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      let msg = bodyText.slice(0, 200).trim();
      let code: number | undefined;
      try {
        const j = JSON.parse(bodyText);
        const c = typeof j.code === 'number' ? j.code : typeof j.header?.code === 'number' ? j.header.code : undefined;
        if (c !== undefined) code = c;
        const m = j.message || j.error || j.header?.message;
        if (m) msg = String(m);
      } catch {}
      throw new VolcTtsError(`火山语音 HTTP ${res.status}${code ? `（${code}）` : ''}：${msg || res.statusText}`, {
        httpStatus: res.status,
        code,
        authOrQuota: isAuthOrQuotaError(res.status, code),
      });
    }

    let firstChunkMs = 0;
    let totalBytes = 0;
    let chunks = 0;

    const emitLine = async (line: string) => {
      const parsed = parseVolcLine(line);
      if (parsed?.error) throw parsed.error;
      if (parsed?.audio) {
        if (!firstChunkMs) firstChunkMs = Date.now() - t0;
        chunks++;
        totalBytes += parsed.audio.length;
        await params.onChunk(parsed.audio);
      }
    };

    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let rest = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        rest += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = rest.indexOf('\n')) >= 0) {
          const line = rest.slice(0, nl);
          rest = rest.slice(nl + 1);
          await emitLine(line);
        }
      }
      rest += decoder.decode();
      if (rest.trim()) {
        for (const line of rest.split('\n')) {
          await emitLine(line);
        }
      }
    } else {
      const full = await res.text();
      for (const line of full.split('\n')) {
        await emitLine(line);
      }
    }

    if (!totalBytes) {
      throw new VolcTtsError('火山语音没有返回音频数据');
    }
    return { speaker, speechRate, firstChunkMs, totalMs: Date.now() - t0, totalBytes, chunks };
  } catch (err) {
    if (err instanceof VolcTtsError) throw err;
    if (params.signal?.aborted && !timedOut) {
      throw new VolcTtsError('火山语音请求已取消', { aborted: true });
    }
    if (timedOut || (err as Error)?.name === 'AbortError') {
      throw new VolcTtsError(`火山语音超时（${timeoutMs}ms）`, { timedOut: true });
    }
    throw new VolcTtsError(`火山语音请求失败：${(err as Error)?.message || err}`);
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onAbort);
  }
}
