/**
 * 火山引擎 / 豆包流式语音识别大模型 2.0（Seed-ASR SAUC V3 WebSocket 二进制协议）客户端与配置加载。
 *
 * 官方接口：
 * - 整段快转（按住说话 / 重试）：wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_nostream
 * - 双向流式（打电话边说边转）：wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async
 *
 * 鉴权与 volctts.ts 完全共用同一套火山凭证（优先级：环境变量 > DATA_DIR/voice/tts-cloud.json > <部署根目录>/tts/volc.json）：
 * 1. 新版 API Key：Header `X-Api-Key`
 * 2. 语音控制台 App ID + Access Token：Header `X-Api-App-Key` + `X-Api-Access-Key`
 * 均带 `X-Api-Resource-Id`（默认 `volc.seedasr.sauc.duration`）和 `X-Api-Connect-Id`（UUID）。
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import WebSocket from 'ws';
import { defaultVolcConfigFile, maskSecret } from './volctts';

export const DEFAULT_VOLC_ASR_ENDPOINT = 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_nostream';
export const DEFAULT_VOLC_ASR_STREAM_ENDPOINT = 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async';
export const DEFAULT_VOLC_ASR_RESOURCE_ID = 'volc.seedasr.sauc.duration';

const DEFAULT_HOTWORDS = [
  'Awen',
  'Claude',
  'Codex',
  'Gemini',
  'errand',
  '事项',
  '待办',
  '备忘录',
  '电脑端',
  '合并',
  '推送',
  '部署',
  '上线',
];

export interface VolcAsrSettings {
  authMode: 'apiKey' | 'appToken';
  apiKey?: string;
  appId?: string;
  accessToken?: string;
  resourceId: string;
  endpoint: string;
  streamEndpoint: string;
  source: 'env' | 'ui' | 'file';
}

export interface VolcAsrConfigState {
  settings: VolcAsrSettings | null;
  problem: string;
}

export interface VolcAsrConfigRaw {
  apiKey?: string;
  appId?: string;
  accessToken?: string;
  accessKey?: string;
  asrResourceId?: string;
  asrEndpoint?: string;
  asrStreamEndpoint?: string;
  resourceId?: string;
  endpoint?: string;
  streamEndpoint?: string;
}

export class VolcAsrError extends Error {
  constructor(
    message: string,
    public readonly opts: { code?: number; httpStatus?: number; authOrQuota?: boolean; unsupportedFormat?: boolean } = {},
  ) {
    super(message);
    this.name = 'VolcAsrError';
  }
}

export type VolcAsrWsFactory = (url: string, headers: Record<string, string>) => WebSocket;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function normalizeWsUrl(raw: string, fallback: string): string {
  const s = str(raw);
  if (!s) return fallback;
  if (/^wss?:\/\//i.test(s)) return s.replace(/\/+$/, '');
  return fallback;
}

function normalizeAsrRaw(raw: VolcAsrConfigRaw, source: 'env' | 'ui' | 'file', nestedAsr = false): VolcAsrConfigState {
  const apiKey = str(raw.apiKey);
  const appId = str(raw.appId);
  const accessToken = str(raw.accessToken) || str(raw.accessKey);
  // 根对象里 resourceId 通常是 TTS 的 seed-tts-2.0，只有明确写 asrResourceId 或在 asr 子对象里才覆盖默认 ASR resourceId
  const rawRid = str(raw.asrResourceId) || (nestedAsr ? str(raw.resourceId) : '');
  const resourceId = rawRid || DEFAULT_VOLC_ASR_RESOURCE_ID;
  const endpoint = normalizeWsUrl(str(raw.asrEndpoint) || (nestedAsr ? str(raw.endpoint) : ''), DEFAULT_VOLC_ASR_ENDPOINT);
  const streamEndpoint = normalizeWsUrl(str(raw.asrStreamEndpoint) || (nestedAsr ? str(raw.streamEndpoint) : ''), DEFAULT_VOLC_ASR_STREAM_ENDPOINT);

  if (apiKey) {
    return {
      settings: { authMode: 'apiKey', apiKey, resourceId, endpoint, streamEndpoint, source },
      problem: '',
    };
  }
  if (appId && accessToken) {
    return {
      settings: { authMode: 'appToken', appId, accessToken, resourceId, endpoint, streamEndpoint, source },
      problem: '',
    };
  }
  if (appId || accessToken) {
    return {
      settings: null,
      problem: `火山云端语音识别配置不完整：缺少 ${!appId ? 'App ID' : 'Access Token'}`,
    };
  }
  return { settings: null, problem: '' };
}

function readJsonFile(file: string): { raw?: VolcAsrConfigRaw; nestedAsr?: boolean; problem?: string } {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!j || typeof j !== 'object' || Array.isArray(j)) {
      return { problem: `云端语音配置（${path.basename(file)}）格式不对` };
    }
    const base = (j.volc && typeof j.volc === 'object' ? j.volc : j.tts && typeof j.tts === 'object' ? j.tts : j) as VolcAsrConfigRaw;
    if (j.asr && typeof j.asr === 'object' && !Array.isArray(j.asr)) {
      const a = j.asr as VolcAsrConfigRaw;
      return {
        raw: {
          apiKey: a.apiKey ?? base.apiKey,
          appId: a.appId ?? base.appId,
          accessToken: a.accessToken ?? a.accessKey ?? base.accessToken ?? base.accessKey,
          asrResourceId: a.asrResourceId ?? a.resourceId ?? base.asrResourceId,
          asrEndpoint: a.asrEndpoint ?? a.endpoint ?? base.asrEndpoint,
          asrStreamEndpoint: a.asrStreamEndpoint ?? a.streamEndpoint ?? base.asrStreamEndpoint,
        },
        nestedAsr: true,
      };
    }
    return { raw: base, nestedAsr: false };
  } catch (err: any) {
    if (err?.code === 'ENOENT') return {};
    return { problem: `云端语音配置（${path.basename(file)}）读不了：${err.message}` };
  }
}

/** 读取当前生效的火山云端 ASR 配置（env > uiFile > deployFile），与 volctts.ts 复用同一套凭证 */
export function readVolcAsrConfig(opts: { uiFile?: string; deployFile?: string; env?: NodeJS.ProcessEnv } = {}): VolcAsrConfigState {
  const env = opts.env ?? process.env;
  const fromEnv = normalizeAsrRaw(
    {
      apiKey: env.VOLC_ASR_API_KEY || env.VOLC_TTS_API_KEY,
      appId: env.VOLC_ASR_APP_ID || env.VOLC_TTS_APP_ID,
      accessToken: env.VOLC_ASR_ACCESS_TOKEN || env.VOLC_ASR_ACCESS_KEY || env.VOLC_TTS_ACCESS_TOKEN || env.VOLC_TTS_ACCESS_KEY,
      asrResourceId: env.VOLC_ASR_RESOURCE_ID,
      asrEndpoint: env.VOLC_ASR_ENDPOINT,
      asrStreamEndpoint: env.VOLC_ASR_STREAM_ENDPOINT,
    },
    'env',
    false,
  );
  if (fromEnv.settings) return fromEnv;
  let problem = fromEnv.problem;

  if (opts.uiFile) {
    const f = readJsonFile(opts.uiFile);
    if (f.problem) problem ||= f.problem;
    else if (f.raw) {
      const r = normalizeAsrRaw(f.raw, 'ui', !!f.nestedAsr);
      if (r.settings) return r;
      if (r.problem) problem ||= r.problem;
    }
  }

  const deployFile = opts.deployFile ?? (env.VOLC_ASR_CONFIG ? path.resolve(env.VOLC_ASR_CONFIG) : defaultVolcConfigFile());
  if (deployFile) {
    const f = readJsonFile(deployFile);
    if (f.problem) problem ||= f.problem;
    else if (f.raw) {
      const r = normalizeAsrRaw(f.raw, 'file', !!f.nestedAsr);
      if (r.settings) return r;
      if (r.problem) problem ||= r.problem;
    }
  }

  return { settings: null, problem: problem || '未配置火山云端语音识别凭证' };
}

/** 带文件 mtime+size 缓存的配置读取器：deploy.sh 或网页更新后立即热重载 */
export function createVolcAsrConfigLoader(opts: { uiFile?: string; deployFile?: string; env?: NodeJS.ProcessEnv } = {}) {
  let cached: { stamp: string; state: VolcAsrConfigState } | null = null;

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
    const deployFile = opts.deployFile ?? (env.VOLC_ASR_CONFIG ? path.resolve(env.VOLC_ASR_CONFIG) : defaultVolcConfigFile());
    const envPart = [
      'VOLC_ASR_API_KEY',
      'VOLC_ASR_APP_ID',
      'VOLC_ASR_ACCESS_TOKEN',
      'VOLC_ASR_ACCESS_KEY',
      'VOLC_ASR_RESOURCE_ID',
      'VOLC_ASR_ENDPOINT',
      'VOLC_ASR_STREAM_ENDPOINT',
      'VOLC_ASR_CONFIG',
      'VOLC_TTS_API_KEY',
      'VOLC_TTS_APP_ID',
      'VOLC_TTS_ACCESS_TOKEN',
      'VOLC_TTS_ACCESS_KEY',
      'VOLC_TTS_CONFIG',
    ]
      .map((k) => env[k] ?? '')
      .join('\0');
    return `${envPart}\n${fileStamp(opts.uiFile)}\n${fileStamp(deployFile)}`;
  };

  return {
    get(): VolcAsrConfigState {
      const s = stamp();
      if (cached?.stamp !== s) {
        cached = { stamp: s, state: readVolcAsrConfig({ uiFile: opts.uiFile, deployFile: opts.deployFile, env: opts.env }) };
      }
      return cached.state;
    },
    stamp,
    invalidate() {
      cached = null;
    },
  };
}

export function publicVolcAsrConfig(state: VolcAsrConfigState) {
  const s = state.settings;
  return {
    configured: !!s,
    source: s?.source ?? 'none',
    authMode: s?.authMode ?? null,
    apiKeyMasked: s?.apiKey ? maskSecret(s.apiKey) : '',
    appIdMasked: s?.appId ? maskSecret(s.appId) : '',
    accessTokenMasked: s?.accessToken ? maskSecret(s.accessToken) : '',
    resourceId: s?.resourceId ?? DEFAULT_VOLC_ASR_RESOURCE_ID,
    endpoint: s?.endpoint ?? DEFAULT_VOLC_ASR_ENDPOINT,
    streamEndpoint: s?.streamEndpoint ?? DEFAULT_VOLC_ASR_STREAM_ENDPOINT,
    problem: s ? '' : state.problem,
  };
}

// ---------------- SAUC V3 二进制帧编解码 ----------------

const PROTO_VERSION = 0x1;
const HEADER_SIZE = 0x1; // 1 * 4 bytes
const MSG_FULL_CLIENT_REQ = 0x1;
const MSG_AUDIO_ONLY_REQ = 0x2;
const MSG_FULL_SERVER_RESP = 0x9;
const MSG_ERROR_RESP = 0xf;
const FLAG_NORMAL = 0x0;
const FLAG_LAST_AUDIO = 0x2;
const SERIAL_RAW = 0x0;
const SERIAL_JSON = 0x1;
const COMP_NONE = 0x0;
const COMP_GZIP = 0x1;

function makeHeader(msgType: number, flags: number, serial: number, compress: number): Buffer {
  return Buffer.from([(PROTO_VERSION << 4) | HEADER_SIZE, (msgType << 4) | flags, (serial << 4) | compress, 0x00]);
}

export function buildFullClientRequest(payload: Record<string, unknown>, gzip = true): Buffer {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const body = gzip ? zlib.gzipSync(raw) : raw;
  const hdr = makeHeader(MSG_FULL_CLIENT_REQ, FLAG_NORMAL, SERIAL_JSON, gzip ? COMP_GZIP : COMP_NONE);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length, 0);
  return Buffer.concat([hdr, len, body]);
}

export function buildAudioChunkRequest(chunk: Buffer, isLast: boolean, gzip = true): Buffer {
  const body = gzip && chunk.length > 0 ? zlib.gzipSync(chunk) : chunk;
  const hdr = makeHeader(MSG_AUDIO_ONLY_REQ, isLast ? FLAG_LAST_AUDIO : FLAG_NORMAL, SERIAL_RAW, gzip && chunk.length > 0 ? COMP_GZIP : COMP_NONE);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length, 0);
  return Buffer.concat([hdr, len, body]);
}

export interface ParsedAsrFrame {
  msgType: number;
  flags: number;
  seq?: number;
  isFinal: boolean;
  errorCode?: number;
  errorMessage?: string;
  text?: string;
  definite?: boolean;
  data?: any;
}

export function parseAsrServerFrame(buf: Buffer): ParsedAsrFrame {
  if (buf.length < 8) {
    throw new VolcAsrError(`火山识别响应帧过短（${buf.length} 字节）`);
  }
  const headerSize = (buf[0] & 0x0f) * 4;
  const msgType = buf[1] >> 4;
  const flags = buf[1] & 0x0f;
  const serial = buf[2] >> 4;
  const compress = buf[2] & 0x0f;
  let off = headerSize;

  if (msgType === MSG_ERROR_RESP) {
    const code = off + 4 <= buf.length ? buf.readUInt32BE(off) : undefined;
    off += 4;
    const size = off + 4 <= buf.length ? buf.readUInt32BE(off) : 0;
    off += 4;
    let payload = buf.subarray(off, Math.min(buf.length, off + size));
    if (compress === COMP_GZIP && payload.length > 0) {
      try {
        payload = zlib.gunzipSync(payload);
      } catch {}
    }
    let errorMessage = payload.toString('utf8').trim();
    try {
      const j = JSON.parse(errorMessage);
      errorMessage = String(j.message || j.error || errorMessage);
    } catch {}
    return { msgType, flags, isFinal: true, errorCode: code, errorMessage: errorMessage || '火山识别错误' };
  }

  let seq: number | undefined;
  if ((flags & 0x01) !== 0) {
    seq = buf.readInt32BE(off);
    off += 4;
  }
  const size = off + 4 <= buf.length ? buf.readUInt32BE(off) : 0;
  off += 4;
  let payload = buf.subarray(off, Math.min(buf.length, off + size));
  if (compress === COMP_GZIP && payload.length > 0) {
    payload = zlib.gunzipSync(payload);
  }
  let data: any = undefined;
  if (serial === SERIAL_JSON && payload.length > 0) {
    data = JSON.parse(payload.toString('utf8'));
  }
  const text = typeof data?.result?.text === 'string' ? data.result.text : undefined;
  const utterances = Array.isArray(data?.result?.utterances) ? data.result.utterances : [];
  const definite = utterances.length > 0 && utterances.every((u: any) => u?.definite === true);
  const isFinal = (flags & 0x02) !== 0 || (seq !== undefined && seq < 0);
  return { msgType, flags, seq, isFinal, text, definite, data };
}

/** 给裸 16kHz 16-bit 单声道 PCM 拼一个标准 44 字节 WAV 头（所有浏览器 / iOS / Android 原生可播） */
export function pcmToWav(pcm: Buffer, sampleRate = 16000, channels = 1, bitsPerSample = 16): Buffer {
  const hdr = Buffer.alloc(44);
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  hdr.write('RIFF', 0);
  hdr.writeUInt32LE(36 + pcm.length, 4);
  hdr.write('WAVE', 8);
  hdr.write('fmt ', 12);
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20); // PCM
  hdr.writeUInt16LE(channels, 22);
  hdr.writeUInt32LE(sampleRate, 24);
  hdr.writeUInt32LE(byteRate, 28);
  hdr.writeUInt16LE(blockAlign, 32);
  hdr.writeUInt16LE(bitsPerSample, 34);
  hdr.write('data', 36);
  hdr.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([hdr, pcm]);
}

function isAuthOrQuotaError(httpStatus?: number, code?: number): boolean {
  if (httpStatus === 401 || httpStatus === 403 || httpStatus === 429) return true;
  if (!code) return false;
  return (code >= 45000000 && code < 46000000) || (code >= 55000000 && code < 56000000);
}

function buildAuthHeaders(cfg: VolcAsrSettings, useTokenAsApiKey = false): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Api-Resource-Id': cfg.resourceId,
    'X-Api-Connect-Id': crypto.randomUUID(),
  };
  if (cfg.authMode === 'apiKey' && cfg.apiKey) {
    headers['X-Api-Key'] = cfg.apiKey;
  } else if (useTokenAsApiKey && cfg.accessToken) {
    headers['X-Api-Key'] = cfg.accessToken;
  } else {
    headers['X-Api-App-Key'] = cfg.appId ?? '';
    headers['X-Api-Access-Key'] = cfg.accessToken ?? '';
  }
  return headers;
}

function buildInitPayload(opts: {
  uid?: string;
  audio: { format: 'pcm' | 'wav' | 'ogg' | 'mp3'; codec?: 'raw' | 'opus'; rate?: number; bits?: number; channel?: number };
  hotwords?: string[];
  streaming?: boolean;
  endWindowMs?: number;
  forceToSpeechMs?: number;
}): Record<string, unknown> {
  const words = [...new Set([...DEFAULT_HOTWORDS, ...(opts.hotwords ?? [])].map((w) => w.trim()).filter(Boolean))].slice(0, 60);
  const endWin = opts.endWindowMs && opts.endWindowMs >= 200 ? Math.min(5000, Math.round(opts.endWindowMs)) : undefined;
  const forceSpeech = opts.forceToSpeechMs && opts.forceToSpeechMs >= 100 ? Math.min(10000, Math.round(opts.forceToSpeechMs)) : undefined;
  return {
    user: { uid: opts.uid || 'awen-user' },
    audio: {
      format: opts.audio.format,
      ...(opts.audio.codec ? { codec: opts.audio.codec } : {}),
      rate: opts.audio.rate ?? 16000,
      bits: opts.audio.bits ?? 16,
      channel: opts.audio.channel ?? 1,
    },
    request: {
      model_name: 'bigmodel',
      enable_itn: true,
      enable_punc: true,
      enable_ddc: true,
      ...(opts.streaming
        ? {
            result_type: 'full',
            show_utterances: true,
            ...(endWin ? { end_window_size: endWin } : {}),
            ...(forceSpeech ? { force_to_speech_time: forceSpeech } : {}),
          }
        : {}),
      ...(words.length ? { corpus: { context: JSON.stringify({ hotwords: words.map((word) => ({ word })) }) } } : {}),
    },
  };
}

/** 遇到 webm / mp4 / m4a / aac 等容器时，用本机 ffmpeg 内存转成 16kHz 单声道 PCM（~30ms） */
export async function transcodeToPcm16k(buf: Buffer, ext: string, timeoutMs = 15_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ar', '16000', '-ac', '1', '-f', 's16le', 'pipe:1'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      done(() => reject(new VolcAsrError(`ffmpeg 音频转码（${ext}）超时`, { unsupportedFormat: true })));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => errChunks.push(c));
    child.on('error', (err: NodeJS.ErrnoException) => {
      const msg = err.code === 'ENOENT' ? `服务端未安装 ffmpeg，暂无法把 ${ext} 转成 PCM` : `ffmpeg 启动失败：${err.message}`;
      done(() => reject(new VolcAsrError(msg, { unsupportedFormat: true })));
    });
    child.on('close', (code) => {
      const pcm = Buffer.concat(out);
      if (code === 0 && pcm.length > 0) {
        done(() => resolve(pcm));
      } else {
        const stderr = Buffer.concat(errChunks).toString('utf8').trim().slice(0, 200);
        done(() => reject(new VolcAsrError(`ffmpeg 转码 ${ext} 失败（code=${code}）：${stderr || '无输出'}`, { unsupportedFormat: true })));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(buf);
  });
}

async function prepareAudioForVolc(
  buf: Buffer,
  ext: string,
): Promise<{ data: Buffer; audio: { format: 'pcm' | 'wav' | 'ogg' | 'mp3'; codec?: 'raw' | 'opus'; rate: number; bits: number; channel: number }; transcodeMs: number }> {
  const e = ext.toLowerCase();
  if (e === 'pcm') return { data: buf, audio: { format: 'pcm', codec: 'raw', rate: 16000, bits: 16, channel: 1 }, transcodeMs: 0 };
  if (e === 'wav') return { data: buf, audio: { format: 'wav', codec: 'raw', rate: 16000, bits: 16, channel: 1 }, transcodeMs: 0 };
  if (e === 'ogg') return { data: buf, audio: { format: 'ogg', codec: 'opus', rate: 16000, bits: 16, channel: 1 }, transcodeMs: 0 };
  if (e === 'mp3') return { data: buf, audio: { format: 'mp3', rate: 16000, bits: 16, channel: 1 }, transcodeMs: 0 };
  const t0 = Date.now();
  const pcm = await transcodeToPcm16k(buf, e);
  return { data: pcm, audio: { format: 'pcm', codec: 'raw', rate: 16000, bits: 16, channel: 1 }, transcodeMs: Date.now() - t0 };
}

export interface VolcTranscribeParams {
  buf: Buffer;
  ext: string;
  uid?: string;
  hotwords?: string[];
  timeoutMs?: number;
  wsFactory?: VolcAsrWsFactory;
}

export interface VolcTranscribeResult {
  text: string;
  elapsedMs: number;
  openMs: number;
  transcodeMs: number;
}

const defaultWsFactory: VolcAsrWsFactory = (url, headers) => new WebSocket(url, { headers });

async function runBatchOnce(
  cfg: VolcAsrSettings,
  prepared: { data: Buffer; audio: { format: 'pcm' | 'wav' | 'ogg' | 'mp3'; codec?: 'raw' | 'opus'; rate: number; bits: number; channel: number }; transcodeMs: number },
  params: VolcTranscribeParams,
  useTokenAsApiKey: boolean,
): Promise<VolcTranscribeResult> {
  const timeoutMs = params.timeoutMs ?? 20_000;
  const wsFactory = params.wsFactory ?? defaultWsFactory;
  const t0 = Date.now();

  return new Promise((resolve, reject) => {
    let settled = false;
    let openMs = 0;
    let lastText = '';
    const ws = wsFactory(cfg.endpoint, buildAuthHeaders(cfg, useTokenAsApiKey));

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      } catch {}
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => reject(new VolcAsrError(`火山语音识别超时（${timeoutMs}ms）`)));
    }, timeoutMs);
    timer.unref?.();

    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (c: Buffer | string) => (body += c.toString()));
      res.on('end', () => {
        let msg = body.slice(0, 200).trim();
        try {
          const j = JSON.parse(body);
          if (j?.error || j?.message) msg = String(j.error || j.message);
        } catch {}
        finish(() =>
          reject(
            new VolcAsrError(`火山识别握手失败 HTTP ${res.statusCode}：${msg || res.statusMessage || ''}`, {
              httpStatus: res.statusCode,
              authOrQuota: isAuthOrQuotaError(res.statusCode),
            }),
          ),
        );
      });
    });

    ws.on('error', (err) => {
      finish(() => reject(new VolcAsrError(`火山识别连接失败：${err.message}`)));
    });

    ws.on('open', () => {
      openMs = Date.now() - t0;
      try {
        ws.send(buildFullClientRequest(buildInitPayload({ uid: params.uid, audio: prepared.audio, hotwords: params.hotwords, streaming: false })));
        const chunkSize = 16000;
        if (prepared.data.length === 0) {
          ws.send(buildAudioChunkRequest(Buffer.alloc(0), true));
        } else {
          for (let off = 0; off < prepared.data.length; off += chunkSize) {
            const end = Math.min(off + chunkSize, prepared.data.length);
            ws.send(buildAudioChunkRequest(prepared.data.subarray(off, end), end >= prepared.data.length));
          }
        }
      } catch (err) {
        finish(() => reject(new VolcAsrError(`火山识别发送音频失败：${(err as Error).message}`)));
      }
    });

    ws.on('message', (raw) => {
      try {
        const frame = parseAsrServerFrame(Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer));
        if (frame.msgType === MSG_ERROR_RESP) {
          return finish(() =>
            reject(
              new VolcAsrError(`火山识别报错（${frame.errorCode ?? '?'}）：${frame.errorMessage}`, {
                code: frame.errorCode,
                authOrQuota: isAuthOrQuotaError(undefined, frame.errorCode),
              }),
            ),
          );
        }
        if (frame.text != null) lastText = frame.text;
        if (frame.isFinal) {
          finish(() =>
            resolve({
              text: lastText,
              elapsedMs: Date.now() - t0 + prepared.transcodeMs,
              openMs,
              transcodeMs: prepared.transcodeMs,
            }),
          );
        }
      } catch (err) {
        finish(() => reject(err instanceof VolcAsrError ? err : new VolcAsrError(`火山识别响应解析失败：${(err as Error).message}`)));
      }
    });

    ws.on('close', (code, reason) => {
      if (settled) return;
      if (lastText) {
        finish(() =>
          resolve({
            text: lastText,
            elapsedMs: Date.now() - t0 + prepared.transcodeMs,
            openMs,
            transcodeMs: prepared.transcodeMs,
          }),
        );
      } else {
        finish(() => reject(new VolcAsrError(`火山识别连接提前关闭（code=${code} ${reason?.toString() || ''}）`)));
      }
    });
  });
}

/** 整段音频云端识别（按住说话 / 桌面输入 / 重试）：走火山 bigmodel_nostream */
export async function transcribeVolc(cfg: VolcAsrSettings, params: VolcTranscribeParams): Promise<VolcTranscribeResult> {
  const prepared = await prepareAudioForVolc(params.buf, params.ext);
  try {
    return await runBatchOnce(cfg, prepared, params, false);
  } catch (err) {
    // 兼容把新版 API Key 填在 accessToken 栏里的情况：若 appToken 报 401 load grant，自动试一次 X-Api-Key
    if (cfg.authMode === 'appToken' && cfg.accessToken && err instanceof VolcAsrError && err.opts.httpStatus === 401) {
      return await runBatchOnce(cfg, prepared, params, true);
    }
    throw err;
  }
}

export interface VolcAsrStreamParams {
  uid?: string;
  hotwords?: string[];
  sampleRate?: number;
  timeoutMs?: number;
  /** 等终稿超时就报错（调用方会改走整段识别），不拿可能缺尾巴的半成品凑数 */
  strictFinal?: boolean;
  /** 火山服务端 VAD 静音判停窗口（ms，bigmodel_async 的 end_window_size） */
  endWindowMs?: number;
  /** 火山服务端触发 VAD 断句前的最短语音时长（ms，bigmodel_async 的 force_to_speech_time） */
  forceToSpeechMs?: number;
  onPartial?: (text: string, info?: { definite?: boolean }) => void;
  wsFactory?: VolcAsrWsFactory;
}

export interface VolcAsrStream {
  push(pcmChunk: Buffer): void;
  finish(): Promise<{ text: string; elapsedMs: number; afterEndMs: number; openMs: number }>;
  abort(): void;
}

/** 双向流式实时识别（通话模式）：边说话边向火山 bigmodel_async 推送 16kHz PCM，并实时回调 partial 字幕 */
export function createVolcAsrStream(cfg: VolcAsrSettings, params: VolcAsrStreamParams = {}): VolcAsrStream {
  const wsFactory = params.wsFactory ?? defaultWsFactory;
  const timeoutMs = params.timeoutMs ?? 20_000;
  const sampleRate = params.sampleRate ?? 16000;
  const t0 = Date.now();

  let opened = false;
  let ended = false;
  let endSent = false;
  let aborted = false;
  let settled = false;
  let openMs = 0;
  let endAt = 0;
  let lastText = '';
  let lastEmitted = '';
  let lastDefinite = false;
  const pendingChunks: Buffer[] = [];
  let finishResolve: ((r: { text: string; elapsedMs: number; afterEndMs: number; openMs: number }) => void) | null = null;
  let finishReject: ((e: Error) => void) | null = null;
  let earlyError: Error | null = null;
  let finishTimer: NodeJS.Timeout | undefined;

  const ws = wsFactory(cfg.streamEndpoint, buildAuthHeaders(cfg, false));

  let paceTimer: NodeJS.Timeout | undefined;

  const cleanup = () => {
    if (finishTimer) clearTimeout(finishTimer);
    finishTimer = undefined;
    if (paceTimer) clearTimeout(paceTimer);
    paceTimer = undefined;
    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
    } catch {}
  };

  const fail = (err: Error) => {
    if (settled) return;
    settled = true;
    cleanup();
    if (finishReject) finishReject(err);
    else earlyError = err;
  };

  const succeed = () => {
    if (settled) return;
    settled = true;
    const now = Date.now();
    cleanup();
    const res = {
      text: lastText,
      elapsedMs: now - t0,
      afterEndMs: endAt ? Math.max(0, now - endAt) : 0,
      openMs,
    };
    if (finishResolve) finishResolve(res);
  };

  const flushQueue = () => {
    if (!opened || settled || aborted) return;
    if (paceTimer && !ended) return;
    if (paceTimer && ended) {
      clearTimeout(paceTimer);
      paceTimer = undefined;
    }
    while (pendingChunks.length > 0) {
      const chunk = pendingChunks.shift()!;
      const isLast = ended && pendingChunks.length === 0;
      if (isLast) endSent = true;
      ws.send(buildAudioChunkRequest(chunk, isLast));
      // 建连期间积压了多包时适度平滑（每次隔 40ms），避免 0ms 突刺导致 bigmodel_async 提前切句号；end 后立刻发完
      if (!ended && pendingChunks.length > 0) {
        paceTimer = setTimeout(() => {
          paceTimer = undefined;
          flushQueue();
        }, 40);
        paceTimer.unref?.();
        return;
      }
    }
    if (ended && !endSent) {
      endSent = true;
      ws.send(buildAudioChunkRequest(Buffer.alloc(0), true));
    }
  };

  ws.on('unexpected-response', (_req, res) => {
    let body = '';
    res.on('data', (c: Buffer | string) => (body += c.toString()));
    res.on('end', () => {
      let msg = body.slice(0, 200).trim();
      try {
        const j = JSON.parse(body);
        if (j?.error || j?.message) msg = String(j.error || j.message);
      } catch {}
      fail(
        new VolcAsrError(`火山流式识别握手失败 HTTP ${res.statusCode}：${msg || res.statusMessage || ''}`, {
          httpStatus: res.statusCode,
          authOrQuota: isAuthOrQuotaError(res.statusCode),
        }),
      );
    });
  });

  ws.on('error', (err) => {
    fail(new VolcAsrError(`火山流式识别连接失败：${err.message}`));
  });

  ws.on('open', () => {
    if (aborted || settled) return cleanup();
    opened = true;
    openMs = Date.now() - t0;
    try {
      ws.send(
        buildFullClientRequest(
          buildInitPayload({
            uid: params.uid,
            audio: { format: 'pcm', codec: 'raw', rate: sampleRate, bits: 16, channel: 1 },
            hotwords: params.hotwords,
            streaming: true,
            endWindowMs: params.endWindowMs ?? 1200,
            forceToSpeechMs: params.forceToSpeechMs ?? 1200,
          }),
        ),
      );
      flushQueue();
    } catch (err) {
      fail(new VolcAsrError(`火山流式识别发送初始化失败：${(err as Error).message}`));
    }
  });

  ws.on('message', (raw) => {
    if (aborted || settled) return;
    try {
      const frame = parseAsrServerFrame(Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer));
      if (frame.msgType === MSG_ERROR_RESP) {
        return fail(
          new VolcAsrError(`火山流式识别报错（${frame.errorCode ?? '?'}）：${frame.errorMessage}`, {
            code: frame.errorCode,
            authOrQuota: isAuthOrQuotaError(undefined, frame.errorCode),
          }),
        );
      }
      if (frame.text != null) {
        lastText = frame.text;
        const changed = lastText !== lastEmitted;
        const definite = frame.definite === true;
        if (changed) lastDefinite = false;
        if (lastText && (changed || (definite && !lastDefinite))) {
          lastEmitted = lastText;
          lastDefinite = definite;
          params.onPartial?.(lastText, { definite });
        }
      }
      if (frame.isFinal && ended) {
        succeed();
      }
    } catch (err) {
      fail(err instanceof VolcAsrError ? err : new VolcAsrError(`火山流式识别响应解析失败：${(err as Error).message}`));
    }
  });

  ws.on('close', (code, reason) => {
    if (settled || aborted) return;
    if (ended && lastText) {
      succeed();
    } else {
      fail(new VolcAsrError(`火山流式识别连接提前关闭（code=${code} ${reason?.toString() || ''}）`));
    }
  });

  return {
    push(pcmChunk: Buffer) {
      if (aborted || ended || settled || !pcmChunk.length) return;
      pendingChunks.push(pcmChunk);
      flushQueue();
    },
    finish() {
      if (aborted) return Promise.reject(new VolcAsrError('流式识别已取消'));
      if (earlyError) return Promise.reject(earlyError);
      ended = true;
      endAt = Date.now();
      return new Promise((resolve, reject) => {
        finishResolve = resolve;
        finishReject = reject;
        finishTimer = setTimeout(() => {
          if (lastText && !params.strictFinal) succeed();
          else fail(new VolcAsrError(`火山流式识别等待终稿超时（${timeoutMs}ms）`));
        }, timeoutMs);
        finishTimer.unref?.();
        try {
          flushQueue();
        } catch (err) {
          fail(new VolcAsrError(`火山流式识别发送尾包失败：${(err as Error).message}`));
        }
      });
    },
    abort() {
      aborted = true;
      fail(new VolcAsrError('流式识别已取消'));
    },
  };
}
