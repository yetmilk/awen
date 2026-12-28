/**
 * Awen LiveKit 实时语音通话服务端集成（进程内直连 Awen 对话链路，零额外 Node 进程）：
 * - 惰性加载 @livekit/rtc-node 与 onnxruntime-node（未配置或未通话时零内存/启动负担）
 * - 16kHz WebRTC 入向音频 -> 384ms Pre-roll -> Silero VAD v5 + 近场能量门限 -> 火山 Seed-ASR 2.0 双向流式识别
 * - 复用通话级零注册 CAM++ 声纹（speakersv.ts）与抗干扰决策（voicefilter.ts）：首句建锚、挂断即忘，旁人静默过滤
 * - 思考期 / 播报期后台探测（probe）：确认主说话人有效新指令/打断词前绝不取消在途 Awen 生成或清空 TTS
 * - Awen 流式 voice_stream / sup_msg -> 整句流水线预取 -> 火山 Seed-TTS 2.0 真流式 24kHz PCM -> LiveKit AudioSource
 */
import crypto from 'node:crypto';
import type http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccessToken } from 'livekit-server-sdk';
import { createVadDetector, SILERO_FRAME_SAMPLES, SILERO_SAMPLE_RATE, type VadDetector } from './livekitvad';
import { extractVoicedPcm, type CallSpeakerManager, type SpeakerScoreResult } from './speakersv';
import { canEnrollZeroRegAnchor, decideProbeAction, isTrivialUtterance, shouldIgnoreUnanchoredFragment } from './voicefilter';
import { createVolcAsrStream, type VolcAsrSettings, type VolcAsrStream, type VolcAsrWsFactory } from './volcasr';
import { SPEAKER_RE, streamVolcPcm, type VolcTtsSettings } from './volctts';
import type { VoiceTimings } from './voicetiming';

const TTS_SAMPLE_RATE = 24000;
const TTS_FRAME_SAMPLES = 480; // 20ms @ 24kHz
const TTS_FRAME_MS = 20;
const PREROLL_FRAMES = 12; // 12 * 32ms = 384ms
const FRAME_MS = 32;
const MAX_CONCURRENT_CALLS = 2;
/** 单轮缓冲用于声纹核验的最大 16kHz PCM 字节数（12 秒，防止长发言内存膨胀） */
const MAX_UTTERANCE_PCM_BYTES = SILERO_SAMPLE_RATE * 2 * 12;
/** 思考期/播报期触发后台探测（probe）的连续人声帧数（160ms，只起后台探测，不打断 Awen） */
const PROBE_START_FRAMES = 5;
/** 后台探测静音收口帧数（384ms 无声后做最终判定） */
const PROBE_SILENCE_FINAL_FRAMES = 12;
/** 后台探测最长持续时间（毫秒），超时强制做最终判定避免悬空 */
const PROBE_MAX_MS = 2200;
/** 确认旁人后的静音解除帧数（192ms 静音后恢复探测）与最长抑制时间（防止旁人长聊时挡住主说话人插话） */
const PROBE_SUPPRESS_SILENCE_FRAMES = 6;
const PROBE_SUPPRESS_MAX_MS = 1600;

export function computeFrameRms(int16: Int16Array): number {
  if (!int16.length) return 0;
  let sumSq = 0;
  for (let i = 0; i < int16.length; i++) {
    const v = int16[i] / 32768;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / int16.length);
}

/**
 * 自适应近场能量门限：
 * - 建锚前结合实时环境底噪（ambientRms）动态抬高门槛，嘈杂环境挡住远处旁人串音，安静环境仍保持低门槛不误杀；
 * - 建锚后按主说话人实测 RMS 的比例温和抬高（设上限防误杀轻声说话），过滤远处旁人串音。
 */
export function computeNearFieldGate(primaryRms: number, mode: 'listen' | 'probe', ambientRms = 0): number {
  const base =
    !(primaryRms > 0)
      ? mode === 'probe'
        ? 0.005
        : 0.004
      : mode === 'probe'
        ? Math.min(0.028, Math.max(0.006, primaryRms * 0.28))
        : Math.min(0.022, Math.max(0.005, primaryRms * 0.22));
  if (!(ambientRms > 0)) return base;
  const ambientGate = mode === 'probe' ? Math.min(0.038, ambientRms * 2.1) : Math.min(0.032, ambientRms * 1.9);
  return Math.max(base, ambientGate);
}

const HESITATION_RE =
  /(?:但是|然后|就是|那个|因为|如果|所以|还有|而且|不过|其实|或者|比如|嗯|呃|啊|哦|那|这个|我想|帮我|看一下|查一下|等一下|等等|稍微|就是说|比如说|换句话说)[，、：…\s]*$/;
const TERMINAL_PUNCT_RE = /[。！？!?]$/;
const TRAILING_PAUSE_PUNCT_RE = /[，、：,;…—\-]$/;
const NOISE_ONLY_RE = /^[\s，。！？、；：,.!?;…\-~嗯呃啊哦呵哈嘿呀哇呢吧]+$/;

export type LiveKitPace = 'natural' | 'fast' | 'ptt';

export function computeSilenceLimitMs(partialText: string, definite: boolean, pace: LiveKitPace = 'natural'): number {
  const t = String(partialText || '').trim();
  if (pace === 'fast') {
    if (!t) return 750;
    if (HESITATION_RE.test(t) || TRAILING_PAUSE_PUNCT_RE.test(t)) return 950;
    if (definite && (TERMINAL_PUNCT_RE.test(t) || t.length >= 2)) return 520;
    return 700;
  }
  if (!t) return 900;
  if (HESITATION_RE.test(t) || TRAILING_PAUSE_PUNCT_RE.test(t)) return 1300;
  if (definite && (TERMINAL_PUNCT_RE.test(t) || t.length >= 2)) return 650;
  if (TERMINAL_PUNCT_RE.test(t)) return 750;
  return 950;
}

export function cleanTextForSpeech(text: string): string {
  return String(text || '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(?:提交(?:号|哈希|版本)?|commit|SHA)\s*[:：]?\s*`?[a-f\d]{7,40}\b`?/gi, '')
    .replace(/\b(?=[a-f\d]{7,40}\b)(?=[a-f\d]*[a-f])(?=[a-f\d]*\d)[a-f\d]+\b/gi, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[`*_~#>|]/g, '')
    .replace(/^\s*[-•·]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/**
 * 流式整句切分器：
 * - 首句优先自然句末（。！？!?\n，至少 4 字），若首句偏长则在首个自然分句处（，；：、——，至少 10 字、上限 28 字）立刻送 TTS，降低首字到出声延迟；
 * - 后续句按自然句末/换行切分（20~100 字），保持语调连贯同时让豆包流式预取与播报充分重叠。
 */
export function extractSpeakableChunks(pending: string, opts: { emittedCount: number; flush?: boolean }): { chunks: string[]; rest: string } {
  const chunks: string[] = [];
  let buf = pending;

  while (buf.length > 0) {
    const isFirst = opts.emittedCount + chunks.length === 0;
    const minLen = isFirst ? 4 : 20;
    const maxLen = isFirst ? 28 : 100;

    let cut = -1;
    const hardRe = /[。！？!?\n]+/g;
    let m: RegExpExecArray | null;
    while ((m = hardRe.exec(buf)) !== null) {
      const end = m.index + m[0].length;
      if (end >= minLen) {
        cut = end;
        break;
      }
      if (opts.flush) cut = end;
    }

    if (cut < 0 && isFirst && buf.length >= 12) {
      const slice = buf.slice(0, maxLen);
      const softRe = /(?:——|[，,；;：:、])+/g;
      let sm: RegExpExecArray | null;
      while ((sm = softRe.exec(slice)) !== null) {
        const end = sm.index + sm[0].length;
        if (end >= 10) {
          cut = end;
          break;
        }
      }
    }

    if (cut < 0 && buf.length >= maxLen) {
      const slice = buf.slice(0, maxLen);
      const softIdx = Math.max(slice.lastIndexOf('；'), slice.lastIndexOf(';'), slice.lastIndexOf('，'), slice.lastIndexOf(','));
      cut = softIdx >= (isFirst ? 10 : 24) ? softIdx + 1 : maxLen;
    }

    if (cut > 0) {
      const part = buf.slice(0, cut).trim();
      buf = buf.slice(cut).trimStart();
      if (part && /[\p{L}\p{N}]/u.test(part)) chunks.push(part);
      continue;
    }

    if (opts.flush) {
      const tail = buf.trim();
      buf = '';
      if (tail && /[\p{L}\p{N}]/u.test(tail)) chunks.push(tail);
    }
    break;
  }

  return { chunks, rest: buf };
}

export interface LiveKitCallDeps {
  env?: NodeJS.ProcessEnv;
  getVolcTts: () => VolcTtsSettings | null;
  getVolcAsr: () => VolcAsrSettings | null;
  /** 共享进程内唯一的通话级零注册声纹管理器，避免双份 ONNX 内存占用 */
  speakerManager?: CallSpeakerManager;
  /** 覆盖火山 ASR WebSocket 工厂（测试用） */
  volcAsrWsFactory?: VolcAsrWsFactory;
  hotwords?: (acc: string) => string[];
  timings?: VoiceTimings;
  warmCall: (acc: string, active: boolean, ttlMs: number, callId?: string) => void;
  deliverTurn: (acc: string, input: { text: string; turnId: string; project?: string | null }) => { delivered: boolean; roundId?: string };
  cancelTurn: (acc: string, input: { turnId?: string; roundId?: string; reason: 'barge_in' | 'continue' }) => void;
}

interface UtteranceAsrMeta {
  vadEndAt: number;
  vadMs: number;
  durSec: number;
  bytes: number;
  asrMs: number;
  asrOpenMs?: number;
  asrAfterEndMs?: number;
  asrWaitMs: number;
  fallback?: string;
  speakerScore?: number;
  speakerVerdict?: string;
}

interface ProbeState {
  id: number;
  startedAt: number;
  asrStream: VolcAsrStream;
  pcmChunks: Buffer[];
  pcmBytes: number;
  rawBytes: number;
  frames: number;
  silenceFrames: number;
  partialText: string;
  asrDefinite: boolean;
  checkIdx: number;
  lastCheckFrames: number;
  checking: boolean;
  pendingFinal: boolean;
  decided: boolean;
  promoted: boolean;
  aborted: boolean;
  lastScore: SpeakerScoreResult | null;
}

interface TurnPlaybackMeta {
  turnId: string;
  gen: number;
  vadEndAt: number;
  vadMs: number;
  deliveredAt: number;
  firstAudioAt?: number;
  ttsFirstMs?: number;
  maxGapMs: number;
  sentFrames: number;
  playoutHorizon: number;
  streamed: boolean;
  playErrors: string[];
  finalized: boolean;
}

interface TtsQueueItem {
  text: string;
  chunks: Buffer[];
  done: boolean;
  error: Error | null;
  waiters: Array<() => void>;
  started: boolean;
  abortCtrl: AbortController;
}

interface ActiveTurnState {
  turnId: string;
  roundId?: string;
  gen: number;
  startedAt: number;
  firstDeltaAt: number;
  rawAcc: string;
  spokenSoFar: string;
  pendingSpeak: string;
  emittedCount: number;
  done: boolean;
  canceled: boolean;
  streamFinishTimer?: NodeJS.Timeout;
  timeoutTimer?: NodeJS.Timeout;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function defaultVadModelPath(env: NodeJS.ProcessEnv): string {
  if (env.LIVEKIT_VAD_MODEL) return path.resolve(env.LIVEKIT_VAD_MODEL);
  return path.resolve(fileURLToPath(new URL('../..', import.meta.url)), 'livekit', 'silero_vad.onnx');
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 16 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let len = 0;
  for await (const c of req) {
    len += (c as Buffer).length;
    if (len > maxBytes) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(c as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

export class LiveKitCallSession {
  private room: import('@livekit/rtc-node').Room | null = null;
  private audioSource: import('@livekit/rtc-node').AudioSource | null = null;
  private localTrack: import('@livekit/rtc-node').LocalAudioTrack | null = null;
  private rtcMod: typeof import('@livekit/rtc-node') | null = null;
  private vad: VadDetector | null = null;

  private state: 'listening' | 'user_speaking' | 'thinking' | 'speaking' = 'listening';
  private closed = false;
  private lastActivityAt = Date.now();
  private emptyTimer?: NodeJS.Timeout;
  private warmTimer?: NodeJS.Timeout;

  private preroll: Buffer[] = [];
  private asrStream: VolcAsrStream | null = null;
  private utterancePcm: Buffer[] = [];
  private utterancePcmBytes = 0;
  private utteranceForceEnroll = false;
  private nextUtteranceForceEnroll = false;
  private utteranceProbeScore: SpeakerScoreResult | null = null;
  private primaryRms = 0;
  private ambientRms = 0;
  private speechFrames = 0;
  private silenceFrames = 0;
  private utteranceFrames = 0;
  private utteranceBytes = 0;
  private utteranceStartedAt = 0;
  private bargeInFrames = 0;
  private probeSeq = 0;
  private probe: ProbeState | null = null;
  private probeSuppressedUntil = 0;
  private probeSuppressSilenceFrames = 0;
  private partialText = '';
  private asrDefinite = false;
  private finalizing = false;
  private pttDown = false;

  private ttsGen = 0;
  private activeTtsAbort: AbortController | null = null;
  private ttsQueue: TtsQueueItem[] = [];
  private ttsDraining = false;
  private ttsStreamEnded = false;
  private activeTurn: ActiveTurnState | null = null;
  private currentPlayback: TurnPlaybackMeta | null = null;
  private lastTurnId: string | null = null;
  private awenFirstMs: number | null = null;
  private ttsFirstMs: number | null = null;
  private emittedTtsMetrics = false;

  public vadMode = 'loading';

  constructor(
    public readonly roomName: string,
    public readonly acc: string,
    private readonly lkUrl: string,
    private readonly agentToken: string,
    private readonly deps: LiveKitCallDeps,
    private readonly vadModelPath: string,
    private speaker: string,
    private rate: number,
    private pace: LiveKitPace,
    private project: string | null,
    private readonly onClosed: () => void,
  ) {}

  idleMs(): number {
    return Date.now() - this.lastActivityAt;
  }

  private sendUi(payload: Record<string, unknown>) {
    if (this.closed || !this.room?.localParticipant) return;
    try {
      void this.room.localParticipant.publishData(encoder.encode(JSON.stringify(payload)), { reliable: true });
    } catch {}
  }

  private setState(next: 'listening' | 'user_speaking' | 'thinking' | 'speaking', detail?: string) {
    this.state = next;
    this.lastActivityAt = Date.now();
    this.sendUi({ t: 'state', state: next, ...(detail ? { detail } : {}) });
  }

  async start(): Promise<void> {
    const [rtc, vad] = await Promise.all([import('@livekit/rtc-node'), createVadDetector(this.vadModelPath)]);
    this.rtcMod = rtc;
    this.vad = vad;
    this.vadMode = vad.mode;

    const room = new rtc.Room();
    this.room = room;
    const source = new rtc.AudioSource(TTS_SAMPLE_RATE, 1, 1000);
    this.audioSource = source;

    this.deps.warmCall(this.acc, true, 90_000, this.roomName);
    this.deps.speakerManager?.warm();
    this.warmTimer = setInterval(() => {
      if (!this.closed) this.deps.warmCall(this.acc, true, 90_000, this.roomName);
    }, 40_000);
    this.warmTimer.unref?.();

    room.on(rtc.RoomEvent.TrackSubscribed, (track, _pub, participant) => {
      if (track.kind === rtc.TrackKind.KIND_AUDIO) {
        console.log(`[livekit ${this.roomName}] 已订阅用户音轨: ${participant.identity}`);
        if (this.emptyTimer) {
          clearTimeout(this.emptyTimer);
          this.emptyTimer = undefined;
        }
        void this.consumeUserAudio(track);
      }
    });

    room.on(rtc.RoomEvent.ParticipantDisconnected, (participant) => {
      console.log(`[livekit ${this.roomName}] 用户离开房间: ${participant.identity}`);
      if (room.remoteParticipants.size === 0) {
        this.emptyTimer = setTimeout(() => {
          if (!this.closed && room.remoteParticipants.size === 0) {
            void this.close('participant_left');
          }
        }, 4000);
        this.emptyTimer.unref?.();
      }
    });

    room.on(rtc.RoomEvent.DataReceived, (payload) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(decoder.decode(payload));
      } catch {
        return;
      }
      this.lastActivityAt = Date.now();
      if (msg.t === 'interrupt') {
        this.abortProbe();
        this.probeSuppressedUntil = 0;
        this.nextUtteranceForceEnroll = true;
        this.triggerInterrupt('manual');
      } else if (msg.t === 'config') {
        if (typeof msg.speaker === 'string' && SPEAKER_RE.test(msg.speaker.trim())) this.speaker = msg.speaker.trim();
        if (typeof msg.rate === 'number' && Number.isFinite(msg.rate)) this.rate = Math.max(0.5, Math.min(2, msg.rate));
        if (msg.pace === 'natural' || msg.pace === 'fast' || msg.pace === 'ptt') {
          this.pace = msg.pace;
          this.pttDown = false;
          this.abortProbe();
        }
      } else if (msg.t === 'ptt') {
        const down = msg.down === true;
        if (down && !this.pttDown) {
          this.pttDown = true;
          this.abortProbe();
          this.probeSuppressedUntil = 0;
          if (this.state === 'speaking' || this.state === 'thinking') {
            this.triggerInterrupt('voice_barge_in');
          }
          this.startUserUtterance(true);
        } else if (!down && this.pttDown) {
          this.pttDown = false;
          if (this.state === 'user_speaking' && !this.finalizing) {
            void this.finishUserUtterance();
          }
        }
      } else if (msg.t === 'play_error') {
        const errText = typeof msg.error === 'string' && msg.error.trim() ? msg.error.trim().slice(0, 180) : '客户端音频播放异常';
        const turnId = (typeof msg.turnId === 'string' && msg.turnId.trim()) || this.currentPlayback?.turnId || this.activeTurn?.turnId || this.lastTurnId;
        if (this.currentPlayback && this.currentPlayback.turnId === turnId) {
          this.currentPlayback.playErrors.push(`client: ${errText}`);
        }
        if (turnId) {
          this.deps.timings?.markLiveKitPlayback(turnId, { playError: `client: ${errText}` });
        }
      } else if (msg.t === 'ping') {
        this.sendUi({ t: 'pong', ts: Date.now(), vadMode: this.vadMode });
      }
    });

    room.on(rtc.RoomEvent.Disconnected, () => {
      if (!this.closed) void this.close('room_disconnected');
    });

    await room.connect(this.lkUrl, this.agentToken, { autoSubscribe: true, dynacast: false });
    const localTrack = rtc.LocalAudioTrack.createAudioTrack('awen-voice', source);
    this.localTrack = localTrack;
    const pubOpts = new rtc.TrackPublishOptions();
    pubOpts.source = rtc.TrackSource.SOURCE_MICROPHONE;
    await room.localParticipant?.publishTrack(localTrack, pubOpts);

    this.emptyTimer = setTimeout(() => {
      if (!this.closed && room.remoteParticipants.size === 0) {
        void this.close('join_timeout');
      }
    }, 60_000);
    this.emptyTimer.unref?.();

    console.log(`[livekit ${this.roomName}] Agent 已进房 (acc=${this.acc}, VAD=${this.vadMode})`);
  }

  private async consumeUserAudio(track: import('@livekit/rtc-node').RemoteTrack) {
    const rtc = this.rtcMod;
    if (!rtc) return;
    const stream = new rtc.AudioStream(track, SILERO_SAMPLE_RATE, 1);
    let carry = new Int16Array(0);

    try {
      for await (const frame of stream) {
        if (this.closed) break;
        const incoming = frame.data;
        if (!incoming || incoming.length === 0) continue;

        const combined = new Int16Array(carry.length + incoming.length);
        combined.set(carry, 0);
        combined.set(incoming, carry.length);

        let offset = 0;
        while (offset + SILERO_FRAME_SAMPLES <= combined.length) {
          const chunk = combined.subarray(offset, offset + SILERO_FRAME_SAMPLES);
          offset += SILERO_FRAME_SAMPLES;
          await this.onAudioFrame512(chunk);
        }
        carry = combined.subarray(offset);
      }
    } catch (err) {
      if (!this.closed) {
        console.warn(`[livekit ${this.roomName}] 音频消费异常:`, (err as Error)?.message || err);
      }
    }
  }

  private pushBoundedPcm(chunks: Buffer[], curBytes: number, buf: Buffer): number {
    const copy = Buffer.from(buf);
    chunks.push(copy);
    let nextBytes = curBytes + copy.length;
    while (nextBytes > MAX_UTTERANCE_PCM_BYTES && chunks.length > 1) {
      const removed = chunks.shift()!;
      nextBytes -= removed.length;
    }
    return nextBytes;
  }

  private async onAudioFrame512(int16Chunk: Int16Array) {
    if (!this.vad) return;
    const pcmBuf = Buffer.from(int16Chunk.buffer, int16Chunk.byteOffset, int16Chunk.byteLength);
    this.preroll.push(Buffer.from(pcmBuf));
    if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();

    // 按住说模式由客户端 ptt 控制起止，不做自动 VAD 开口/断句
    if (this.pace === 'ptt') {
      if (this.state === 'user_speaking' && this.pttDown && !this.finalizing) {
        this.utteranceFrames++;
        this.utteranceBytes += pcmBuf.length;
        this.utterancePcmBytes = this.pushBoundedPcm(this.utterancePcm, this.utterancePcmBytes, pcmBuf);
        this.asrStream?.push(pcmBuf);
      }
      return;
    }

    const prob = await this.vad.processFrame512(int16Chunk);
    const frameRms = computeFrameRms(int16Chunk);

    if (this.state === 'listening') {
      const nearGate = computeNearFieldGate(this.primaryRms, 'listen', this.ambientRms);
      if (prob >= 0.5 && frameRms >= nearGate) {
        this.speechFrames++;
        if (this.speechFrames >= 3) {
          this.startUserUtterance();
        }
      } else {
        this.speechFrames = 0;
        if (prob < 0.35 && frameRms >= 0.0005) {
          this.ambientRms =
            this.ambientRms === 0
              ? Math.min(0.035, frameRms)
              : frameRms < this.ambientRms
                ? this.ambientRms * 0.9 + frameRms * 0.1
                : Math.min(0.035, this.ambientRms * 0.985 + frameRms * 0.015);
        }
      }
      return;
    }

    if (this.state === 'speaking' || this.state === 'thinking') {
      // 已有后台探测在跑：持续推流并按检查点/静音跑声纹+文字综合决策，未确认主说话人前绝不打断 Awen
      if (this.probe) {
        await this.feedProbeFrame(this.probe, pcmBuf, prob);
        return;
      }

      // 刚确认是旁人时短暂抑制重复起 probe，直到静音回归或超窗，避免旁人长句刷爆 ASR 连接
      if (this.probeSuppressedUntil > 0) {
        if (prob < 0.35) {
          this.probeSuppressSilenceFrames++;
          if (this.probeSuppressSilenceFrames >= PROBE_SUPPRESS_SILENCE_FRAMES) {
            this.probeSuppressedUntil = 0;
            this.probeSuppressSilenceFrames = 0;
          }
        } else {
          this.probeSuppressSilenceFrames = 0;
          if (Date.now() >= this.probeSuppressedUntil) {
            this.probeSuppressedUntil = 0;
          }
        }
        if (this.probeSuppressedUntil > 0) return;
      }

      const threshold = this.state === 'speaking' ? 0.62 : 0.55;
      const probeGate = computeNearFieldGate(this.primaryRms, 'probe', this.ambientRms);
      if (prob >= threshold && frameRms >= probeGate) {
        this.bargeInFrames++;
        if (this.bargeInFrames >= PROBE_START_FRAMES) {
          this.bargeInFrames = 0;
          this.startProbe();
        }
      } else if (prob < 0.35) {
        this.bargeInFrames = Math.max(0, this.bargeInFrames - 1);
      }
      return;
    }

    if (this.state === 'user_speaking') {
      if (this.finalizing) return;
      this.utteranceFrames++;
      this.utteranceBytes += pcmBuf.length;
      this.utterancePcmBytes = this.pushBoundedPcm(this.utterancePcm, this.utterancePcmBytes, pcmBuf);
      this.asrStream?.push(pcmBuf);

      const nearGate = computeNearFieldGate(this.primaryRms, 'listen', this.ambientRms);
      const holdRms = Math.max(0.003, nearGate * 0.5);
      if (prob >= 0.38 && frameRms >= holdRms) this.silenceFrames = 0;
      else this.silenceFrames++;

      const silenceMs = this.silenceFrames * FRAME_MS;
      const limitMs = computeSilenceLimitMs(this.partialText, this.asrDefinite, this.pace);
      const maxFrames = Math.floor(45_000 / FRAME_MS);

      if (silenceMs >= limitMs || this.utteranceFrames >= maxFrames) {
        await this.finishUserUtterance();
      }
    }
  }

  private startProbe() {
    const asrCfg = this.deps.getVolcAsr();
    if (!asrCfg || this.closed) return;

    this.abortProbe();
    const probeId = ++this.probeSeq;
    const probe: ProbeState = {
      id: probeId,
      startedAt: Date.now(),
      asrStream: null as unknown as VolcAsrStream,
      pcmChunks: [],
      pcmBytes: 0,
      rawBytes: 0,
      frames: 0,
      silenceFrames: 0,
      partialText: '',
      asrDefinite: false,
      checkIdx: 0,
      lastCheckFrames: 0,
      checking: false,
      pendingFinal: false,
      decided: false,
      promoted: false,
      aborted: false,
      lastScore: null,
    };

    probe.asrStream = createVolcAsrStream(asrCfg, {
      uid: this.roomName,
      sampleRate: SILERO_SAMPLE_RATE,
      hotwords: this.deps.hotwords?.(this.acc),
      endWindowMs: this.pace === 'fast' ? 600 : 800,
      forceToSpeechMs: 900,
      wsFactory: this.deps.volcAsrWsFactory,
      onPartial: (text, info) => {
        if (this.closed || probe.aborted) return;
        if (probe.promoted) {
          if (this.state !== 'user_speaking' || this.asrStream !== probe.asrStream) return;
          this.partialText = text;
          if (info?.definite) this.asrDefinite = true;
          this.sendUi({ t: 'user_partial', text, definite: !!info?.definite });
          return;
        }
        probe.partialText = text;
        if (info?.definite) probe.asrDefinite = true;
        // 拿到新识别字且已有足够语音时立刻复核一次，加速真打断或语气词判定
        if (!probe.decided && this.probe === probe && probe.rawBytes >= SILERO_SAMPLE_RATE * 2 * 0.42) {
          void this.evalProbe(probe, false);
        }
      },
    });

    for (const chunk of this.preroll) {
      probe.rawBytes += chunk.length;
      probe.pcmBytes = this.pushBoundedPcm(probe.pcmChunks, probe.pcmBytes, chunk);
      probe.asrStream.push(chunk);
    }

    this.probe = probe;
  }

  private async feedProbeFrame(probe: ProbeState, pcmBuf: Buffer, prob: number) {
    if (probe.aborted || probe.decided || probe.promoted || this.probe !== probe) return;
    probe.frames++;
    probe.rawBytes += pcmBuf.length;
    probe.pcmBytes = this.pushBoundedPcm(probe.pcmChunks, probe.pcmBytes, pcmBuf);
    probe.asrStream.push(pcmBuf);

    if (prob < 0.35) probe.silenceFrames++;
    else probe.silenceFrames = 0;

    if (probe.silenceFrames >= PROBE_SILENCE_FINAL_FRAMES || probe.frames * FRAME_MS >= PROBE_MAX_MS) {
      await this.evalProbe(probe, true);
      return;
    }

    const phase: 'think' | 'speak' = this.state === 'speaking' ? 'speak' : 'think';
    const checkpoints = phase === 'speak' ? [0.45, 0.7, 1.0, 1.4] : [0.5, 0.85, 1.3];
    if (probe.checkIdx < checkpoints.length && probe.frames - probe.lastCheckFrames >= 3) {
      const targetSec = checkpoints[probe.checkIdx];
      const rawSec = probe.rawBytes / (SILERO_SAMPLE_RATE * 2);
      if (rawSec >= targetSec) {
        probe.lastCheckFrames = probe.frames;
        const { voicedSec } = extractVoicedPcm(Buffer.concat(probe.pcmChunks), SILERO_SAMPLE_RATE);
        if (voicedSec >= targetSec) {
          probe.checkIdx++;
          await this.evalProbe(probe, false);
        }
      }
    }
  }

  private async evalProbe(probe: ProbeState, isFinal: boolean): Promise<void> {
    if (this.closed || this.probe !== probe || probe.aborted || probe.decided || probe.promoted) return;
    if (probe.checking) {
      if (isFinal) probe.pendingFinal = true;
      return;
    }
    probe.checking = true;
    try {
      const pcmBuf = Buffer.concat(probe.pcmChunks);
      const speakerMgr = this.deps.speakerManager;
      let sr: SpeakerScoreResult;
      if (speakerMgr && speakerMgr.hasAnchor(this.acc, this.roomName)) {
        sr = await speakerMgr.score(this.acc, this.roomName, pcmBuf, SILERO_SAMPLE_RATE);
      } else {
        const { voicedSec } = extractVoicedPcm(pcmBuf, SILERO_SAMPLE_RATE);
        sr = { verdict: 'no_anchor', score: 0, voicedSec: Math.round(voicedSec * 100) / 100, inferMs: 0, hasAnchor: false };
      }
      probe.lastScore = sr;

      if (this.closed || this.probe !== probe || probe.aborted || probe.decided || probe.promoted) return;
      const phase: 'think' | 'speak' = this.state === 'speaking' ? 'speak' : 'think';
      const dec = decideProbeAction({
        phase,
        verdict: sr.verdict,
        score: sr.score,
        voicedSec: sr.voicedSec,
        text: probe.partialText,
        final: isFinal,
      });

      if (dec.action === 'interrupt') {
        probe.decided = true;
        this.promoteProbe(probe, true, dec.reason);
      } else if (dec.action === 'ignore') {
        probe.decided = true;
        console.log(
          `[livekit ${this.roomName}] 静默忽略${phase === 'speak' ? '播报' : '思考'}期干扰 (${dec.reason}, voiced=${sr.voicedSec}s, text="${probe.partialText.slice(0, 20)}")`,
        );
        if (sr.verdict === 'bystander' && probe.silenceFrames < 4) {
          this.probeSuppressedUntil = Date.now() + PROBE_SUPPRESS_MAX_MS;
          this.probeSuppressSilenceFrames = 0;
        }
        this.abortProbe(probe);
      }
    } catch (err) {
      console.warn(`[livekit ${this.roomName}] 后台探测声纹评估异常:`, (err as Error)?.message || err);
      if (isFinal && this.probe === probe && !probe.decided && !probe.promoted) {
        this.abortProbe(probe);
      }
    } finally {
      probe.checking = false;
      if (probe.pendingFinal && !probe.decided && !probe.aborted && !probe.promoted && this.probe === probe) {
        probe.pendingFinal = false;
        void this.evalProbe(probe, true);
      }
    }
  }

  /** 将已确认主说话人的后台探测无缝升级为正式发言流（零重启、零丢字） */
  private promoteProbe(probe: ProbeState, interruptActive: boolean, reason?: string) {
    if (this.closed || probe.aborted || probe.promoted) return;
    if (this.probe === probe) this.probe = null;
    probe.promoted = true;
    probe.decided = true;
    this.probeSuppressedUntil = 0;
    this.probeSuppressSilenceFrames = 0;
    this.bargeInFrames = 0;

    if (interruptActive) {
      if (reason) console.log(`[livekit ${this.roomName}] 确认主说话人打断 (${reason})`);
      this.triggerInterrupt('voice_barge_in');
    }

    try {
      if (this.asrStream && this.asrStream !== probe.asrStream) this.asrStream.abort();
    } catch {}
    this.asrStream = probe.asrStream;
    this.utterancePcm = probe.pcmChunks;
    this.utterancePcmBytes = probe.pcmBytes;
    this.utteranceForceEnroll = false;
    this.utteranceProbeScore = probe.lastScore;
    this.speechFrames = 0;
    this.silenceFrames = probe.silenceFrames;
    this.utteranceFrames = probe.frames;
    this.utteranceBytes = probe.rawBytes;
    this.utteranceStartedAt = probe.startedAt;
    this.partialText = probe.partialText;
    this.asrDefinite = probe.asrDefinite;
    this.finalizing = false;
    this.lastActivityAt = Date.now();

    this.setState('user_speaking', '正在听你说…');
    if (this.partialText) {
      this.sendUi({ t: 'user_partial', text: this.partialText, definite: this.asrDefinite });
    }
  }

  private abortProbe(target?: ProbeState) {
    const p = target ?? this.probe;
    if (!p) return;
    p.aborted = true;
    if (this.probe === p) this.probe = null;
    if (!p.promoted) {
      try {
        p.asrStream?.abort();
      } catch {}
    }
  }

  /** Awen 思考或播报自然结束时：若此时正好有非旁人的后台探测在继续说话，直接无缝转入 user_speaking 不丢字 */
  private transitionToListeningOrPromoteProbe() {
    const p = this.probe;
    if (!p || p.aborted || p.decided || p.promoted) {
      this.setState('listening');
      return;
    }
    if (p.lastScore?.verdict === 'bystander' || p.silenceFrames >= PROBE_SILENCE_FINAL_FRAMES) {
      this.abortProbe(p);
      this.setState('listening');
      return;
    }
    this.promoteProbe(p, false);
  }

  private startUserUtterance(forceEnroll = false) {
    const asrCfg = this.deps.getVolcAsr();
    if (!asrCfg) {
      this.sendUi({ t: 'notice', text: '火山语音识别未配置' });
      return;
    }

    this.abortProbe();
    this.lastActivityAt = Date.now();
    this.speechFrames = 0;
    this.silenceFrames = 0;
    this.utteranceFrames = 0;
    this.utteranceBytes = 0;
    this.utterancePcm = [];
    this.utterancePcmBytes = 0;
    this.utteranceForceEnroll = forceEnroll || this.nextUtteranceForceEnroll || this.pace === 'ptt';
    this.nextUtteranceForceEnroll = false;
    this.utteranceProbeScore = null;
    this.utteranceStartedAt = Date.now();
    this.partialText = '';
    this.asrDefinite = false;
    this.finalizing = false;

    try {
      this.asrStream?.abort();
    } catch {}
    this.asrStream = createVolcAsrStream(asrCfg, {
      uid: this.roomName,
      sampleRate: SILERO_SAMPLE_RATE,
      hotwords: this.deps.hotwords?.(this.acc),
      endWindowMs: this.pace === 'fast' ? 600 : 800,
      forceToSpeechMs: 900,
      wsFactory: this.deps.volcAsrWsFactory,
      onPartial: (text, info) => {
        if (this.state !== 'user_speaking') return;
        this.partialText = text;
        if (info?.definite) this.asrDefinite = true;
        this.sendUi({ t: 'user_partial', text, definite: !!info?.definite });
      },
    });

    for (const chunk of this.preroll) {
      this.utteranceBytes += chunk.length;
      this.utterancePcmBytes = this.pushBoundedPcm(this.utterancePcm, this.utterancePcmBytes, chunk);
      this.asrStream.push(chunk);
    }

    this.setState('user_speaking', this.pace === 'ptt' ? '松开发送' : '正在听你说…');
  }

  private async finishUserUtterance() {
    if (this.finalizing) return;
    this.finalizing = true;
    const asr = this.asrStream;
    this.asrStream = null;
    const vadEndAt = Date.now();
    const vadMs = this.pace === 'ptt' ? 0 : this.silenceFrames * FRAME_MS;
    const durMs = this.utteranceFrames * FRAME_MS;
    const voicedDurMs = Math.max(0, (this.utteranceFrames - (this.pace === 'ptt' ? 0 : this.silenceFrames)) * FRAME_MS);
    const durSec = Number((durMs / 1000).toFixed(2));
    const bytes = this.utteranceBytes;
    const fallbackPartial = this.partialText;
    const pcmBuf = this.utterancePcm.length ? Buffer.concat(this.utterancePcm) : Buffer.alloc(0);
    this.utterancePcm = [];
    this.utterancePcmBytes = 0;
    const forceEnroll = this.utteranceForceEnroll;
    this.utteranceForceEnroll = false;
    const probeScore = this.utteranceProbeScore;
    this.utteranceProbeScore = null;

    // 与火山流式收口并行跑整段 CAM++ 声纹核验（仅 8–25ms，零额外延迟）
    const speakerMgr = this.deps.speakerManager;
    const speakerPromise: Promise<SpeakerScoreResult | null> =
      speakerMgr && !forceEnroll && pcmBuf.length > 0 && speakerMgr.hasAnchor(this.acc, this.roomName)
        ? speakerMgr.score(this.acc, this.roomName, pcmBuf, SILERO_SAMPLE_RATE).catch(() => null)
        : Promise.resolve(null);

    let finalText = '';
    let asrMs = Math.max(0, vadEndAt - (this.utteranceStartedAt || vadEndAt));
    let asrOpenMs: number | undefined;
    let asrAfterEndMs: number | undefined;
    let asrFallback: string | undefined;
    let asrErrMsg: string | undefined;
    try {
      const res = await asr?.finish();
      finalText = (res?.text || fallbackPartial || '').trim();
      if (res) {
        asrMs = res.elapsedMs;
        asrOpenMs = res.openMs;
        asrAfterEndMs = res.afterEndMs;
      }
    } catch (err) {
      asrErrMsg = (err as Error)?.message || String(err);
      console.warn(`[livekit ${this.roomName}] ASR 收尾降级用 partial:`, asrErrMsg);
      finalText = (fallbackPartial || '').trim();
      if (finalText) asrFallback = 'asr_partial';
    } finally {
      this.finalizing = false;
    }
    const asrWaitMs = Math.max(0, Date.now() - vadEndAt);

    if (!finalText || (voicedDurMs < 550 && NOISE_ONLY_RE.test(finalText))) {
      if (asrErrMsg && !finalText) {
        const errTurnId = crypto.randomUUID();
        this.deps.timings?.begin(this.acc, errTurnId, {
          channel: 'livekit',
          call: true,
          direct: true,
          ext: 'pcm',
          durSec,
          bytes,
          asrStream: true,
          vadMs,
          asrWaitMs,
        });
        this.deps.timings?.markAsr(errTurnId, {
          asrMs: Math.max(asrMs, asrWaitMs),
          asrEngine: 'cloud',
          asrStream: true,
          asrOpenMs,
          asrAfterEndMs,
          bytes,
          durSec,
          textLen: 0,
          ok: false,
          error: asrErrMsg,
        });
      }
      this.sendUi({ t: 'user_partial', text: '' });
      this.setState('listening');
      return;
    }

    const spk = (await speakerPromise) ?? probeScore;
    if (!forceEnroll && spk && spk.verdict === 'bystander') {
      console.log(
        `[livekit ${this.roomName}] 拦截旁人发言 score=${spk.score} maxWin=${spk.maxWinScore ?? spk.score} voiced=${spk.voicedSec}s text="${finalText.slice(0, 20)}"`,
      );
      this.sendUi({ t: 'user_partial', text: '' });
      this.setState('listening');
      return;
    }

    // 未建锚前（接通初期无固定声纹）：先过滤明显低信噪比远场串音或极短碎词，避免刚接通就误收旁人声音
    const hadFixed = speakerMgr ? speakerMgr.hasFixedProfile(this.acc) : false;
    const hadAnchor = speakerMgr ? speakerMgr.hasAnchor(this.acc, this.roomName) : false;
    const voicedMeta = pcmBuf.length > 0 ? extractVoicedPcm(pcmBuf, SILERO_SAMPLE_RATE) : { voicedSec: 0, rms: 0 };
    if (!forceEnroll && !hadAnchor) {
      const frag = shouldIgnoreUnanchoredFragment({
        text: finalText,
        voicedSec: voicedMeta.voicedSec,
        voicedRms: voicedMeta.rms,
        ambientRms: this.ambientRms,
      });
      if (frag.ignore) {
        console.log(
          `[livekit ${this.roomName}] 过滤接通初期零碎背景声 (${frag.reason}, voiced=${voicedMeta.voicedSec.toFixed(2)}s, rms=${voicedMeta.rms.toFixed(4)}, ambient=${this.ambientRms.toFixed(4)}, text="${finalText.slice(0, 20)}")`,
        );
        this.sendUi({ t: 'user_partial', text: '' });
        this.setState('listening');
        return;
      }
    }

    // 更新主说话人近场音量基线与零注册声纹锚点（已录固定声纹时不漂移固定底板；未注册首句需通过近场音量+长度门限）
    if (pcmBuf.length > 0 && finalText && !isTrivialUtterance(finalText)) {
      if (hadFixed) {
        if ((forceEnroll || spk?.verdict === 'primary') && voicedMeta.voicedSec >= 0.45 && voicedMeta.rms >= 0.008) {
          this.primaryRms = forceEnroll || this.primaryRms === 0 ? voicedMeta.rms : this.primaryRms * 0.75 + voicedMeta.rms * 0.25;
        }
      } else if (forceEnroll || !hadAnchor || spk?.verdict === 'primary') {
        const allowEnroll = hadAnchor
          ? { allow: true, reason: 'update' }
          : canEnrollZeroRegAnchor({
              text: finalText,
              voicedSec: voicedMeta.voicedSec,
              voicedRms: voicedMeta.rms,
              ambientRms: this.ambientRms,
              forceEnroll,
            });
        if (allowEnroll.allow) {
          if (voicedMeta.voicedSec >= 0.45 && voicedMeta.rms >= 0.008) {
            this.primaryRms = forceEnroll || this.primaryRms === 0 ? voicedMeta.rms : this.primaryRms * 0.75 + voicedMeta.rms * 0.25;
          }
          if (speakerMgr) {
            const enrollP = speakerMgr.enrollOrUpdate(this.acc, this.roomName, pcmBuf, SILERO_SAMPLE_RATE, forceEnroll).catch(() => false);
            if (forceEnroll || !hadAnchor) {
              await Promise.race([enrollP, new Promise((r) => setTimeout(r, 60))]);
            }
          }
        } else {
          console.log(
            `[livekit ${this.roomName}] 首句未达零注册建底板门限 (${allowEnroll.reason}, voiced=${voicedMeta.voicedSec.toFixed(2)}s, rms=${voicedMeta.rms.toFixed(4)}, ambient=${this.ambientRms.toFixed(4)})`,
          );
        }
      }
    }

    this.sendToAwen(finalText, {
      vadEndAt,
      vadMs,
      durSec,
      bytes,
      asrMs,
      asrOpenMs,
      asrAfterEndMs,
      asrWaitMs,
      fallback: asrFallback,
      ...(spk ? { speakerScore: spk.score, speakerVerdict: spk.verdict } : {}),
    });
  }

  private finalizePlayback(
    pb: TurnPlaybackMeta | null,
    opts: { canceled?: string; ok?: boolean; error?: string; forceFlush?: boolean } = {},
  ) {
    if (!pb || pb.finalized) return;
    pb.finalized = true;
    const playError = pb.playErrors.length ? [...new Set(pb.playErrors)].join('；') : undefined;
    const failedAllTts = !opts.canceled && pb.sentFrames === 0 && pb.playErrors.length > 0;
    this.deps.timings?.markLiveKitPlayback(pb.turnId, {
      ttsFirstMs: pb.ttsFirstMs,
      ttsEngine: pb.sentFrames > 0 || pb.ttsFirstMs != null ? 'volc' : undefined,
      maxGapMs: pb.sentFrames > 0 ? pb.maxGapMs : undefined,
      streamed: pb.streamed,
      playError,
      canceled: opts.canceled,
      ok: opts.ok === false || failedAllTts ? false : undefined,
      error: opts.error || (failedAllTts ? pb.playErrors[0] : undefined),
      done: true,
      forceFlush: opts.forceFlush,
    });
    if (this.currentPlayback === pb) this.currentPlayback = null;
  }

  private stopTtsPlayback(cancelReason?: string) {
    this.ttsGen++;
    if (this.currentPlayback) {
      this.finalizePlayback(this.currentPlayback, { canceled: cancelReason });
    }
    try {
      this.activeTtsAbort?.abort();
    } catch {}
    this.activeTtsAbort = null;
    for (const item of this.ttsQueue) {
      try {
        item.abortCtrl.abort();
      } catch {}
    }
    this.ttsQueue = [];
    this.ttsStreamEnded = true;
    try {
      this.audioSource?.clearQueue();
    } catch {}
  }

  private cancelActiveTurn(reason: 'barge_in' | 'continue') {
    const turn = this.activeTurn;
    if (!turn || turn.canceled) return;
    turn.canceled = true;
    clearTimeout(turn.timeoutTimer);
    clearTimeout(turn.streamFinishTimer);
    this.activeTurn = null;
    if (this.currentPlayback?.turnId === turn.turnId) {
      this.finalizePlayback(this.currentPlayback, { canceled: reason });
    }
    this.deps.cancelTurn(this.acc, { turnId: turn.turnId, roundId: turn.roundId, reason });
  }

  private triggerInterrupt(source: 'manual' | 'voice_barge_in') {
    console.log(`[livekit ${this.roomName}] 触发打断 (${source})`);
    this.stopTtsPlayback(source);
    this.cancelActiveTurn('barge_in');
    this.sendUi({ t: 'notice', text: source === 'manual' ? '已打断' : '检测到插话，已打断' });
    if (source === 'manual') {
      this.setState('listening', '已打断，请继续说');
    }
  }

  private sendToAwen(userText: string, asrMeta: UtteranceAsrMeta) {
    this.stopTtsPlayback('barge_in');
    this.cancelActiveTurn('barge_in');
    const gen = ++this.ttsGen;
    this.ttsQueue = [];
    this.ttsStreamEnded = false;
    this.awenFirstMs = null;
    this.ttsFirstMs = null;
    this.emittedTtsMetrics = false;

    const turnId = crypto.randomUUID();
    this.lastTurnId = turnId;
    const deliveredAt = Date.now();
    this.sendUi({ t: 'user_final', text: userText, turnId });

    this.deps.timings?.begin(this.acc, turnId, {
      channel: 'livekit',
      call: true,
      direct: true,
      ext: 'pcm',
      durSec: asrMeta.durSec,
      bytes: asrMeta.bytes,
      asrStream: true,
      vadMs: asrMeta.vadMs,
      asrWaitMs: asrMeta.asrWaitMs,
      ...(asrMeta.fallback ? { fallback: asrMeta.fallback } : {}),
    });
    this.deps.timings?.markAsr(turnId, {
      asrMs: asrMeta.asrMs,
      asrEngine: 'cloud',
      asrStream: true,
      asrOpenMs: asrMeta.asrOpenMs,
      asrAfterEndMs: asrMeta.asrAfterEndMs,
      bytes: asrMeta.bytes,
      durSec: asrMeta.durSec,
      textLen: userText.length,
      ...(asrMeta.fallback ? { fallback: asrMeta.fallback } : {}),
      ...(asrMeta.speakerScore != null ? { speakerScore: asrMeta.speakerScore } : {}),
      ...(asrMeta.speakerVerdict ? { speakerVerdict: asrMeta.speakerVerdict } : {}),
      ok: true,
    });
    this.deps.timings?.markDelivered(turnId);

    const playback: TurnPlaybackMeta = {
      turnId,
      gen,
      vadEndAt: asrMeta.vadEndAt,
      vadMs: asrMeta.vadMs,
      deliveredAt,
      maxGapMs: 0,
      sentFrames: 0,
      playoutHorizon: 0,
      streamed: false,
      playErrors: [],
      finalized: false,
    };
    this.currentPlayback = playback;

    const turn: ActiveTurnState = {
      turnId,
      gen,
      startedAt: deliveredAt,
      firstDeltaAt: 0,
      rawAcc: '',
      spokenSoFar: '',
      pendingSpeak: '',
      emittedCount: 0,
      done: false,
      canceled: false,
    };
    this.activeTurn = turn;

    turn.timeoutTimer = setTimeout(() => {
      if (!turn.done && !turn.canceled && this.activeTurn === turn) {
        if (turn.rawAcc) {
          this.finishTurn(turn, turn.rawAcc);
        } else {
          turn.canceled = true;
          this.activeTurn = null;
          this.finalizePlayback(playback, { canceled: 'timeout', ok: false, error: '等待 Awen 回复超时', forceFlush: true });
          this.sendUi({ t: 'notice', text: '等待 Awen 回复超时' });
          this.transitionToListeningOrPromoteProbe();
        }
      }
    }, 45_000);
    turn.timeoutTimer.unref?.();

    this.bargeInFrames = 0;
    this.probeSuppressedUntil = 0;
    this.probeSuppressSilenceFrames = 0;
    this.setState('thinking');
    this.deps.warmCall(this.acc, true, 90_000, this.roomName);
    const res = this.deps.deliverTurn(this.acc, { text: userText, turnId, project: this.project });
    if (res.roundId) turn.roundId = res.roundId;
    if (!res.delivered) {
      clearTimeout(turn.timeoutTimer);
      turn.canceled = true;
      if (this.activeTurn === turn) this.activeTurn = null;
      this.finalizePlayback(playback, { ok: false, error: '投递 Awen 失败', forceFlush: true });
      this.setState('listening');
    }
  }

  private enqueueTurnText(turn: ActiveTurnState, flush: boolean) {
    if (turn.gen !== this.ttsGen || this.closed || turn.canceled) return;
    const cleaned = cleanTextForSpeech(turn.rawAcc);
    if (cleaned.length > turn.spokenSoFar.length && cleaned.startsWith(turn.spokenSoFar)) {
      turn.pendingSpeak += cleaned.slice(turn.spokenSoFar.length);
      turn.spokenSoFar = cleaned;
    } else if (flush && cleaned && !turn.spokenSoFar) {
      turn.pendingSpeak += cleaned;
      turn.spokenSoFar = cleaned;
    }

    const { chunks, rest } = extractSpeakableChunks(turn.pendingSpeak, { emittedCount: turn.emittedCount, flush });
    turn.pendingSpeak = rest;
    for (const sentence of chunks) {
      turn.emittedCount++;
      this.enqueueTtsSentence(turn.gen, sentence);
    }
    if (flush) {
      this.ttsStreamEnded = true;
      this.maybeStartTtsDrain(turn.gen);
    }
  }

  private finishTurn(turn: ActiveTurnState, finalText: string) {
    if (turn.done || turn.canceled) return;
    turn.done = true;
    clearTimeout(turn.timeoutTimer);
    clearTimeout(turn.streamFinishTimer);
    if (this.activeTurn === turn) this.activeTurn = null;
    if (finalText.length > turn.rawAcc.length) {
      turn.rawAcc = finalText;
    }
    this.sendUi({ t: 'awen_done', text: turn.rawAcc });
    this.enqueueTurnText(turn, true);
    if (turn.emittedCount === 0 && !this.ttsDraining) {
      if (this.currentPlayback?.gen === turn.gen) {
        this.finalizePlayback(this.currentPlayback);
      }
      if (this.state === 'thinking') {
        this.transitionToListeningOrPromoteProbe();
      }
    }
  }

  public onVoiceStream(m: { voiceTurnId?: string; roundId?: string; text?: string; done?: boolean }) {
    const turn = this.activeTurn;
    if (!turn || turn.done || turn.canceled || this.closed) return;
    if (!m.voiceTurnId || m.voiceTurnId !== turn.turnId) return;
    if (m.roundId && !turn.roundId) turn.roundId = m.roundId;
    if (turn.roundId && m.roundId && m.roundId !== turn.roundId) return;

    if (m.text) {
      if (this.currentPlayback?.gen === turn.gen) this.currentPlayback.streamed = true;
      if (!turn.firstDeltaAt) {
        turn.firstDeltaAt = Date.now();
        this.awenFirstMs = turn.firstDeltaAt - turn.startedAt;
      }
      turn.rawAcc += m.text;
      this.sendUi({ t: 'awen_delta', delta: m.text, totalText: turn.rawAcc });
      this.enqueueTurnText(turn, false);
    }
    if (m.done) {
      turn.streamFinishTimer = setTimeout(() => {
        if (!turn.done && !turn.canceled) {
          this.finishTurn(turn, turn.rawAcc);
        }
      }, 1200);
      turn.streamFinishTimer.unref?.();
    }
  }

  public onSupMsg(ev: { voiceTurnId?: string; text?: string; title?: string }) {
    const turn = this.activeTurn;
    if (!turn || turn.done || turn.canceled || this.closed) return;
    if (!ev.voiceTurnId || ev.voiceTurnId !== turn.turnId) return;

    const fullText = String(ev.text || ev.title || '').trim();
    if (!fullText) return;

    if (!turn.rawAcc) {
      if (!turn.firstDeltaAt) {
        turn.firstDeltaAt = Date.now();
        this.awenFirstMs = turn.firstDeltaAt - turn.startedAt;
      }
      turn.rawAcc = fullText;
      this.sendUi({ t: 'awen_delta', delta: fullText, totalText: fullText });
    } else if (fullText.startsWith(turn.rawAcc) && fullText.length > turn.rawAcc.length) {
      const tail = fullText.slice(turn.rawAcc.length);
      turn.rawAcc = fullText;
      this.sendUi({ t: 'awen_delta', delta: tail, totalText: fullText });
    }
    this.finishTurn(turn, fullText);
  }

  private enqueueTtsSentence(gen: number, text: string) {
    if (gen !== this.ttsGen || this.closed) return;
    const item: TtsQueueItem = {
      text,
      chunks: [],
      done: false,
      error: null,
      waiters: [],
      started: false,
      abortCtrl: new AbortController(),
    };
    this.ttsQueue.push(item);
    const inFlight = this.ttsQueue.filter((x) => x.started && !x.done).length;
    if (inFlight < 2) {
      this.startTtsItem(gen, item);
    }
    this.maybeStartTtsDrain(gen);
  }

  private startTtsItem(gen: number, item: TtsQueueItem) {
    if (item.started || gen !== this.ttsGen || this.closed) return;
    const ttsCfg = this.deps.getVolcTts();
    if (!ttsCfg) {
      item.done = true;
      item.error = new Error('火山 TTS 未配置');
      return;
    }
    item.started = true;
    const reqStartAt = Date.now();
    const pb = this.currentPlayback?.gen === gen ? this.currentPlayback : null;
    const wake = () => {
      while (item.waiters.length) item.waiters.shift()?.();
    };
    void streamVolcPcm(ttsCfg, {
      text: item.text,
      speaker: this.speaker,
      rate: this.rate,
      uid: this.roomName,
      signal: item.abortCtrl.signal,
      onChunk: (buf) => {
        if (gen !== this.ttsGen || this.closed) return;
        if (pb && pb.ttsFirstMs == null) {
          pb.ttsFirstMs = Math.max(0, Date.now() - reqStartAt);
          if (this.ttsFirstMs == null) this.ttsFirstMs = pb.ttsFirstMs;
        }
        item.chunks.push(buf);
        wake();
      },
    })
      .then((res) => {
        if (pb && pb.ttsFirstMs == null) pb.ttsFirstMs = res.firstChunkMs;
        if (this.ttsFirstMs == null) this.ttsFirstMs = res.firstChunkMs;
        item.done = true;
        wake();
      })
      .catch((err) => {
        item.error = err as Error;
        item.done = true;
        wake();
      });
  }

  private maybeStartTtsDrain(gen: number) {
    if (this.ttsDraining || gen !== this.ttsGen || this.closed) return;
    if (this.ttsQueue.length === 0) {
      if (this.ttsStreamEnded && this.state !== 'user_speaking') {
        this.transitionToListeningOrPromoteProbe();
      }
      return;
    }
    this.ttsDraining = true;
    void this.drainTtsLoop(gen);
  }

  private async drainTtsLoop(gen: number) {
    const rtc = this.rtcMod;
    const source = this.audioSource;
    const pb = this.currentPlayback?.gen === gen ? this.currentPlayback : null;
    if (!rtc || !source) {
      this.ttsDraining = false;
      if (pb) this.finalizePlayback(pb, { ok: false, error: 'LiveKit 音频源未就绪' });
      return;
    }

    let leftover: Buffer = Buffer.alloc(0);

    const pushPcmBytes = async (buf: Buffer): Promise<boolean> => {
      const combined = leftover.length ? Buffer.concat([leftover, buf]) : buf;
      const frameBytes = TTS_FRAME_SAMPLES * 2;
      let off = 0;
      while (off + frameBytes <= combined.length) {
        if (gen !== this.ttsGen || this.closed) return false;
        const slice = combined.subarray(off, off + frameBytes);
        off += frameBytes;
        const int16 = new Int16Array(TTS_FRAME_SAMPLES);
        for (let i = 0; i < TTS_FRAME_SAMPLES; i++) {
          int16[i] = slice.readInt16LE(i * 2);
        }
        if (pb) {
          const now = Date.now();
          if (pb.sentFrames > 0 && now > pb.playoutHorizon) {
            pb.maxGapMs = Math.max(pb.maxGapMs, now - pb.playoutHorizon);
          }
          pb.playoutHorizon = Math.max(now, pb.playoutHorizon) + TTS_FRAME_MS;
          pb.sentFrames++;
        }
        await source.captureFrame(new rtc.AudioFrame(int16, TTS_SAMPLE_RATE, 1, TTS_FRAME_SAMPLES));
      }
      leftover = Buffer.from(combined.subarray(off));
      return true;
    };

    try {
      while (!this.closed && gen === this.ttsGen) {
        if (this.ttsQueue.length === 0) {
          if (this.ttsStreamEnded) break;
          await new Promise((r) => setTimeout(r, 25));
          continue;
        }

        const item = this.ttsQueue.shift()!;
        this.activeTtsAbort = item.abortCtrl;
        if (!item.started) this.startTtsItem(gen, item);
        if (this.ttsQueue[0] && !this.ttsQueue[0].started) {
          this.startTtsItem(gen, this.ttsQueue[0]);
        }

        while (!this.closed && gen === this.ttsGen) {
          if (item.chunks.length > 0) {
            if (this.state !== 'speaking') {
              this.setState('speaking');
            }
            if (!this.emittedTtsMetrics) {
              this.emittedTtsMetrics = true;
              const now = Date.now();
              const startedAt = pb?.deliveredAt ?? this.activeTurn?.startedAt ?? now;
              const ttfaMs = Math.max(0, now - startedAt);
              const e2eFirstAudioMs = pb ? Math.max(0, now - pb.vadEndAt + pb.vadMs) : ttfaMs;
              if (pb) {
                pb.firstAudioAt = now;
                pb.playoutHorizon = now;
                this.deps.timings?.markLiveKitPlayback(pb.turnId, {
                  ttsFirstMs: pb.ttsFirstMs,
                  ttsEngine: 'volc',
                  e2eFirstAudioMs,
                  streamed: pb.streamed,
                });
              }
              this.sendUi({
                t: 'metrics',
                ...(pb ? { turnId: pb.turnId } : {}),
                ttfaMs,
                e2eFirstAudioMs,
                awenFirstMs: this.awenFirstMs,
                ttsFirstMs: pb?.ttsFirstMs ?? this.ttsFirstMs,
              });
            }
            const chunk = item.chunks.shift()!;
            const ok = await pushPcmBytes(chunk);
            if (!ok) return;
            continue;
          }
          if (item.done) {
            if (item.error && !item.abortCtrl.signal.aborted) {
              console.warn(`[livekit ${this.roomName}] TTS 句段失败:`, item.error.message);
              if (pb) {
                pb.playErrors.push(`tts: ${item.error.message}`);
                this.deps.timings?.markLiveKitPlayback(pb.turnId, { playError: `tts: ${item.error.message}` });
              }
            }
            break;
          }
          await new Promise<void>((r) => item.waiters.push(r));
        }
      }

      if (leftover.length > 0 && !this.closed && gen === this.ttsGen) {
        const padded = Buffer.alloc(TTS_FRAME_SAMPLES * 2);
        leftover.copy(padded);
        await pushPcmBytes(padded);
      }

      if (!this.closed && gen === this.ttsGen) {
        await source.waitForPlayout().catch(() => {});
      }
    } catch (err) {
      if (!this.closed && gen === this.ttsGen) {
        const msg = (err as Error)?.message || String(err);
        console.warn(`[livekit ${this.roomName}] 音频推流失败:`, msg);
        if (pb) {
          pb.playErrors.push(`capture: ${msg}`);
          this.deps.timings?.markLiveKitPlayback(pb.turnId, { playError: `capture: ${msg}` });
        }
      }
    } finally {
      this.ttsDraining = false;
      if (pb) {
        this.finalizePlayback(pb, gen !== this.ttsGen || this.closed ? { canceled: this.closed ? 'closed' : 'barge_in' } : {});
      }
      if (!this.closed && gen === this.ttsGen && this.state === 'speaking') {
        this.transitionToListeningOrPromoteProbe();
      }
    }
  }

  async close(reason = 'closed'): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    console.log(`[livekit ${this.roomName}] 关闭会话 (${reason})`);
    if (this.emptyTimer) clearTimeout(this.emptyTimer);
    if (this.warmTimer) clearInterval(this.warmTimer);
    this.abortProbe();
    this.stopTtsPlayback(reason);
    this.cancelActiveTurn('barge_in');
    try {
      this.asrStream?.abort();
    } catch {}
    this.deps.speakerManager?.clearCall(this.acc, this.roomName);
    this.deps.warmCall(this.acc, false, 15_000, this.roomName);
    try {
      await this.localTrack?.close();
    } catch {}
    try {
      await this.audioSource?.close();
    } catch {}
    try {
      await this.room?.disconnect();
    } catch {}
    this.onClosed();
  }
}

export function createLiveKitCall(deps: LiveKitCallDeps) {
  const env = deps.env ?? process.env;
  const lkUrl = (env.LIVEKIT_URL || 'ws://127.0.0.1:7880').trim();
  const apiKey = (env.LIVEKIT_API_KEY || '').trim();
  const apiSecret = (env.LIVEKIT_API_SECRET || '').trim();
  const vadModelPath = defaultVadModelPath(env);

  const sessions = new Map<string, LiveKitCallSession>(); // roomName -> session

  const isEnabled = (): boolean => Boolean(apiKey && apiSecret && deps.getVolcAsr() && deps.getVolcTts());

  const mintToken = async (roomName: string, identity: string, name: string): Promise<string> => {
    const at = new AccessToken(apiKey, apiSecret, { identity, name, ttl: '2h' });
    at.addGrant({
      room: roomName,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });
    return await at.toJwt();
  };

  return {
    isEnabled,

    onVoiceStream(acc: string, m: { voiceTurnId?: string; roundId?: string; text?: string; done?: boolean }) {
      for (const s of sessions.values()) {
        if (s.acc === acc) s.onVoiceStream(m);
      }
    },

    onSupMsg(acc: string, ev: { voiceTurnId?: string; text?: string; title?: string }) {
      for (const s of sessions.values()) {
        if (s.acc === acc) s.onSupMsg(ev);
      }
    },

    async handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, acc: string): Promise<boolean> {
      const p = url.pathname;
      if (!p.startsWith('/api/voice/livekit/')) return false;
      const route = `${req.method} ${p}`;

      if (route === 'POST /api/voice/livekit/join') {
        if (!isEnabled()) {
          sendJson(res, 503, { error: '当前服务器未开启 LiveKit 实时通话' });
          return true;
        }
        try {
          const body = await readJsonBody(req);
          const ttsCfg = deps.getVolcTts()!;
          const rawSpeaker = typeof body.speaker === 'string' ? body.speaker.trim() : '';
          const speaker = rawSpeaker && rawSpeaker !== 'default' && SPEAKER_RE.test(rawSpeaker) ? rawSpeaker : ttsCfg.speaker;
          const rate = typeof body.rate === 'number' && Number.isFinite(body.rate) ? Math.max(0.5, Math.min(2, body.rate)) : 1.0;
          const pace: LiveKitPace = body.pace === 'fast' || body.pace === 'ptt' ? body.pace : 'natural';
          const project = typeof body.project === 'string' && body.project.trim() ? body.project.trim() : null;

          // 同一账号重新发起通话时先关掉旧会话
          for (const [oldRoom, oldSess] of [...sessions.entries()]) {
            if (oldSess.acc === acc) {
              sessions.delete(oldRoom);
              await oldSess.close('replaced');
            }
          }

          if (sessions.size >= MAX_CONCURRENT_CALLS) {
            for (const [oldRoom, oldSess] of [...sessions.entries()]) {
              if (oldSess.idleMs() > 120_000) {
                sessions.delete(oldRoom);
                await oldSess.close('evicted');
              }
            }
            if (sessions.size >= MAX_CONCURRENT_CALLS) {
              sendJson(res, 429, { error: '当前实时通话人数已满，请稍后再试' });
              return true;
            }
          }

          const roomName = `awen-${crypto.randomBytes(5).toString('hex')}`;
          const userIdentity = `user-${crypto.randomBytes(3).toString('hex')}`;
          const agentIdentity = `awen-${crypto.randomBytes(3).toString('hex')}`;
          const [token, agentToken] = await Promise.all([
            mintToken(roomName, userIdentity, 'User'),
            mintToken(roomName, agentIdentity, 'Awen'),
          ]);

          const session = new LiveKitCallSession(
            roomName,
            acc,
            lkUrl,
            agentToken,
            deps,
            vadModelPath,
            speaker,
            rate,
            pace,
            project,
            () => {
              sessions.delete(roomName);
            },
          );
          sessions.set(roomName, session);
          await session.start();

          sendJson(res, 200, {
            ok: true,
            roomName,
            token,
            speaker,
            rate,
            pace,
            vadMode: session.vadMode,
            speakerEnrolled: !!deps.speakerManager?.hasFixedProfile(acc),
          });
        } catch (err) {
          console.error('[livekit join]', err);
          sendJson(res, 500, { error: (err as Error)?.message || 'LiveKit 通话启动失败' });
        }
        return true;
      }

      if (route === 'POST /api/voice/livekit/leave') {
        try {
          const body = await readJsonBody(req);
          const roomName = typeof body.roomName === 'string' ? body.roomName : '';
          const sess = roomName ? sessions.get(roomName) : undefined;
          if (sess && sess.acc === acc) {
            sessions.delete(roomName);
            await sess.close('user_leave');
          }
          sendJson(res, 200, { ok: true });
        } catch (err) {
          sendJson(res, 400, { error: (err as Error)?.message || '参数无效' });
        }
        return true;
      }

      return false;
    },

    async closeAll(): Promise<void> {
      const list = [...sessions.values()];
      sessions.clear();
      await Promise.all(list.map((s) => s.close('shutdown').catch(() => {})));
    },
  };
}
