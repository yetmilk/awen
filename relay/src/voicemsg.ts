// 语音消息、识别与朗读（relay 这边；server.ts 只接线）：
// - 原声存在 relay（DATA_DIR/voice/<账号>/<id>.<扩展名>），谁都能回听，不依赖电脑在线；
// - 识别双轨架构：
//   1. 服务端配置火山引擎凭证后，优先直连火山「流式语音识别 2.0」（volcasr.ts：按住说话走 bigmodel_nostream，通话走 bigmodel_async 实时双向流式），
//      彻底摆脱对电脑在线 / 本机 Whisper 的强依赖；
//   2. 未配置凭证或云端异常时，自动平滑回退到在线电脑的本机 Whisper（agent/src/voiceasr.ts）；
// - 朗读双轨架构：
//   1. 服务端配置火山引擎 / 豆包语音大模型凭证后，优先走云端 TTS（volctts.ts）；
//   2. 未配置凭证或云端异常时，自动平滑回退到在线电脑的本机 Kokoro 音色（agent/src/voicetts.ts）；
//   3. 两者都不可用时回 503 { fallback: true }，由网页改用手机 / 浏览器自带声音。
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import {
  DEFAULT_VOLC_ENDPOINT,
  DEFAULT_VOLC_RESOURCE_ID,
  DEFAULT_VOLC_SPEAKER,
  SPEAKER_RE,
  VolcTtsError,
  createVolcConfigLoader,
  publicVolcConfig,
  rateToSpeechRate,
  readVolcConfig,
  synthVolc,
  voicesFor,
  type VolcConfigRaw,
  type VolcTtsSettings,
} from './volctts';
import {
  VolcAsrError,
  createVolcAsrConfigLoader,
  createVolcAsrStream,
  pcmToWav,
  publicVolcAsrConfig,
  transcribeVolc,
  type VolcAsrSettings,
  type VolcAsrWsFactory,
} from './volcasr';
import type { VoiceTimings } from './voicetiming';
import { CallSpeakerManager, createCamppEmbedder, extractVoicedPcm, type SpeakerScoreResult } from './speakersv';
import { canEnrollZeroRegAnchor, decideProbeAction, isTrivialUtterance } from './voicefilter';

export interface VoiceMachine {
  name: string;
  online: boolean;
  asr: boolean;
  tts: boolean;
  call<T>(msg: { t: 'voice_asr'; data: string; ext: string; duration?: number } | { t: 'voice_tts'; text: string; voice?: string; rate?: number }, timeoutMs: number): Promise<T>;
}

export interface VoiceDeliverInput {
  id: string;
  dur: number;
  text: string;
  call: boolean;
  project?: string | null;
  turnId?: string;
  engine?: 'cloud' | 'local';
}

export interface VoiceDeps {
  dataDir: string;
  /** 这个账号的电脑（当前电脑排最前） */
  machines(acc: string): VoiceMachine[];
  /** 是否管理员（可读写云端语音凭证配置） */
  isAdmin?: (acc: string) => boolean;
  /** 覆盖火山部署配置文件路径（测试用） */
  volcConfigFile?: string;
  /** 覆盖环境变量（测试用） */
  env?: NodeJS.ProcessEnv;
  /** 覆盖火山 TTS 请求实现（测试用） */
  volcFetch?: typeof fetch;
  /** 覆盖火山 ASR WebSocket 工厂（测试用） */
  volcAsrWsFactory?: VolcAsrWsFactory;
  /** 动态热词（如用户项目名） */
  hotwords?: (acc: string) => string[];
  /** 是否支持通话热进程快答 */
  callFast?: (acc: string) => boolean;
  /** 当前通话使用的模型 ID */
  callModel?: (acc: string) => string | undefined;
  /** 通话开启/保活/结束：通知 Awen 预热或释放热进程 */
  onCallWarm?: (acc: string, active: boolean, ttlMs?: number, callId?: string) => { warmed: boolean; engine?: string; model?: string };
  /** 服务端转写完成后直接投递给 Awen（省去回前端再发 sup_send 的往返） */
  deliverCall?: (acc: string, input: VoiceDeliverInput) => { delivered: boolean; roundId?: string };
  /** 用户接着说的这句没听出内容：把前面拦着没回的那句现在就回（这一轮用 turnId 播报）；没有拦着的返回 false */
  resumeCall?: (acc: string, turnId: string) => boolean;
  /** 检查这一轮语音是否已在转写完成前被用户作废（挂断） */
  isTurnCanceled?: (acc: string, turnId: string) => boolean;
  /** 注入自定义说话人跟踪器（测试用）；未提供时默认启用 CAM++ ONNX */
  speakerManager?: CallSpeakerManager;
  /** 全链路耗时打点 */
  timings?: VoiceTimings;
  /** 覆盖通话流式终稿的等待上限（测试用） */
  streamFinalTimeoutMs?: number;
  /** 覆盖 TTS 前后端对齐超时参数（测试用） */
  ttsTimeouts?: Partial<TtsTimeoutConfig>;
  /** 是否已开启 LiveKit 实时通话（配了 LIVEKIT_API_KEY/SECRET 且火山 ASR/TTS 就绪） */
  livekitReady?: () => boolean;
}

/** 一段语音最多多大（60 秒 16kHz 单声道 WAV 约 1.9MB，留足余量） */
export const VOICE_MAX_BYTES = 6 * 1024 * 1024;
/** 原声留多久 */
const KEEP_MS = 90 * 24 * 3600_000;
const ASR_TIMEOUT_MS = 120_000;
const CLOUD_ASR_TIMEOUT_MS = 20_000;
/** 通话边说边转：说完后最多等这么久终稿（平时 0.3–2.6 秒），到点改走整段识别 */
const STREAM_FINAL_TIMEOUT_MS = 3500;
/** 流式那轮的结果留多久，给断线后改走整段上传的同一轮认领 */
const STREAM_TURN_KEEP_MS = 60_000;
const TTS_MAX_CHARS = 1500;
const TTS_CACHE_MAX = 400;
const CLOUD_COOLDOWN_AUTH_MS = 60_000;
const CLOUD_COOLDOWN_NET_MS = 30_000;

export interface TtsTimeoutConfig {
  /** 首句总预算（略短于前端首句响应头超时 10s） */
  firstTotalMs: number;
  /** 后续预取段总预算（略短于前端后续响应头超时 15s） */
  nextTotalMs: number;
  /** auto 且有在线本机可回退时，首句云端上限（留余量给本机回退） */
  firstAutoCloudMs: number;
  /** auto 且有在线本机可回退时，后续段云端上限 */
  nextAutoCloudMs: number;
  /** 云端失败后回退本机的最短保底预算 */
  minFallbackLocalMs: number;
}

export const DEFAULT_TTS_TIMEOUTS: TtsTimeoutConfig = {
  firstTotalMs: 9_000,
  nextTotalMs: 13_500,
  firstAutoCloudMs: 6_000,
  nextAutoCloudMs: 9_000,
  minFallbackLocalMs: 2_500,
};

const EXT = /^(webm|ogg|mp4|m4a|aac|wav|mp3|pcm)$/;
const MIME: Record<string, string> = {
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  mp4: 'audio/mp4',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  pcm: 'application/octet-stream',
};
const ID = /^[a-f0-9]{24}$/;

export interface VoiceMeta {
  id: string;
  ext: string;
  dur: number;
  at: number;
  text?: string;
}

export type TtsEnginePref = 'auto' | 'cloud' | 'local';

export interface TtsSynthOk {
  buf: Buffer;
  mime: string;
  engine: 'cloud' | 'local';
  voice: string;
  cacheHit: boolean;
  cloudMs?: number;
  localMs?: number;
  fallbackFrom?: 'cloud';
  cloudErr?: string;
}

export interface TtsSynthFail {
  error: string;
  aborted?: boolean;
  cloudMs?: number;
  localMs?: number;
  cloudErr?: string;
}

export interface TtsSynthOpts {
  first?: boolean;
  signal?: AbortSignal;
}

export interface AsrOk {
  text: string;
  engine: 'cloud' | 'local';
  asrMs: number;
  openMs?: number;
  transcodeMs?: number;
}

/** 转写失败的原因：offline 所有电脑都离线；noasr 在线的电脑都没装转文字 / 版本太旧；error 转的时候出错 */
export type AsrFail = { error: string; reason: 'offline' | 'noasr' | 'error' };

export function pickAsr(list: VoiceMachine[]): VoiceMachine | AsrFail {
  const on = list.filter((m) => m.online);
  if (!on.length) return { error: '电脑都离线，转不了文字；语音已经存好，电脑上线后再转', reason: 'offline' };
  const m = on.find((x) => x.asr);
  if (!m) return { error: `在线的电脑（${on.map((x) => x.name).join('、')}）没装转文字，或 Awen 电脑端版本太旧`, reason: 'noasr' };
  return m;
}

/** 转写出来的文字整理一下：去掉首尾空白、多余空格 */
export function cleanText(s: unknown): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 4000);
}

/** 拼进消息正文的语音标记（服务端直投与前端共用同一格式，与 voice.js MARK_RE 对齐） */
export function composeVoiceMessage(text: string, id: string, dur: number, call: boolean, engine?: 'cloud' | 'local'): string {
  const label = engine === 'cloud' ? '云端转写' : '电脑本地转写，可能有错字';
  const mark = `🎤 语音消息（${label}）[voice:${id} ${Math.max(1, Math.round(dur))}s${call ? ' 通话' : ''}]`;
  return `${String(text || '').trim() || '（这条语音没转成文字）'}\n\n${mark}`;
}

function accDir(root: string, acc: string): string {
  return path.join(root, crypto.createHash('sha256').update(acc).digest('hex').slice(0, 16));
}

async function readRaw(req: http.IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw Object.assign(new Error('录音太长了'), { status: 413 });
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

export function createVoice(deps: VoiceDeps) {
  const root = path.join(deps.dataDir, 'voice');
  const cacheDir = path.join(root, 'tts-cache');
  const uiCloudFile = path.join(root, 'tts-cloud.json');
  const env = deps.env ?? process.env;
  const speakerModelPath = env.VOICE_SPEAKER_MODEL || path.join(deps.dataDir, 'models', 'campplus.onnx');
  const speakerProfileDir = path.join(root, 'speaker-profiles');
  const speakerManager =
    deps.speakerManager ??
    new CallSpeakerManager(
      createCamppEmbedder({
        modelPath: speakerModelPath,
        autoDownload: env.VOICE_SPEAKER_AUTO_DOWNLOAD !== '0',
      }),
      Date.now,
      speakerProfileDir,
    );
  const ttsTimeouts: TtsTimeoutConfig = { ...DEFAULT_TTS_TIMEOUTS, ...deps.ttsTimeouts };
  const volcLoader = createVolcConfigLoader({
    uiFile: uiCloudFile,
    deployFile: deps.volcConfigFile,
    env: deps.env,
  });
  const volcAsrLoader = createVolcAsrConfigLoader({
    uiFile: uiCloudFile,
    deployFile: deps.volcConfigFile,
    env: deps.env,
  });

  // TTS 云端失败退避
  let cloudCooldownUntil = 0;
  let cloudCooldownStamp = '';
  let cloudConsecFails = 0;
  let cloudLastError = '';

  // ASR 云端失败退避（独立于 TTS）
  let asrCloudCooldownUntil = 0;
  let asrCloudCooldownStamp = '';
  let asrCloudConsecFails = 0;
  let asrCloudLastError = '';

  function resetCloudCooldown() {
    cloudCooldownUntil = 0;
    cloudConsecFails = 0;
    cloudLastError = '';
    cloudCooldownStamp = volcLoader.stamp();
    asrCloudCooldownUntil = 0;
    asrCloudConsecFails = 0;
    asrCloudLastError = '';
    asrCloudCooldownStamp = volcAsrLoader.stamp();
  }

  function syncCloudCooldown() {
    const cur = volcLoader.stamp();
    if (cur !== cloudCooldownStamp) {
      cloudCooldownStamp = cur;
      cloudCooldownUntil = 0;
      cloudConsecFails = 0;
      cloudLastError = '';
    }
    const asrCur = volcAsrLoader.stamp();
    if (asrCur !== asrCloudCooldownStamp) {
      asrCloudCooldownStamp = asrCur;
      asrCloudCooldownUntil = 0;
      asrCloudConsecFails = 0;
      asrCloudLastError = '';
    }
  }

  function noteAsrCloudFail(err: unknown) {
    const msg = (err as Error)?.message || '云端语音识别失败';
    const isVolc = err instanceof VolcAsrError;
    if (isVolc && err.opts.unsupportedFormat) {
      // 格式转码缺失（如无 ffmpeg）不算云端故障，不触发退避
      return msg;
    }
    const authOrQuota = isVolc ? !!err.opts.authOrQuota : false;
    asrCloudConsecFails += 1;
    asrCloudLastError = msg;
    if (authOrQuota) asrCloudCooldownUntil = Date.now() + CLOUD_COOLDOWN_AUTH_MS;
    else if (asrCloudConsecFails >= 2) asrCloudCooldownUntil = Date.now() + CLOUD_COOLDOWN_NET_MS;
    return msg;
  }

  // 流式单独计数：流式卡住不代表整段识别也坏了，不能连带把整段那条路停掉
  let streamConsecFails = 0;
  let streamCooldownUntil = 0;
  function noteStreamFail(err: unknown) {
    if (err instanceof VolcAsrError && err.opts.authOrQuota) return noteAsrCloudFail(err);
    if (++streamConsecFails >= 2) streamCooldownUntil = Date.now() + CLOUD_COOLDOWN_NET_MS;
    return (err as Error)?.message || '云端流式识别失败';
  }

  function noteAsrCloudOk() {
    asrCloudConsecFails = 0;
    asrCloudCooldownUntil = 0;
    asrCloudLastError = '';
  }

  const metaPath = (acc: string, id: string) => path.join(accDir(root, acc), `${id}.json`);
  function readMeta(acc: string, id: string): VoiceMeta | undefined {
    if (!ID.test(id)) return undefined;
    try {
      return JSON.parse(fs.readFileSync(metaPath(acc, id), 'utf8'));
    } catch {
      return undefined;
    }
  }
  function writeMeta(acc: string, m: VoiceMeta) {
    fs.writeFileSync(metaPath(acc, m.id), JSON.stringify(m));
  }

  /** 存一段原声，返回记录 */
  function save(acc: string, buf: Buffer, ext: string, dur: number, now = Date.now()): VoiceMeta {
    if (!EXT.test(ext)) throw Object.assign(new Error('录音格式不对'), { status: 400 });
    if (!buf.length) throw Object.assign(new Error('录音是空的'), { status: 400 });
    const dir = accDir(root, acc);
    fs.mkdirSync(dir, { recursive: true });
    const m: VoiceMeta = { id: crypto.randomBytes(12).toString('hex'), ext, dur: Math.max(1, Math.min(600, Math.round(dur) || 1)), at: now };
    fs.writeFileSync(path.join(dir, `${m.id}.${ext}`), buf);
    writeMeta(acc, m);
    return m;
  }

  async function asrCloud(acc: string, m: VoiceMeta, buf: Buffer, cfg: VolcAsrSettings): Promise<AsrOk | { error: string }> {
    try {
      const uid = `awen-${crypto.createHash('sha256').update(acc).digest('hex').slice(0, 12)}`;
      const r = await transcribeVolc(cfg, {
        buf,
        ext: m.ext,
        uid,
        hotwords: deps.hotwords?.(acc),
        timeoutMs: CLOUD_ASR_TIMEOUT_MS,
        wsFactory: deps.volcAsrWsFactory,
      });
      noteAsrCloudOk();
      const text = cleanText(r.text);
      writeMeta(acc, { ...m, text });
      return { text, engine: 'cloud', asrMs: r.elapsedMs, openMs: r.openMs, transcodeMs: r.transcodeMs };
    } catch (err) {
      return { error: noteAsrCloudFail(err) };
    }
  }

  async function asrLocal(acc: string, m: VoiceMeta, buf: Buffer): Promise<AsrOk | AsrFail> {
    const pick = pickAsr(deps.machines(acc));
    if ('reason' in pick) return pick;
    const t0 = Date.now();
    try {
      const r = await pick.call<{ text?: string }>({ t: 'voice_asr', data: buf.toString('base64'), ext: m.ext, duration: m.dur }, ASR_TIMEOUT_MS);
      const text = cleanText(r?.text);
      writeMeta(acc, { ...m, text });
      return { text, engine: 'local', asrMs: Date.now() - t0 };
    } catch (err) {
      return { error: `${pick.name} 转文字失败：${(err as Error).message}`, reason: 'error' };
    }
  }

  /** 双轨转文字：优先火山云端流式识别 2.0（不依赖电脑在线），未配或异常自动平滑回退在线电脑本机 Whisper */
  async function asr(acc: string, m: VoiceMeta): Promise<AsrOk | AsrFail> {
    syncCloudCooldown();
    const buf = fs.readFileSync(path.join(accDir(root, acc), `${m.id}.${m.ext}`));
    const cfg = volcAsrLoader.get().settings;
    let cloudErr = '';

    if (cfg && Date.now() >= asrCloudCooldownUntil) {
      const r = await asrCloud(acc, m, buf, cfg);
      if (!('error' in r)) return r;
      cloudErr = r.error;
      console.warn(`[voice] 火山云端识别失败，自动回退本机 Whisper：${cloudErr}`);
    } else if (cfg && asrCloudLastError) {
      cloudErr = asrCloudLastError;
    }

    const local = await asrLocal(acc, m, buf);
    if (!('reason' in local)) return local;
    if (cloudErr) {
      return {
        error: `云端识别失败（${cloudErr}），且${local.error}`,
        reason: local.reason,
      };
    }
    return local;
  }

  function writeCache(key: string, ext: 'mp3' | 'wav', buf: Buffer) {
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      const tmp = path.join(cacheDir, `.${key}.${process.pid}.${Date.now()}.tmp`);
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, path.join(cacheDir, `${key}.${ext}`));
      pruneCache();
    } catch {}
  }

  async function synthCloud(
    acc: string,
    text: string,
    voice: string,
    rate: number,
    cfg: VolcTtsSettings,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<TtsSynthOk | { error: string; authOrQuota?: boolean; aborted?: boolean; cloudMs: number }> {
    if (signal?.aborted) return { error: '客户端已取消', aborted: true, cloudMs: 0 };
    const speaker = voice !== 'default' && SPEAKER_RE.test(voice) ? voice : cfg.speaker;
    const speechRate = rateToSpeechRate(rate);
    const key = crypto.createHash('sha256').update(`v3\0cloud\0${cfg.resourceId}\0${speaker}\0${speechRate}\0${text}`).digest('hex').slice(0, 32);
    const cachedFile = path.join(cacheDir, `${key}.mp3`);
    if (fs.existsSync(cachedFile)) {
      return { buf: fs.readFileSync(cachedFile), mime: 'audio/mpeg', engine: 'cloud', voice: speaker, cacheHit: true, cloudMs: 0 };
    }
    const t0 = Date.now();
    try {
      const uid = `awen-${crypto.createHash('sha256').update(acc).digest('hex').slice(0, 12)}`;
      const r = await synthVolc(cfg, { text, speaker, rate, uid, timeoutMs, signal }, deps.volcFetch);
      writeCache(key, 'mp3', r.buf);
      cloudConsecFails = 0;
      cloudCooldownUntil = 0;
      cloudLastError = '';
      return { buf: r.buf, mime: r.mime, engine: 'cloud', voice: r.speaker, cacheHit: false, cloudMs: r.elapsedMs };
    } catch (err) {
      const cloudMs = Date.now() - t0;
      const isVolc = err instanceof VolcTtsError;
      if ((isVolc && err.opts.aborted) || signal?.aborted) {
        return { error: '客户端已取消', aborted: true, cloudMs };
      }
      const msg = (err as Error).message || '云端语音合成失败';
      const authOrQuota = isVolc ? !!err.opts.authOrQuota : false;
      cloudConsecFails += 1;
      cloudLastError = msg;
      if (authOrQuota) cloudCooldownUntil = Date.now() + CLOUD_COOLDOWN_AUTH_MS;
      else if (cloudConsecFails >= 2) cloudCooldownUntil = Date.now() + CLOUD_COOLDOWN_NET_MS;
      return { error: msg, authOrQuota, cloudMs };
    }
  }

  async function synthLocal(
    acc: string,
    text: string,
    voice: string,
    rate: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<TtsSynthOk | { error: string; aborted?: boolean; localMs: number }> {
    if (signal?.aborted) return { error: '客户端已取消', aborted: true, localMs: 0 };
    // 豆包音色 ID 不应污染本机 Kokoro 缓存 key
    const localVoice = voice === 'default' || /_bigtts$|^zh_|^en_|^S_/.test(voice) ? 'default' : voice;
    const key = crypto.createHash('sha256').update(`v3\0local\0${localVoice}\0${rate}\0${text}`).digest('hex').slice(0, 32);
    for (const [ext, mime] of [['wav', 'audio/wav'], ['mp3', 'audio/mpeg']] as const) {
      const f = path.join(cacheDir, `${key}.${ext}`);
      if (fs.existsSync(f)) return { buf: fs.readFileSync(f), mime, engine: 'local', voice: localVoice, cacheHit: true, localMs: 0 };
    }
    const m = deps.machines(acc).find((x) => x.online && x.tts);
    if (!m) return { error: '在线的电脑都没装本机音色', localMs: 0 };
    const t0 = Date.now();
    let onAbort: (() => void) | undefined;
    try {
      const callPromise = m.call<{ data?: string; mime?: string }>({ t: 'voice_tts', text, voice: localVoice, rate }, timeoutMs);
      // 前端取消时立刻退出等待，避免挂起；后台若稍后返回错误也吞掉防止 unhandledRejection
      callPromise.catch(() => {});
      const r = signal
        ? await new Promise<{ data?: string; mime?: string }>((resolve, reject) => {
            if (signal.aborted) return reject(Object.assign(new Error('客户端已取消'), { aborted: true }));
            onAbort = () => reject(Object.assign(new Error('客户端已取消'), { aborted: true }));
            signal.addEventListener('abort', onAbort, { once: true });
            callPromise.then(resolve, reject);
          })
        : await callPromise;
      const localMs = Date.now() - t0;
      const buf = Buffer.from(String(r?.data ?? ''), 'base64');
      if (!buf.length) return { error: '没合成出声音', localMs };
      const mime = r?.mime === 'audio/wav' ? 'audio/wav' : 'audio/mpeg';
      writeCache(key, mime === 'audio/wav' ? 'wav' : 'mp3', buf);
      return { buf, mime, engine: 'local', voice: localVoice, cacheHit: false, localMs };
    } catch (err) {
      const localMs = Date.now() - t0;
      if ((err as { aborted?: boolean })?.aborted || signal?.aborted) {
        return { error: '客户端已取消', aborted: true, localMs };
      }
      return { error: `${m.name} 合成失败：${(err as Error).message}`, localMs };
    } finally {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  /** 双轨朗读：auto 优先火山豆包云端（配置了且未退避），失败或未配时平滑回退电脑本机 Kokoro，超时预算与前端对齐 */
  async function synth(
    acc: string,
    text: string,
    voice: string,
    rate: number,
    engine: TtsEnginePref = 'auto',
    opts: TtsSynthOpts = {},
  ): Promise<TtsSynthOk | TtsSynthFail> {
    const first = !!opts.first;
    const signal = opts.signal;
    if (signal?.aborted) return { error: '客户端已取消', aborted: true };

    syncCloudCooldown();
    const volcState = volcLoader.get();
    const cfg = volcState.settings;
    const totalBudgetMs = first ? ttsTimeouts.firstTotalMs : ttsTimeouts.nextTotalMs;

    if (engine === 'cloud') {
      if (!cfg) return { error: volcState.problem || '服务端还没配置火山豆包语音凭证' };
      const r = await synthCloud(acc, text, voice, rate, cfg, totalBudgetMs, signal);
      return 'error' in r ? { error: r.error, aborted: r.aborted, cloudMs: r.cloudMs } : r;
    }

    if (engine === 'local') {
      return synthLocal(acc, text, voice, rate, totalBudgetMs, signal);
    }

    // auto 模式：有在线本机可回退时给云端留短预算（首句 6s / 后续 9s），余量留给本机回退；无本机时给足云端预算
    const hasLocal = deps.machines(acc).some((x) => x.online && x.tts);
    const autoCloudMs = first ? ttsTimeouts.firstAutoCloudMs : ttsTimeouts.nextAutoCloudMs;
    const cloudTimeoutMs = hasLocal ? Math.min(autoCloudMs, totalBudgetMs) : totalBudgetMs;

    let cloudErr = '';
    let cloudMs: number | undefined;
    if (cfg && Date.now() >= cloudCooldownUntil) {
      const r = await synthCloud(acc, text, voice, rate, cfg, cloudTimeoutMs, signal);
      if (!('error' in r)) return r;
      cloudMs = r.cloudMs;
      if (r.aborted || signal?.aborted) return { error: '客户端已取消', aborted: true, cloudMs };
      cloudErr = r.error;
      console.warn(`[voice] 豆包云端朗读失败，自动回退本机音色：${cloudErr}`);
    } else if (cfg && cloudLastError) {
      cloudErr = cloudLastError;
    }

    if (signal?.aborted) return { error: '客户端已取消', aborted: true, cloudMs };
    if (!hasLocal) {
      return {
        error: cloudErr ? `云端朗读失败（${cloudErr}），且在线的电脑都没装本机音色` : '在线的电脑都没装本机音色',
        cloudMs,
        ...(cloudErr ? { cloudErr } : {}),
      };
    }

    const localBudgetMs = Math.min(totalBudgetMs, Math.max(ttsTimeouts.minFallbackLocalMs, totalBudgetMs - (cloudMs ?? 0)));
    const local = await synthLocal(acc, text, voice, rate, localBudgetMs, signal);
    if (!('error' in local)) {
      return {
        ...local,
        ...(cloudMs !== undefined ? { cloudMs } : {}),
        ...(cloudErr ? { fallbackFrom: 'cloud' as const, cloudErr } : {}),
      };
    }
    if (local.aborted || signal?.aborted) {
      return { error: '客户端已取消', aborted: true, cloudMs, localMs: local.localMs };
    }
    return {
      error: cloudErr ? `云端朗读失败（${cloudErr}），且${local.error}` : local.error,
      cloudMs,
      localMs: local.localMs,
      ...(cloudErr ? { cloudErr } : {}),
    };
  }

  function pruneCache() {
    try {
      const files = fs
        .readdirSync(cacheDir)
        .filter((n) => !n.startsWith('.'))
        .map((n) => ({ n, t: fs.statSync(path.join(cacheDir, n)).mtimeMs }));
      if (files.length <= TTS_CACHE_MAX) return;
      files.sort((a, b) => a.t - b.t);
      for (const f of files.slice(0, files.length - TTS_CACHE_MAX)) fs.rmSync(path.join(cacheDir, f.n), { force: true });
    } catch {}
  }

  /** 删掉放太久的原声 */
  function prune(now = Date.now()) {
    let dirs: string[] = [];
    try {
      dirs = fs.readdirSync(root).filter((d) => d !== 'tts-cache' && d !== 'tts-cloud.json' && d !== 'speaker-profiles');
    } catch {
      return;
    }
    for (const d of dirs) {
      const dir = path.join(root, d);
      try {
        if (!fs.statSync(dir).isDirectory()) continue;
        for (const n of fs.readdirSync(dir)) {
          const f = path.join(dir, n);
          if (now - fs.statSync(f).mtimeMs > KEEP_MS) fs.rmSync(f, { force: true });
        }
      } catch {}
    }
  }

  function send(res: http.ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  function sendAudio(req: http.IncomingMessage, res: http.ServerResponse, buf: Buffer, mime: string, extraHeaders: Record<string, string> = {}) {
    // Safari 播放音频要 Range
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(0, buf.length - Number(range[2]));
      let end = range[1] && range[2] ? Number(range[2]) : buf.length - 1;
      end = Math.min(end, buf.length - 1);
      if (start > end || start >= buf.length) {
        res.writeHead(416, { 'content-range': `bytes */${buf.length}` });
        return res.end();
      }
      res.writeHead(206, { ...extraHeaders, 'content-type': mime, 'content-range': `bytes ${start}-${end}/${buf.length}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1, 'cache-control': 'private, max-age=86400' });
      return res.end(req.method === 'HEAD' ? undefined : buf.subarray(start, end + 1));
    }
    res.writeHead(200, { ...extraHeaders, 'content-type': mime, 'accept-ranges': 'bytes', 'content-length': buf.length, 'cache-control': 'private, max-age=86400' });
    res.end(req.method === 'HEAD' ? undefined : buf);
  }

  // ---------------- 通话实时双向流式识别 WS (/api/voice/asr-stream) ----------------
  const asrStreamWss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  // 同一轮语音可能既走流式又补传整段（手机断线、等不及）：只能投递一次。
  const streamTurns = new Map<string, { supersede(): void; final?: Record<string, unknown> }>();
  const turnKey = (acc: string, turnId: string) => `${acc}|${turnId}`;

  function handleAsrUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, url: URL, acc: string) {
    asrStreamWss.handleUpgrade(req, socket, head, (ws) => {
      syncCloudCooldown();
      const isCall = url.searchParams.get('call') !== '0';
      let isDirect = url.searchParams.get('direct') === '1';
      const rawProj = url.searchParams.get('project');
      const project = rawProj ? rawProj : null;
      const pace = url.searchParams.get('pace') || 'natural';
      const endWindowMs = pace === 'fast' ? 800 : pace === 'ptt' ? 1800 : 1200;
      const forceToSpeechMs = pace === 'fast' ? 900 : 1200;
      const turnId = (url.searchParams.get('turnId') || crypto.randomUUID()).slice(0, 64);
      const callId = (url.searchParams.get('callId') || '').slice(0, 64);
      let isProbe = url.searchParams.get('mode') === 'probe';
      const probePhase: 'think' | 'speak' = url.searchParams.get('phase') === 'speak' ? 'speak' : 'think';
      const forceEnroll = url.searchParams.get('enroll') === '1' || pace === 'ptt';
      const sampleRate = Math.max(8000, Math.min(48000, Number(url.searchParams.get('rate')) || 16000));
      const cfg = volcAsrLoader.get().settings;
      const uid = `awen-${crypto.createHash('sha256').update(acc).digest('hex').slice(0, 12)}`;

      const sendJson = (obj: Record<string, unknown>) => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify(obj));
          } catch {}
        }
      };

      const pcmParts: Buffer[] = [];
      let totalBytes = 0;
      let finishing = false;
      let canceled = false;
      let lastPartial = '';
      const startedAt = Date.now();
      if (!isProbe) {
        deps.timings?.begin(acc, turnId, { call: isCall, direct: isDirect, ext: 'wav', asrStream: true });
      }

      // 后台探测（probe）状态：按有效语音时长检查点实时跑 CAM++ 声纹 + 文字综合判断
      const probeCheckpoints = probePhase === 'speak' ? [0.45, 0.70, 1.0, 1.4] : [0.50, 0.85, 1.3];
      let probeCheckIdx = 0;
      let probeChecking = false;
      let probeDecided = false;
      let lastProbeScore: SpeakerScoreResult | null = null;

      const evalProbe = async (isFinal = false) => {
        if (!isProbe || canceled || finishing || probeDecided) return;
        if (probeChecking && !isFinal) return;
        probeChecking = true;
        try {
          const pcmBuf = Buffer.concat(pcmParts);
          const sr = await speakerManager.score(acc, callId, pcmBuf, sampleRate);
          lastProbeScore = sr;
          if (!isProbe || canceled || finishing || probeDecided) return;
          const dec = decideProbeAction({
            phase: probePhase,
            verdict: sr.verdict,
            score: sr.score,
            voicedSec: sr.voicedSec,
            text: lastPartial,
            final: isFinal,
          });
          if (dec.action === 'interrupt' || dec.action === 'ignore') {
            probeDecided = true;
          }
          sendJson({
            t: 'speaker',
            action: dec.action,
            reason: dec.reason,
            verdict: sr.verdict,
            score: sr.score,
            voicedSec: sr.voicedSec,
            inferMs: sr.inferMs,
            text: lastPartial,
          });
        } catch {
          // 声纹异常时不阻塞通话
        } finally {
          probeChecking = false;
        }
      };

      const volcStream =
        cfg && Date.now() >= Math.max(asrCloudCooldownUntil, streamCooldownUntil)
          ? createVolcAsrStream(cfg, {
              uid,
              hotwords: deps.hotwords?.(acc),
              sampleRate,
              timeoutMs: deps.streamFinalTimeoutMs ?? STREAM_FINAL_TIMEOUT_MS,
              strictFinal: true,
              endWindowMs,
              forceToSpeechMs,
              wsFactory: deps.volcAsrWsFactory,
              onPartial: (text, info) => {
                lastPartial = text;
                sendJson({ t: 'partial', text, ...(info?.definite ? { definite: true } : {}) });
                // 探测模式拿到新文字时，若已有足够音频立即复核一次，加速确认打断/忽略
                if (isProbe && !probeDecided && totalBytes >= sampleRate * 2 * 0.42) {
                  void evalProbe(false);
                }
              },
            })
          : null;

      sendJson({ t: 'ready', turnId, engine: volcStream ? 'cloud' : 'local', hasAnchor: callId ? speakerManager.hasAnchor(acc, callId) : false });

      const key = turnKey(acc, turnId);
      let answered = false; // 已经给手机回过结果（含报错、空录音）
      const turn: { supersede(): void; final?: Record<string, unknown> } = {
        supersede() {
          canceled = true;
          volcStream?.abort();
        },
      };
      streamTurns.set(key, turn);

      const cleanup = () => {
        if (!finishing) {
          canceled = true;
          volcStream?.abort();
        }
      };

      ws.on('close', (code) => {
        if (!canceled && !answered && !isProbe) {
          console.warn(`[voice] 通话流式连接断开 t=${turnId.slice(0, 8)} code=${code} ${finishing ? '等终稿时' : '说话中'} 已收 ${Math.round(totalBytes / (sampleRate * 2) * 10) / 10}s 连了 ${Date.now() - startedAt}ms`);
        }
        cleanup();
        setTimeout(() => {
          if (streamTurns.get(key) === turn) streamTurns.delete(key);
        }, STREAM_TURN_KEEP_MS).unref();
      });
      ws.on('error', cleanup);

      ws.on('message', async (data, isBinary) => {
        if (canceled) return;
        if (!isBinary) {
          let msg: any;
          try {
            msg = JSON.parse(data.toString('utf8'));
          } catch {
            return;
          }
          if (msg?.t === 'cancel') {
            canceled = true;
            volcStream?.abort();
            try {
              ws.close();
            } catch {}
            return;
          }
          // probe 模式：前端确认是主说话人插话/补充，直接把当前 WS 升级为正式发言流（零重启、零丢字）
          if (msg?.t === 'promote' && isProbe) {
            isProbe = false;
            probeDecided = true;
            if (msg.direct === true) isDirect = true;
            deps.timings?.begin(acc, turnId, { call: isCall, direct: isDirect, ext: 'wav', asrStream: true });
            sendJson({ t: 'promoted', turnId });
            return;
          }
          // probe 模式：前端检测到声音停了，要求立刻做一次最终判定
          if (msg?.t === 'probe_final' && isProbe) {
            await evalProbe(true);
            return;
          }
          if (finishing || msg?.t !== 'end') return;
        } else {
          if (finishing) return;
          const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          if (!chunk.length) return;
          if (totalBytes + chunk.length > VOICE_MAX_BYTES - 44) {
            sendJson({ t: 'error', error: '录音太长了' });
            ws.close();
            return;
          }
          totalBytes += chunk.length;
          pcmParts.push(chunk);
          volcStream?.push(chunk);
          // 探测模式：到达检查点立即触发声纹推理
          if (isProbe && !probeDecided && probeCheckIdx < probeCheckpoints.length) {
            const rawSec = totalBytes / (sampleRate * 2);
            if (rawSec >= probeCheckpoints[probeCheckIdx]) {
              const { voicedSec } = extractVoicedPcm(Buffer.concat(pcmParts), sampleRate);
              if (voicedSec >= probeCheckpoints[probeCheckIdx]) {
                probeCheckIdx++;
                void evalProbe(false);
              }
            }
          }
          return;
        }
        finishing = true;
        // 这句没内容（没听清 / 旁人 / 识别失败）：前面还有一句没回的话，现在就回它
        const resumed = () => (isCall && isDirect && deps.resumeCall?.(acc, turnId) ? { resumed: true } : {});
        const endAt = Date.now();
        sendJson({ t: 'ack', ...(volcStream ? {} : { slow: true }) });
        const pcm = Buffer.concat(pcmParts);
        const durSec = Math.max(1, Math.round((pcm.length / (sampleRate * 2)) * 10) / 10);
        if (!pcm.length) {
          volcStream?.abort();
          answered = true;
          sendJson({ t: 'final', id: '', dur: 0, text: '', engine: volcStream ? 'cloud' : 'local', asrMs: 0, delivered: false, turnId, ...resumed() });
          ws.close();
          return;
        }

        // 并行启动整段声纹核验（仅 8–25ms，与火山流式收口并行，零额外延迟）
        const speakerPromise: Promise<SpeakerScoreResult | null> =
          isCall && callId && !forceEnroll && speakerManager.hasAnchor(acc, callId)
            ? speakerManager.score(acc, callId, pcm, sampleRate).catch(() => null)
            : Promise.resolve(null);

        const wav = pcmToWav(pcm, sampleRate, 1, 16);
        const meta = save(acc, wav, 'wav', durSec);

        let text = '';
        let engine: 'cloud' | 'local' = 'cloud';
        let asrMs = 0;
        let openMs: number | undefined;
        let afterEndMs: number | undefined;
        let errText = '';
        let errReason: AsrFail['reason'] | undefined;
        let fallback: string | undefined;
        let streamWaitMs: number | undefined;

        if (volcStream) {
          try {
            const r = await volcStream.finish();
            noteAsrCloudOk();
            streamConsecFails = 0;
            streamCooldownUntil = 0;
            text = cleanText(r.text);
            engine = 'cloud';
            asrMs = r.afterEndMs || Date.now() - endAt;
            openMs = r.openMs;
            afterEndMs = r.afterEndMs;
            writeMeta(acc, { ...meta, text });
          } catch (err) {
            if (canceled) {
              try {
                ws.close();
              } catch {}
              return;
            }
            const cloudMsg = noteStreamFail(err);
            streamWaitMs = Date.now() - endAt;
            fallback = cloudMsg;
            console.warn(`[voice] 火山流式识别异常 t=${turnId.slice(0, 8)}，等了 ${streamWaitMs}ms，自动回退整段识别/本机 Whisper：${cloudMsg}`);
            sendJson({ t: 'fallback' });
            const fb = await asr(acc, meta);
            if ('reason' in fb && lastPartial) {
              // 整段也没成：有流式的半成品就先用它，总比让人重说强
              text = cleanText(lastPartial);
              asrMs = Date.now() - endAt;
              writeMeta(acc, { ...meta, text });
            } else if ('reason' in fb) {
              errText = `云端流式识别失败（${cloudMsg}），且${fb.error}`;
              errReason = fb.reason;
            } else {
              text = fb.text;
              engine = fb.engine;
              asrMs = fb.asrMs;
              openMs = fb.openMs;
            }
          }
        } else {
          const fb = await asr(acc, meta);
          if ('reason' in fb) {
            errText = fb.error;
            errReason = fb.reason;
          } else {
            text = fb.text;
            engine = fb.engine;
            asrMs = fb.asrMs;
            openMs = fb.openMs;
          }
        }

        if (canceled || deps.isTurnCanceled?.(acc, turnId)) {
          try {
            ws.close();
          } catch {}
          return;
        }

        if (errText) {
          deps.timings?.markAsr(turnId, { asrMs: Date.now() - endAt, asrEngine: engine, asrStream: !!volcStream, bytes: wav.length, durSec, fallback, streamWaitMs, ok: false, error: errText });
          answered = true;
          sendJson({ t: 'final', id: meta.id, dur: meta.dur, error: errText, reason: errReason, turnId, ...resumed() });
          ws.close();
          return;
        }

        // 核对声纹判定：listen/hear 正常发言若确认是旁人，静默丢弃不投递给 Awen
        const spk = (await speakerPromise) ?? lastProbeScore;
        if (isCall && callId && !forceEnroll && spk && spk.verdict === 'bystander') {
          console.log(`[voice] 拦截旁人发言 t=${turnId.slice(0, 8)} score=${spk.score} maxWin=${spk.maxWinScore ?? spk.score} voiced=${spk.voicedSec}s`);
          deps.timings?.markAsr(turnId, {
            asrMs,
            asrEngine: engine,
            asrStream: !!volcStream && engine === 'cloud' && !fallback,
            bytes: wav.length,
            durSec,
            textLen: text.length,
            speakerScore: spk.score,
            speakerVerdict: spk.verdict,
            ok: true,
          });
          answered = true;
          sendJson({
            t: 'final',
            id: meta.id,
            dur: meta.dur,
            text: '',
            ignored: true,
            reason: 'bystander',
            speakerScore: spk.score,
            speakerVerdict: spk.verdict,
            delivered: false,
            turnId,
            ...resumed(),
          });
          ws.close();
          return;
        }

        // 首句建锚（需通过零注册门限）/ 主说话人缓慢更新锚点 / 按住说或手动打断强制重锚（已录固定声纹时不漂移）
        if (isCall && callId && text && !isTrivialUtterance(text) && !speakerManager.hasFixedProfile(acc)) {
          const hadAnchor = speakerManager.hasAnchor(acc, callId);
          if (forceEnroll || spk?.verdict === 'primary') {
            void speakerManager.enrollOrUpdate(acc, callId, pcm, sampleRate, forceEnroll).catch(() => {});
          } else if (!hadAnchor) {
            const { voicedSec, rms } = extractVoicedPcm(pcm, sampleRate);
            if (canEnrollZeroRegAnchor({ text, voicedSec, voicedRms: rms, forceEnroll: false }).allow) {
              void speakerManager.enrollOrUpdate(acc, callId, pcm, sampleRate, false).catch(() => {});
            }
          }
        }

        let delivered = false;
        let roundId: string | undefined;

        if (isDirect && text && deps.deliverCall && !canceled && !deps.isTurnCanceled?.(acc, turnId)) {
          deps.timings?.markDelivered(turnId);
          const del = deps.deliverCall(acc, { id: meta.id, dur: meta.dur, text, call: isCall, project, turnId, engine });
          delivered = del.delivered;
          roundId = del.roundId;
        }

        deps.timings?.markAsr(turnId, {
          asrMs,
          asrEngine: engine,
          asrStream: !!volcStream && engine === 'cloud' && !fallback,
          fallback,
          streamWaitMs,
          asrOpenMs: openMs,
          asrAfterEndMs: afterEndMs,
          bytes: wav.length,
          durSec,
          textLen: text.length,
          ...(spk ? { speakerScore: spk.score, speakerVerdict: spk.verdict } : {}),
          ok: true,
        });

        const final = {
          t: 'final',
          id: meta.id,
          dur: meta.dur,
          text,
          engine,
          asrMs,
          afterEndMs,
          totalStreamMs: Date.now() - startedAt,
          delivered,
          roundId,
          turnId,
          ...(text ? {} : resumed()),
          ...(spk ? { speakerScore: spk.score, speakerVerdict: spk.verdict } : {}),
        };
        turn.final = final;
        answered = true;
        sendJson(final);
        ws.close();
      });
    });
  }

  /** /api/voice*：处理了返回 true */
  async function handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, acc: string): Promise<boolean> {
    const p = url.pathname;
    if (!p.startsWith('/api/voice')) return false;
    const route = `${req.method} ${p}`;
    try {
      // 网页：语音识别、朗读能力（火山云端优先 / 在线电脑本机兜底）
      if (route === 'GET /api/voice/caps') {
        const list = deps.machines(acc);
        const pick = pickAsr(list);
        const volcState = volcLoader.get();
        const volcAsrState = volcAsrLoader.get();
        const asrCloudReady = !!volcAsrState.settings;
        const asrLocalReady = !('reason' in pick);
        const ttsCloud = !!volcState.settings;
        const ttsLocal = list.some((m) => m.online && m.tts);
        return send(res, 200, {
          asr: asrCloudReady || asrLocalReady,
          asrCloud: asrCloudReady,
          asrLocal: asrLocalReady,
          asrStream: asrCloudReady,
          asrEngine: asrCloudReady ? 'cloud' : asrLocalReady ? 'local' : 'none',
          asrReason: asrCloudReady || asrLocalReady ? undefined : ('reason' in pick ? pick.reason : undefined),
          tts: ttsCloud || ttsLocal,
          ttsCloud,
          ttsLocal,
          ttsEngine: ttsCloud ? 'cloud' : ttsLocal ? 'local' : 'none',
          ttsDefaultVoice: volcState.settings?.speaker ?? DEFAULT_VOLC_SPEAKER,
          ttsVoices: voicesFor(volcState.settings),
          callFast: !!deps.callFast?.(acc),
          livekit: !!deps.livekitReady?.(),
          speakerVerify: true,
          speakerProfile: speakerManager.getFixedInfo(acc),
          ...(deps.callModel?.(acc) ? { callModel: deps.callModel(acc) } : {}),
          isAdmin: !!deps.isAdmin?.(acc),
        }), true;
      }
      // 管理员查看 / 保存 / 清除云端语音凭证（TTS + ASR 共用，不回传明文密钥）
      if (route === 'GET /api/voice/cloud-config') {
        if (!deps.isAdmin?.(acc)) return send(res, 403, { error: '只有管理员可以查看云端语音配置' }), true;
        syncCloudCooldown();
        const rem = Math.max(0, Math.ceil((cloudCooldownUntil - Date.now()) / 1000));
        const asrRem = Math.max(0, Math.ceil((asrCloudCooldownUntil - Date.now()) / 1000));
        return send(res, 200, {
          ...publicVolcConfig(volcLoader.get()),
          asr: publicVolcAsrConfig(volcAsrLoader.get()),
          ...(cloudLastError ? { lastError: cloudLastError } : {}),
          ...(rem > 0 ? { cooldownSec: rem } : {}),
          ...(asrCloudLastError ? { asrLastError: asrCloudLastError } : {}),
          ...(asrRem > 0 ? { asrCooldownSec: asrRem } : {}),
        }), true;
      }
      if (route === 'POST /api/voice/cloud-config') {
        if (!deps.isAdmin?.(acc)) return send(res, 403, { error: '只有管理员可以修改云端语音配置' }), true;
        const body = JSON.parse((await readRaw(req, 32 * 1024)).toString('utf8') || '{}');
        let prev: VolcConfigRaw & { asrResourceId?: string; asrEndpoint?: string; asrStreamEndpoint?: string } = {};
        try {
          prev = JSON.parse(fs.readFileSync(uiCloudFile, 'utf8'));
        } catch {}
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
        const appId = typeof body.appId === 'string' ? body.appId.trim() : '';
        const accessToken = typeof body.accessToken === 'string' ? body.accessToken.trim() : typeof body.accessKey === 'string' ? body.accessKey.trim() : '';
        const resourceId = typeof body.resourceId === 'string' && body.resourceId.trim() ? body.resourceId.trim() : prev.resourceId || DEFAULT_VOLC_RESOURCE_ID;
        const rawSpeaker = typeof body.speaker === 'string' ? body.speaker.trim() : '';
        const speaker = rawSpeaker && SPEAKER_RE.test(rawSpeaker) ? rawSpeaker : prev.speaker || DEFAULT_VOLC_SPEAKER;
        const rawEndpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
        const endpoint = rawEndpoint && /^https?:\/\//.test(rawEndpoint) ? rawEndpoint.replace(/\/+$/, '') : prev.endpoint || DEFAULT_VOLC_ENDPOINT;

        const next: VolcConfigRaw & { asrResourceId?: string; asrEndpoint?: string; asrStreamEndpoint?: string } = { resourceId, speaker, endpoint };
        if (typeof body.asrResourceId === 'string' && body.asrResourceId.trim()) next.asrResourceId = body.asrResourceId.trim();
        else if (prev.asrResourceId) next.asrResourceId = prev.asrResourceId;
        if (typeof body.asrEndpoint === 'string' && /^wss?:\/\//i.test(body.asrEndpoint.trim())) next.asrEndpoint = body.asrEndpoint.trim();
        else if (prev.asrEndpoint) next.asrEndpoint = prev.asrEndpoint;
        if (typeof body.asrStreamEndpoint === 'string' && /^wss?:\/\//i.test(body.asrStreamEndpoint.trim())) next.asrStreamEndpoint = body.asrStreamEndpoint.trim();
        else if (prev.asrStreamEndpoint) next.asrStreamEndpoint = prev.asrStreamEndpoint;

        if (apiKey) {
          next.apiKey = apiKey;
        } else if (appId || accessToken) {
          next.appId = appId || prev.appId || '';
          next.accessToken = accessToken || prev.accessToken || prev.accessKey || '';
        } else if (prev.apiKey) {
          next.apiKey = prev.apiKey;
        } else if (prev.appId && (prev.accessToken || prev.accessKey)) {
          next.appId = prev.appId;
          next.accessToken = prev.accessToken || prev.accessKey;
        }

        const check = readVolcConfig({
          env: {
            VOLC_TTS_API_KEY: next.apiKey ?? '',
            VOLC_TTS_APP_ID: next.appId ?? '',
            VOLC_TTS_ACCESS_TOKEN: next.accessToken ?? '',
            VOLC_TTS_RESOURCE_ID: next.resourceId ?? '',
            VOLC_TTS_SPEAKER: next.speaker ?? '',
            VOLC_TTS_ENDPOINT: next.endpoint ?? '',
          },
          deployFile: '',
        });
        if (!check.settings) {
          return send(res, 400, { error: check.problem || '请填写火山引擎 API Key，或同时填写 App ID 和 Access Token' }), true;
        }

        if (body.test !== false) {
          try {
            await synthVolc(check.settings, { text: '你好，我是 Awen。', uid: 'awen-probe', timeoutMs: 12_000 }, deps.volcFetch);
          } catch (err) {
            return send(res, 400, { error: `凭证验证失败（未保存）：${(err as Error).message}` }), true;
          }
        }

        fs.mkdirSync(root, { recursive: true });
        const tmp = `${uiCloudFile}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
        fs.chmodSync(tmp, 0o600);
        fs.renameSync(tmp, uiCloudFile);
        volcLoader.invalidate();
        volcAsrLoader.invalidate();
        resetCloudCooldown();
        return send(res, 200, { ok: true, config: publicVolcConfig(volcLoader.get()), asr: publicVolcAsrConfig(volcAsrLoader.get()) }), true;
      }
      if (route === 'DELETE /api/voice/cloud-config') {
        if (!deps.isAdmin?.(acc)) return send(res, 403, { error: '只有管理员可以修改云端语音配置' }), true;
        fs.rmSync(uiCloudFile, { force: true });
        volcLoader.invalidate();
        volcAsrLoader.invalidate();
        resetCloudCooldown();
        return send(res, 200, { ok: true, config: publicVolcConfig(volcLoader.get()), asr: publicVolcAsrConfig(volcAsrLoader.get()) }), true;
      }
      // 固定声纹：查看状态 / 录制保存 / 清除（账号级持久化，通话接通即认人）
      if (route === 'GET /api/voice/speaker-profile') {
        return send(res, 200, speakerManager.getFixedInfo(acc)), true;
      }
      if (route === 'POST /api/voice/speaker-profile') {
        const rate = Math.max(8000, Math.min(48000, Number(url.searchParams.get('rate')) || 16000));
        const buf = await readRaw(req, 2 * 1024 * 1024);
        if (!buf.length) return send(res, 400, { error: '没有收到录音数据' }), true;
        const r = await speakerManager.enrollFixed(acc, buf, rate);
        if (!r.ok) return send(res, 400, { error: r.error }), true;
        return send(res, 200, { ok: true, enrolled: true, updatedAt: r.updatedAt, voicedSec: r.voicedSec, rms: r.rms }), true;
      }
      if (route === 'DELETE /api/voice/speaker-profile') {
        speakerManager.deleteFixed(acc);
        return send(res, 200, { ok: true, enrolled: false }), true;
      }
      // 通话预热与保活：通知在线电脑提前起好 Awen 热进程，并预热/清理本通电话声纹状态
      if (route === 'POST /api/voice/warm') {
        const body = JSON.parse((await readRaw(req, 8 * 1024)).toString('utf8') || '{}');
        const active = body.active !== false;
        const ttlMs = typeof body.ttlMs === 'number' && Number.isFinite(body.ttlMs) ? Math.max(15_000, Math.min(300_000, body.ttlMs)) : 90_000;
        const callId = typeof body.callId === 'string' && body.callId.trim() ? body.callId.trim().slice(0, 64) : undefined;
        if (active) speakerManager.warm();
        else speakerManager.clearCall(acc, callId);
        const r = deps.onCallWarm?.(acc, active, ttlMs, callId) ?? { warmed: false };
        return send(res, 200, { ok: true, active, ...r }), true;
      }
      // 客户端上报通话各段耗时（断句 / 上传 / 首句 TTS / 端到端首声）
      if (route === 'POST /api/voice/timing') {
        const body = JSON.parse((await readRaw(req, 16 * 1024)).toString('utf8') || '{}');
        const rec = deps.timings?.reportClient(acc, body);
        return send(res, 200, { ok: true, ...(rec ? { turnId: rec.turnId } : {}) }), true;
      }
      // 发一段语音：存原声，马上转文字（火山云端优先，未配/异常回退本机 Whisper）；通话 direct=1 时转写完直投 Awen
      if (route === 'POST /api/voice') {
        const tReq = Date.now();
        const ext = String(url.searchParams.get('ext') ?? '').toLowerCase();
        const dur = Number(url.searchParams.get('dur') ?? 0);
        const isCall = url.searchParams.get('call') === '1';
        const isDirect = url.searchParams.get('direct') === '1';
        const rawProj = url.searchParams.get('project');
        const project = rawProj ? rawProj : null;
        const turnId = (url.searchParams.get('turnId') || crypto.randomUUID()).slice(0, 64);
        const buf = await readRaw(req, VOICE_MAX_BYTES);
        const uploadMs = Date.now() - tReq;
        const fallback = String(url.searchParams.get('fallback') ?? '').replace(/[^\w:.-]/g, '').slice(0, 40) || undefined;
        const waited = Number(url.searchParams.get('streamWaitMs'));
        const streamWaitMs = fallback && Number.isFinite(waited) && waited >= 0 ? Math.min(waited, 600_000) : undefined;
        const live = streamTurns.get(turnKey(acc, turnId));
        if (fallback) {
          console.warn(`[voice] 通话流式没等到结果 t=${turnId.slice(0, 8)} 原因=${fallback} 手机等了 ${streamWaitMs ?? '?'}ms，改走整段（上传 ${uploadMs}ms${live?.final ? '，流式其实已转完，直接用' : ''}）`);
        }
        if (live?.final) {
          // 流式那边已经转完（多半也投递了），只是结果没送到手机：直接交回，不再转、不再投
          deps.timings?.markAsr(turnId, { ...(deps.timings.get(turnId)?.asrMs != null ? { asrMs: deps.timings.get(turnId)!.asrMs! } : { asrMs: 0 }), fallback, streamWaitMs, ok: true });
          return send(res, 200, live.final), true;
        }
        live?.supersede();
        const m = save(acc, buf, ext, dur);
        deps.timings?.begin(acc, turnId, { call: isCall, direct: isDirect, ext: m.ext, durSec: m.dur, bytes: buf.length, uploadMs, fallback, streamWaitMs });
        if (url.searchParams.get('asr') === '0') {
          return send(res, 200, { id: m.id, dur: m.dur, error: '', reason: 'error', turnId }), true;
        }
        const resumed = () => (isCall && isDirect && deps.resumeCall?.(acc, turnId) ? { resumed: true } : {});
        const r = await asr(acc, m);
        if ('reason' in r) {
          deps.timings?.markAsr(turnId, { asrMs: Date.now() - tReq - uploadMs, ok: false, error: r.error });
          return send(res, 200, { id: m.id, dur: m.dur, ...r, turnId, ...resumed() }), true;
        }
        const text = r.text;
        deps.timings?.markAsr(turnId, {
          asrMs: r.asrMs,
          asrEngine: r.engine,
          asrStream: false,
          asrOpenMs: r.openMs,
          textLen: text.length,
          ok: true,
        });
        let delivered = false;
        let roundId: string | undefined;
        if (isDirect && text && deps.deliverCall && !deps.isTurnCanceled?.(acc, turnId)) {
          deps.timings?.markDelivered(turnId);
          const del = deps.deliverCall(acc, { id: m.id, dur: m.dur, text, call: isCall, project, turnId, engine: r.engine });
          delivered = del.delivered;
          roundId = del.roundId;
        }
        return send(res, 200, {
          id: m.id,
          dur: m.dur,
          text,
          engine: r.engine,
          asrMs: r.asrMs,
          turnId,
          ...(isDirect ? { delivered, roundId } : {}),
          ...(text ? {} : resumed()),
        }), true;
      }
      if (route === 'POST /api/voice/asr') {
        const m = readMeta(acc, String(url.searchParams.get('id') ?? ''));
        if (!m) return send(res, 404, { error: '这段语音已经没了' }), true;
        if (m.text != null) return send(res, 200, { id: m.id, dur: m.dur, text: m.text }), true;
        return send(res, 200, { id: m.id, dur: m.dur, ...(await asr(acc, m)) }), true;
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && p === '/api/voice/audio') {
        const m = readMeta(acc, String(url.searchParams.get('id') ?? ''));
        const f = m && path.join(accDir(root, acc), `${m.id}.${m.ext}`);
        if (!m || !f || !fs.existsSync(f)) return send(res, 404, { error: '这段语音已经没了' }), true;
        return sendAudio(req, res, fs.readFileSync(f), MIME[m.ext] ?? 'application/octet-stream'), true;
      }
      if (route === 'POST /api/voice/tts') {
        const tReq = Date.now();
        const body = JSON.parse((await readRaw(req, 64 * 1024)).toString('utf8') || '{}');
        const text = String(body.text ?? '').trim().slice(0, TTS_MAX_CHARS);
        if (!text) return send(res, 400, { error: '没有要读的字' }), true;
        const voice = SPEAKER_RE.test(String(body.voice ?? '')) ? String(body.voice) : 'default';
        const rate = Math.max(0.5, Math.min(2, Number(body.rate) || 1));
        const rawEng = String(body.engine ?? 'auto');
        const engine: TtsEnginePref = rawEng === 'cloud' || rawEng === 'local' ? rawEng : 'auto';
        const first = body.first === true;

        // 监听客户端断连/取消：联动中止上游豆包或本机合成（注意只看 res.close 未写完与 req.aborted，避免读完 POST body 的 req.close 误触发）
        const reqAc = new AbortController();
        const onDisconnect = () => {
          if (!res.writableEnded && !reqAc.signal.aborted) reqAc.abort();
        };
        req.on('aborted', onDisconnect);
        res.on('close', onDisconnect);
        try {
          const r = await synth(acc, text, voice, Math.round(rate * 100) / 100, engine, { first, signal: reqAc.signal });
          const totalMs = Date.now() - tReq;
          const timingParts: string[] = [];
          if (r.cloudMs !== undefined) timingParts.push(`cloud=${r.cloudMs}ms`);
          if (r.localMs !== undefined) timingParts.push(`local=${r.localMs}ms`);
          const timingStr = timingParts.length ? ` ${timingParts.join(' ')}` : '';

          if ('error' in r) {
            if (r.aborted || reqAc.signal.aborted || res.destroyed || res.writableEnded) {
              console.log(`[voice] tts canceled req=${engine} first=${first ? 1 : 0} chars=${text.length} total=${totalMs}ms${timingStr}`);
              return true;
            }
            console.warn(`[voice] tts fail req=${engine} first=${first ? 1 : 0} chars=${text.length} total=${totalMs}ms${timingStr} err=${r.error}`);
            return send(res, 503, { error: r.error, fallback: true }), true;
          }

          if (reqAc.signal.aborted || res.destroyed || res.writableEnded) {
            console.log(`[voice] tts canceled req=${engine} first=${first ? 1 : 0} chars=${text.length} total=${totalMs}ms${timingStr} after=synth`);
            return true;
          }

          const fbStr = r.fallbackFrom ? ` fallback=${r.fallbackFrom}` : '';
          console.log(
            `[voice] tts ok engine=${r.engine} cache=${r.cacheHit ? 'hit' : 'miss'} req=${engine} first=${first ? 1 : 0} chars=${text.length} bytes=${r.buf.length} total=${totalMs}ms${timingStr}${fbStr} voice=${r.voice}`,
          );
          return sendAudio(req, res, r.buf, r.mime, {
            'x-voice-engine': r.engine,
            'x-voice-voice': r.voice,
            'x-voice-cache': r.cacheHit ? 'hit' : 'miss',
            'x-voice-synth-ms': String(totalMs),
          }), true;
        } finally {
          req.off('aborted', onDisconnect);
          res.off('close', onDisconnect);
        }
      }
      send(res, 404, { error: '没有这个接口' });
      return true;
    } catch (err) {
      const e = err as Error & { status?: number };
      send(res, e.status ?? 500, { error: e.message });
      return true;
    }
  }

  prune();
  const timer = setInterval(prune, 24 * 3600_000);
  timer.unref?.();
  return { handle, handleAsrUpgrade, save, asr, readMeta, prune, synth, volcLoader, volcAsrLoader, speakerManager };
}
