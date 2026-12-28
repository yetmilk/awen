// 语音全链路耗时打点（relay 侧）：
// 覆盖完整链路：静音断句(vadMs) → 录音上传/推流(uploadMs) → 云端/本机识别(asrMs/asrEngine/asrStream)
// → 服务端直投/往返(direct) → Awen 首句(awenFirstMs) / 整轮结束(awenDoneMs) → TTS 首句(ttsFirstMs) → 首句出声总延迟(e2eFirstAudioMs)。
// 写 DATA_DIR/timing/voice.jsonl（超 5MB 轮转 .1），并在关键节点输出一行 [voice-timing] 日志，只记耗时和元信息，不记语音/对话原文。
import fs from 'node:fs';
import path from 'node:path';
import { fmtMs } from '../../shared/awentiming';

const MAX_BYTES = 5 * 1024 * 1024;
const STALE_MS = 10 * 60_000;

export interface VoiceTurnRecord {
  at: string;
  turnId: string;
  acc: string;
  roundId?: string;
  /** 语音通道标识（livekit / ws / http；旧记录缺省） */
  channel?: 'livekit' | 'ws' | 'http';
  call: boolean;
  direct: boolean;
  ext?: string;
  durSec?: number;
  bytes?: number;
  uploadMs?: number;
  asrMs?: number;
  asrEngine?: 'cloud' | 'local';
  asrStream?: boolean;
  asrOpenMs?: number;
  asrAfterEndMs?: number;
  textLen?: number;
  /** 投递后等待进入 Awen 轮次的排队耗时（毫秒） */
  queueMs?: number;
  awenFirstMs?: number;
  awenFirstSource?: 'stream' | 'post_message' | 'done';
  awenDoneMs?: number;
  awenEngine?: string;
  awenModel?: string;
  awenWarm?: boolean;
  awenContinued?: boolean;
  awenInputChars?: number;
  /** 客户端或 LiveKit 服务端实测：VAD 等待、上传耗时、首句 TTS、端到端首声耗时 */
  vadMs?: number;
  uploadClientMs?: number;
  ttsFirstMs?: number;
  maxGapMs?: number;
  ttsEngine?: string;
  e2eFirstAudioMs?: number;
  streamed?: boolean;
  /** 边说边转没成、改走整段识别或 LiveKit 降级用 partial 的原因 */
  fallback?: string;
  /** 改走整段之前，白等流式结果的时间 */
  streamWaitMs?: number;
  /** 判定说完 → 拿到文字（不含断句等待） */
  asrWaitMs?: number;
  /** 播放 / TTS 报错（哪一步、什么错；LiveKit 涵盖服务端 TTS、AudioSource 与客户端播放） */
  playError?: string;
  /** 声纹核验得分与判定 */
  speakerScore?: number;
  speakerVerdict?: string;
  /** 通话中途打断 / 取消 / 超时 / 挂断原因 */
  canceled?: string;
  ok: boolean;
  error?: string;
}

interface LiveTurn {
  rec: VoiceTurnRecord;
  createdAt: number;
  deliveredAt?: number;
  flushed?: boolean;
  awenDone?: boolean;
  playbackDone?: boolean;
  cancelTimer?: NodeJS.Timeout;
}

const cleanNum = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
};

export function formatVoiceTimingLine(r: VoiceTurnRecord): string {
  const asrDetail = [
    r.asrEngine === 'cloud' ? (r.asrStream ? '火山流式' : '火山云端') : r.asrEngine === 'local' ? '本机Whisper' : '',
    r.asrAfterEndMs != null ? `收口 ${fmtMs(r.asrAfterEndMs)}` : '',
    r.asrOpenMs != null ? `建连 ${fmtMs(r.asrOpenMs)}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const awenDetail = [
    r.awenFirstSource,
    r.awenEngine && r.awenModel ? `${r.awenEngine}/${r.awenModel}` : r.awenModel,
    r.awenWarm === true ? '热进程' : r.awenWarm === false ? '现起' : '',
    r.awenContinued ? '续聊' : '',
    r.awenInputChars != null ? `${r.awenInputChars}字` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const parts = [
    `[voice-timing] t=${r.turnId.slice(0, 8)} ${r.acc}${r.channel === 'livekit' ? ' LiveKit' : ''}${r.call ? ' 通话' : ' 语音'}${r.direct ? ' 直投' : ''}`,
    r.e2eFirstAudioMs != null ? `首声端到端 ${fmtMs(r.e2eFirstAudioMs)}` : '',
    r.vadMs != null ? `断句 ${fmtMs(r.vadMs)}` : '',
    r.uploadMs != null ? `上传 ${fmtMs(r.uploadMs)}` : r.uploadClientMs != null ? `上传 ${fmtMs(r.uploadClientMs)}` : '',
    r.asrMs != null ? `识别 ${fmtMs(r.asrMs)}${asrDetail ? `（${asrDetail}）` : ''}` : '',
    r.fallback ? `改走整段（${r.fallback}${r.streamWaitMs != null ? `，先等了 ${fmtMs(r.streamWaitMs)}` : ''}）` : '',
    r.asrWaitMs != null ? `说完到出字 ${fmtMs(r.asrWaitMs)}` : '',
    r.queueMs != null && (r.queueMs > 0 || r.channel === 'livekit') ? `排队 ${fmtMs(r.queueMs)}` : '',
    r.awenFirstMs != null ? `Awen首句 ${fmtMs(r.awenFirstMs)}${awenDetail ? `（${awenDetail}）` : ''}` : '',
    r.awenDoneMs != null ? `Awen结束 ${fmtMs(r.awenDoneMs)}` : '',
    r.ttsFirstMs != null ? `TTS首句 ${fmtMs(r.ttsFirstMs)}${r.ttsEngine ? `（${r.ttsEngine}）` : ''}` : '',
    r.maxGapMs != null ? `音频调度最大空档 ${fmtMs(r.maxGapMs)}` : '',
    r.playError ? `朗读出错（${r.playError}）` : '',
    r.speakerVerdict ? `声纹 ${r.speakerVerdict}${r.speakerScore != null ? `(${r.speakerScore.toFixed(2)})` : ''}` : '',
    r.canceled ? `取消（${r.canceled}）` : r.ok ? '成功' : `失败：${r.error ?? ''}`,
  ];
  return parts.filter(Boolean).join('｜');
}

export class VoiceTimings {
  private byTurn = new Map<string, LiveTurn>();
  private byRound = new Map<string, string>();
  private lastTurnByAcc = new Map<string, string>();

  constructor(
    private dir: string,
    private now: () => number = Date.now,
    private log: (line: string) => void = (l) => console.log(l),
  ) {}

  begin(acc: string, turnId: string, info: { channel?: 'livekit' | 'ws' | 'http'; call: boolean; direct: boolean; ext?: string; durSec?: number; bytes?: number; uploadMs?: number; asrStream?: boolean; fallback?: string; streamWaitMs?: number; vadMs?: number; asrWaitMs?: number }) {
    this.gc();
    const rec: VoiceTurnRecord = {
      at: new Date(this.now()).toISOString(),
      turnId,
      acc,
      ...(info.channel ? { channel: info.channel } : {}),
      call: info.call,
      direct: info.direct,
      ...(info.ext ? { ext: info.ext } : {}),
      ...(info.durSec != null ? { durSec: info.durSec } : {}),
      ...(info.bytes != null ? { bytes: info.bytes } : {}),
      ...(info.uploadMs != null ? { uploadMs: Math.round(info.uploadMs) } : {}),
      ...(info.asrStream ? { asrStream: true } : {}),
      ...(info.fallback ? { fallback: info.fallback } : {}),
      ...(info.streamWaitMs != null ? { streamWaitMs: Math.round(info.streamWaitMs) } : {}),
      ...(info.vadMs != null ? { vadMs: Math.round(info.vadMs) } : {}),
      ...(info.asrWaitMs != null ? { asrWaitMs: Math.round(info.asrWaitMs) } : {}),
      ok: true,
    };
    this.byTurn.set(turnId, { rec, createdAt: this.now() });
    this.lastTurnByAcc.set(acc, turnId);
  }

  markAsr(
    turnId: string,
    info: {
      asrMs: number;
      asrEngine?: 'cloud' | 'local';
      asrStream?: boolean;
      asrOpenMs?: number;
      asrAfterEndMs?: number;
      bytes?: number;
      durSec?: number;
      textLen?: number;
      fallback?: string;
      streamWaitMs?: number;
      speakerScore?: number;
      speakerVerdict?: string;
      ok: boolean;
      error?: string;
    },
  ) {
    const t = this.byTurn.get(turnId);
    if (!t) return;
    t.rec.asrMs = Math.round(info.asrMs);
    if (info.asrEngine) t.rec.asrEngine = info.asrEngine;
    if (info.asrStream != null) t.rec.asrStream = info.asrStream;
    if (info.asrOpenMs != null) t.rec.asrOpenMs = Math.round(info.asrOpenMs);
    if (info.asrAfterEndMs != null) t.rec.asrAfterEndMs = Math.round(info.asrAfterEndMs);
    if (info.bytes != null) t.rec.bytes = info.bytes;
    if (info.durSec != null) t.rec.durSec = info.durSec;
    if (info.fallback) t.rec.fallback = info.fallback.slice(0, 120);
    if (info.streamWaitMs != null) t.rec.streamWaitMs = Math.round(info.streamWaitMs);
    if (info.textLen != null) t.rec.textLen = info.textLen;
    if (info.speakerScore != null) t.rec.speakerScore = info.speakerScore;
    if (info.speakerVerdict) t.rec.speakerVerdict = info.speakerVerdict;
    if (!info.ok) {
      t.rec.ok = false;
      t.rec.error = info.error?.slice(0, 120);
      this.flush(t);
    } else if (!t.rec.call) {
      // 非通话语音消息在转写完成时立即落盘
      this.flush(t);
    }
  }

  markDelivered(turnId: string) {
    const t = this.byTurn.get(turnId);
    if (t) t.deliveredAt = this.now();
  }

  bindRound(acc: string, turnId: string | undefined, roundId: string) {
    const id = turnId || this.lastTurnByAcc.get(acc);
    if (!id) return;
    const t = this.byTurn.get(id);
    if (!t || t.rec.roundId) return;
    if (this.now() - t.createdAt > 60_000) return;
    const now = this.now();
    t.rec.roundId = roundId;
    if (t.deliveredAt != null) t.rec.queueMs = Math.max(0, now - t.deliveredAt);
    else t.deliveredAt = now;
    this.byRound.set(roundId, id);
  }

  markAwenFirst(roundId: string, source: 'stream' | 'post_message' | 'done') {
    const turnId = this.byRound.get(roundId);
    if (!turnId) return;
    const t = this.byTurn.get(turnId);
    if (!t || t.rec.awenFirstMs != null) return;
    t.rec.awenFirstMs = Math.max(0, this.now() - (t.deliveredAt ?? t.createdAt));
    t.rec.awenFirstSource = source;
  }

  markAwenDone(
    roundId: string,
    info: { ok: boolean; error?: string; engine?: string; model?: string; warm?: boolean; continued?: boolean; inputChars?: number; canceled?: string },
  ) {
    const turnId = this.byRound.get(roundId);
    if (!turnId) return;
    this.byRound.delete(roundId);
    const t = this.byTurn.get(turnId);
    if (!t) return;
    t.awenDone = true;
    t.rec.awenDoneMs = Math.max(0, this.now() - (t.deliveredAt ?? t.createdAt));
    if (t.rec.awenFirstMs == null && info.ok) {
      t.rec.awenFirstMs = t.rec.awenDoneMs;
      t.rec.awenFirstSource = 'done';
    }
    if (info.engine) t.rec.awenEngine = info.engine;
    if (info.model) t.rec.awenModel = info.model;
    if (info.warm != null) t.rec.awenWarm = info.warm;
    if (info.continued != null) t.rec.awenContinued = info.continued;
    if (info.inputChars != null) t.rec.awenInputChars = info.inputChars;
    if (info.canceled && !t.rec.canceled) t.rec.canceled = info.canceled.slice(0, 40);
    if (!info.ok) {
      t.rec.ok = false;
      t.rec.error = info.error?.slice(0, 120);
    }
    if (t.rec.channel === 'livekit') {
      if (!t.flushed && (t.playbackDone || (!info.ok && !info.canceled))) {
        this.flush(t);
      }
      return;
    }
    // 非通话或失败时立刻落盘；通话时等客户端上报首句 TTS（或已上报过）
    if (!t.rec.call || !info.ok || t.rec.e2eFirstAudioMs != null) {
      this.flush(t);
    }
  }

  /** LiveKit 服务端回放与播放异常打点：聚合首声、TTS、卡顿空档、取消及播放报错，与 Awen 结束协同落盘一次 */
  markLiveKitPlayback(
    turnId: string,
    info: {
      vadMs?: number;
      asrWaitMs?: number;
      ttsFirstMs?: number;
      ttsEngine?: string;
      e2eFirstAudioMs?: number;
      maxGapMs?: number;
      streamed?: boolean;
      playError?: string;
      canceled?: string;
      ok?: boolean;
      error?: string;
      done?: boolean;
      forceFlush?: boolean;
    },
  ): VoiceTurnRecord | undefined {
    const t = this.byTurn.get(turnId);
    if (!t) return undefined;
    const vad = cleanNum(info.vadMs);
    if (vad != null) t.rec.vadMs = vad;
    const wait = cleanNum(info.asrWaitMs);
    if (wait != null) t.rec.asrWaitMs = wait;
    const tts = cleanNum(info.ttsFirstMs);
    if (tts != null && t.rec.ttsFirstMs == null) t.rec.ttsFirstMs = tts;
    if (info.ttsEngine) t.rec.ttsEngine = info.ttsEngine.slice(0, 24);
    const e2e = cleanNum(info.e2eFirstAudioMs);
    if (e2e != null && t.rec.e2eFirstAudioMs == null) t.rec.e2eFirstAudioMs = e2e;
    const gap = cleanNum(info.maxGapMs);
    if (gap != null) t.rec.maxGapMs = Math.max(t.rec.maxGapMs ?? 0, gap);
    if (typeof info.streamed === 'boolean') t.rec.streamed = t.rec.streamed === true || info.streamed;
    if (info.playError) {
      const cleanErr = info.playError.replace(/\s+/g, ' ').trim().slice(0, 200);
      if (cleanErr) {
        t.rec.playError = t.rec.playError
          ? t.rec.playError.includes(cleanErr)
            ? t.rec.playError
            : `${t.rec.playError}；${cleanErr}`.slice(0, 200)
          : cleanErr;
      }
    }
    if (info.canceled && !t.rec.canceled) t.rec.canceled = info.canceled.slice(0, 40);
    if (info.ok === false) {
      t.rec.ok = false;
      if (info.error && !t.rec.error) t.rec.error = info.error.slice(0, 120);
    }
    if (info.done) t.playbackDone = true;

    if (t.flushed) {
      // 落盘后才到达的客户端播放报错仍补写一条，避免漏记无声原因
      if (info.playError) this.flush(t);
      return t.rec;
    }
    if (info.forceFlush || (t.playbackDone && (t.awenDone || !t.rec.roundId))) {
      this.flush(t);
    } else if (t.playbackDone && t.rec.canceled && !t.cancelTimer) {
      // 打断后等 sup_done 回填热进程/续聊信息，最多等 5 秒兜底落盘
      t.cancelTimer = setTimeout(() => {
        t.cancelTimer = undefined;
        if (!t.flushed) this.flush(t);
      }, 5_000);
      t.cancelTimer.unref?.();
    }
    return t.rec;
  }

  reportClient(acc: string, data: Record<string, unknown>): VoiceTurnRecord | undefined {
    const turnId = typeof data.turnId === 'string' && data.turnId ? data.turnId : this.lastTurnByAcc.get(acc);
    let t = turnId ? this.byTurn.get(turnId) : undefined;
    if (!t) {
      const id = turnId || `c-${this.now().toString(36)}`;
      t = { rec: { at: new Date(this.now()).toISOString(), turnId: id, acc, call: true, direct: data.direct === true, ok: true }, createdAt: this.now() };
      this.byTurn.set(id, t);
    }
    const vad = cleanNum(data.vadMs);
    const up = cleanNum(data.uploadClientMs);
    const wait = cleanNum(data.asrWaitMs);
    if (wait != null) t.rec.asrWaitMs = wait;
    const gap = cleanNum(data.maxGapMs);
    if (gap != null) t.rec.maxGapMs = gap;
    const tts = cleanNum(data.ttsFirstMs);
    const e2e = cleanNum(data.e2eFirstAudioMs);
    if (vad != null) t.rec.vadMs = vad;
    if (up != null) t.rec.uploadClientMs = up;
    if (tts != null) t.rec.ttsFirstMs = tts;
    if (typeof data.ttsEngine === 'string' && data.ttsEngine) t.rec.ttsEngine = data.ttsEngine.slice(0, 24);
    if (e2e != null) t.rec.e2eFirstAudioMs = e2e;
    if (typeof data.playError === 'string' && data.playError) t.rec.playError = data.playError.replace(/\s+/g, ' ').slice(0, 200);
    if (typeof data.streamed === 'boolean') t.rec.streamed = data.streamed;
    this.flush(t);
    return t.rec;
  }

  get(turnId: string): VoiceTurnRecord | undefined {
    return this.byTurn.get(turnId)?.rec;
  }

  private flush(t: LiveTurn) {
    if (t.cancelTimer) {
      clearTimeout(t.cancelTimer);
      t.cancelTimer = undefined;
    }
    t.rec.at = new Date(this.now()).toISOString();
    this.log(formatVoiceTimingLine(t.rec));
    t.flushed = true;
    this.write(t.rec);
  }

  private gc() {
    const cut = this.now() - STALE_MS;
    for (const [id, t] of this.byTurn) {
      if (t.createdAt < cut) {
        if (t.cancelTimer) clearTimeout(t.cancelTimer);
        if (!t.flushed) this.write(t.rec);
        this.byTurn.delete(id);
      }
    }
    for (const [rid, tid] of this.byRound) {
      if (!this.byTurn.has(tid)) this.byRound.delete(rid);
    }
  }

  private write(rec: VoiceTurnRecord) {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const f = path.join(this.dir, 'voice.jsonl');
      try {
        if (fs.statSync(f).size > MAX_BYTES) fs.renameSync(f, f + '.1');
      } catch {}
      fs.appendFileSync(f, JSON.stringify(rec) + '\n');
    } catch {}
  }
}
