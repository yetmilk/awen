/**
 * 通话级零注册说话人识别模块（基于阿里达摩院 3D-Speaker CAM++，Apache-2.0 许可证）。
 *
 * 特点：
 * - 不预录声音、不做声纹注册页：每通电话从用户首句自动建立内存锚点，挂断即丢弃，换谁拿起手机都能用。
 * - 纯 TypeScript 实现 80-dim Kaldi Fbank + CMN，零外部音频工具依赖；推理用 onnxruntime-node 单线程 + 关 Arena，
 *   1 核 1GB 服务器上内存增量 ~70MB、单次推理 ~8–25ms，空闲 5 分钟自动释放 session 回收内存。
 * - 支持滑动短窗取最大分，缓解“两人同时开口”时的误拦。
 * - 模型文件（27MB）按需自动下载到 DATA_DIR/models/campplus.onnx，不进 git、不拖慢部署；下载/加载失败自动降级不影响通话。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CAMPP_URL =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx';

const SAMPLE_RATE = 16000;
const FRAME_LEN = 400; // 25ms
const FRAME_SHIFT = 160; // 10ms
const FFT_SIZE = 512;
const NUM_MEL = 80;
const LOW_FREQ = 20;
const HIGH_FREQ = 8000;
const PREEMPH = 0.97;
const IDLE_RELEASE_MS = 5 * 60_000;
const CALL_TTL_MS = 30 * 60_000;

// ---- 预计算 Povey 窗、Mel 滤波器组、Radix-2 FFT 表 ----
const POVEY_WIN = new Float32Array(FRAME_LEN);
for (let i = 0; i < FRAME_LEN; i++) {
  POVEY_WIN[i] = Math.pow(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME_LEN - 1)), 0.85);
}

const melScale = (f: number) => 1127 * Math.log(1 + f / 700);
const MEL_FILTERS = (() => {
  const numBins = FFT_SIZE / 2 + 1;
  const lowMel = melScale(LOW_FREQ);
  const highMel = melScale(HIGH_FREQ);
  const melDelta = (highMel - lowMel) / (NUM_MEL + 1);
  const fftBinWidth = SAMPLE_RATE / FFT_SIZE;
  const filters: Array<{ weights: Float32Array; start: number; end: number }> = [];
  for (let m = 0; m < NUM_MEL; m++) {
    const leftMel = lowMel + m * melDelta;
    const centerMel = lowMel + (m + 1) * melDelta;
    const rightMel = lowMel + (m + 2) * melDelta;
    const weights = new Float32Array(numBins);
    let start = -1;
    let end = -1;
    for (let k = 0; k < numBins; k++) {
      const freq = k * fftBinWidth;
      const mel = melScale(freq);
      let w = 0;
      if (mel > leftMel && mel < centerMel) {
        w = (mel - leftMel) / (centerMel - leftMel);
      } else if (mel >= centerMel && mel < rightMel) {
        w = (rightMel - mel) / (rightMel - centerMel);
      }
      if (w > 0) {
        weights[k] = w;
        if (start < 0) start = k;
        end = k;
      }
    }
    filters.push({ weights, start: Math.max(0, start), end: Math.max(0, end) });
  }
  return filters;
})();

const BIT_REV = new Uint16Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  let x = i;
  let y = 0;
  for (let b = 0; b < 9; b++) {
    y = (y << 1) | (x & 1);
    x >>= 1;
  }
  BIT_REV[i] = y;
}
const COS_TAB = new Float32Array(FFT_SIZE / 2);
const SIN_TAB = new Float32Array(FFT_SIZE / 2);
for (let i = 0; i < FFT_SIZE / 2; i++) {
  const ang = (-2 * Math.PI * i) / FFT_SIZE;
  COS_TAB[i] = Math.cos(ang);
  SIN_TAB[i] = Math.sin(ang);
}

function fft512(re: Float32Array, im: Float32Array) {
  for (let i = 0; i < FFT_SIZE; i++) {
    const j = BIT_REV[i];
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const step = FFT_SIZE / size;
    for (let i = 0; i < FFT_SIZE; i += size) {
      for (let j = 0; j < half; j++) {
        const k = j * step;
        const c = COS_TAB[k];
        const s = SIN_TAB[k];
        const tre = re[i + j + half] * c - im[i + j + half] * s;
        const tim = re[i + j + half] * s + im[i + j + half] * c;
        re[i + j + half] = re[i + j] - tre;
        im[i + j + half] = im[i + j] - tim;
        re[i + j] += tre;
        im[i + j] += tim;
      }
    }
  }
}

/** 计算 80 维 Kaldi Fbank（含去直流、预加重、Povey 窗、CMN） */
export function computeFbank(pcm16: Int16Array): { feat: Float32Array; numFrames: number } | null {
  const nSamples = pcm16.length;
  if (nSamples < FRAME_LEN) return null;
  const numFrames = 1 + Math.floor((nSamples - FRAME_LEN) / FRAME_SHIFT);
  const feat = new Float32Array(numFrames * NUM_MEL);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const power = new Float32Array(FFT_SIZE / 2 + 1);
  const mean = new Float64Array(NUM_MEL);

  for (let f = 0; f < numFrames; f++) {
    const off = f * FRAME_SHIFT;
    let dc = 0;
    for (let i = 0; i < FRAME_LEN; i++) dc += pcm16[off + i];
    dc /= FRAME_LEN;

    re.fill(0);
    im.fill(0);
    let prev = pcm16[off] - dc;
    re[0] = (prev - PREEMPH * prev) * POVEY_WIN[0];
    for (let i = 1; i < FRAME_LEN; i++) {
      const cur = pcm16[off + i] - dc;
      re[i] = (cur - PREEMPH * prev) * POVEY_WIN[i];
      prev = cur;
    }
    fft512(re, im);
    for (let k = 0; k <= FFT_SIZE / 2; k++) {
      power[k] = re[k] * re[k] + im[k] * im[k];
    }
    const base = f * NUM_MEL;
    for (let m = 0; m < NUM_MEL; m++) {
      const { weights, start, end } = MEL_FILTERS[m];
      let sum = 0;
      for (let k = start; k <= end; k++) sum += power[k] * weights[k];
      const v = Math.log(Math.max(sum, 1.1920929e-7));
      feat[base + m] = v;
      mean[m] += v;
    }
  }
  for (let m = 0; m < NUM_MEL; m++) mean[m] /= numFrames;
  for (let f = 0; f < numFrames; f++) {
    const base = f * NUM_MEL;
    for (let m = 0; m < NUM_MEL; m++) feat[base + m] -= mean[m];
  }
  return { feat, numFrames };
}

export function l2Normalize(vec: Float32Array | ArrayLike<number>): Float32Array {
  let s = 0;
  for (let i = 0; i < vec.length; i++) s += vec[i] * vec[i];
  const inv = 1 / (Math.sqrt(s) || 1);
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] * inv;
  return out;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

/**
 * 从 16kHz 16-bit LE PCM Buffer 中提取有效人声帧（去掉前后及中间长静音），
 * 返回压缩后的有效人声 Int16Array 以及有效人声时长（秒）。
 * 静音帧不进声纹模型，避免 CMN 和池化被大量静音拉偏。
 */
export function extractVoicedPcm(pcmBuf: Buffer, sampleRate = SAMPLE_RATE): { pcm: Int16Array; voicedSec: number; rms: number } {
  const n = Math.floor(pcmBuf.byteLength / 2);
  if (n < 320) return { pcm: new Int16Array(0), voicedSec: 0, rms: 0 };
  // 拷贝到对齐的 Int16Array（防 Buffer byteOffset 奇偶未对齐）
  const all = new Int16Array(n);
  for (let i = 0; i < n; i++) all[i] = pcmBuf.readInt16LE(i * 2);

  // 如果采样率不是 16kHz，简单线性重采样到 16kHz
  let samples = all;
  if (sampleRate !== SAMPLE_RATE && sampleRate > 0) {
    const ratio = sampleRate / SAMPLE_RATE;
    const outLen = Math.max(1, Math.floor(n / ratio));
    const resampled = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = all[idx] || 0;
      const b = all[Math.min(idx + 1, n - 1)] || a;
      resampled[i] = Math.round(a + (b - a) * frac);
    }
    samples = resampled;
  }

  const win = 320; // 20ms
  const numWin = Math.floor(samples.length / win);
  if (numWin === 0) return { pcm: new Int16Array(0), voicedSec: 0, rms: 0 };

  const rmsList = new Float32Array(numWin);
  let peakRms = 0;
  for (let w = 0; w < numWin; w++) {
    let sumSq = 0;
    const off = w * win;
    for (let i = 0; i < win; i++) {
      const v = samples[off + i] / 32768;
      sumSq += v * v;
    }
    const r = Math.sqrt(sumSq / win);
    rmsList[w] = r;
    if (r > peakRms) peakRms = r;
  }

  // 自适应活跃帧阈值：至少 0.008，且不低于峰值的 12%（去掉静音尾和微弱底噪）
  const thresh = Math.max(0.008, peakRms * 0.12);
  const keep = new Uint8Array(numWin);
  let kept = 0;
  for (let w = 0; w < numWin; w++) {
    if (rmsList[w] >= thresh) {
      keep[w] = 1;
      // 前后各留 1 帧（20ms）过渡，防切掉辅音起音
      if (w > 0) keep[w - 1] = 1;
      if (w + 1 < numWin) keep[w + 1] = 1;
    }
  }
  for (let w = 0; w < numWin; w++) if (keep[w]) kept++;
  if (kept === 0) return { pcm: new Int16Array(0), voicedSec: 0, rms: 0 };

  const out = new Int16Array(kept * win);
  let dst = 0;
  let totalSq = 0;
  for (let w = 0; w < numWin; w++) {
    if (!keep[w]) continue;
    const off = w * win;
    out.set(samples.subarray(off, off + win), dst);
    dst += win;
    totalSq += rmsList[w] * rmsList[w];
  }
  return { pcm: out, voicedSec: out.length / SAMPLE_RATE, rms: Math.sqrt(totalSq / kept) };
}

export type SpeakerVerdict = 'primary' | 'bystander' | 'uncertain' | 'no_anchor';

export interface SpeakerScoreResult {
  verdict: SpeakerVerdict;
  score: number;
  maxWinScore?: number;
  voicedSec: number;
  inferMs: number;
  hasAnchor: boolean;
}

export interface SpeakerEmbedder {
  ready(): boolean;
  ensureReady(): Promise<boolean>;
  embed(pcm16: Int16Array): Promise<{ vec: Float32Array; inferMs: number } | null>;
  release(): Promise<void>;
}

/** 基于 onnxruntime-node 的 CAM++ 推理器（按需下载模型 + 懒加载 + 空闲释放） */
export function createCamppEmbedder(opts: {
  modelPath: string;
  modelUrl?: string;
  autoDownload?: boolean;
  idleReleaseMs?: number;
}): SpeakerEmbedder {
  const modelUrl = opts.modelUrl ?? DEFAULT_CAMPP_URL;
  const autoDownload = opts.autoDownload !== false;
  const idleReleaseMs = opts.idleReleaseMs ?? IDLE_RELEASE_MS;

  let ortMod: any = null;
  let session: any = null;
  let inName = 'x';
  let outName = 'embedding';
  let loading: Promise<boolean> | null = null;
  let failedUntil = 0;
  let idleTimer: NodeJS.Timeout | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const touchIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (!session || idleReleaseMs <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      void release();
    }, idleReleaseMs);
    idleTimer.unref?.();
  };

  async function downloadModel(): Promise<boolean> {
    if (!autoDownload) return false;
    try {
      fs.mkdirSync(path.dirname(opts.modelPath), { recursive: true });
      const tmp = `${opts.modelPath}.${process.pid}.${Date.now()}.tmp`;
      console.log(`[speaker-sv] 正在下载 CAM++ 声纹模型到 ${opts.modelPath} …`);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 90_000);
      try {
        const res = await fetch(modelUrl, { signal: ac.signal, redirect: 'follow' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 10_000_000) throw new Error(`模型文件异常过小 (${buf.length} bytes)`);
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, opts.modelPath);
        console.log(`[speaker-sv] CAM++ 模型下载完成 (${(buf.length / 1048576).toFixed(1)} MB)`);
        return true;
      } finally {
        clearTimeout(timer);
        try {
          if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
        } catch {}
      }
    } catch (err) {
      console.warn(`[speaker-sv] CAM++ 模型下载失败（通话自动降级为无声纹模式）：${(err as Error).message}`);
      return false;
    }
  }

  async function ensureReady(): Promise<boolean> {
    if (session) {
      touchIdle();
      return true;
    }
    if (Date.now() < failedUntil) return false;
    if (loading) return loading;
    loading = (async () => {
      try {
        if (!fs.existsSync(opts.modelPath)) {
          const ok = await downloadModel();
          if (!ok) {
            failedUntil = Date.now() + 120_000;
            return false;
          }
        }
        if (!ortMod) {
          ortMod = await import('onnxruntime-node');
        }
        const t0 = Date.now();
        session = await ortMod.InferenceSession.create(opts.modelPath, {
          intraOpNumThreads: 1,
          interOpNumThreads: 1,
          executionMode: 'sequential',
          enableCpuMemArena: false,
          enableMemPattern: false,
        });
        inName = session.inputNames[0] || 'x';
        outName = session.outputNames[0] || 'embedding';
        console.log(`[speaker-sv] CAM++ 加载就绪 (${Date.now() - t0}ms)`);
        touchIdle();
        return true;
      } catch (err) {
        console.warn(`[speaker-sv] CAM++ 初始化失败（自动降级）：${(err as Error).message}`);
        failedUntil = Date.now() + 120_000;
        session = null;
        return false;
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  async function embed(pcm16: Int16Array): Promise<{ vec: Float32Array; inferMs: number } | null> {
    if (!(await ensureReady()) || !session || !ortMod) return null;
    // 最多取最近 4 秒有效人声，控制 1 核 CPU 单次耗时在 ~25ms 内
    const maxSamples = SAMPLE_RATE * 4;
    const clipped = pcm16.length > maxSamples ? pcm16.subarray(pcm16.length - maxSamples) : pcm16;
    const fb = computeFbank(clipped);
    if (!fb || fb.numFrames < 10) return null;

    // 串行化单核推理，防止并发多帧同时打满 CPU
    const task = queue.then(async () => {
      if (!session) return null;
      const t0 = Date.now();
      const tensor = new ortMod.Tensor('float32', fb.feat, [1, fb.numFrames, NUM_MEL]);
      const out = await session.run({ [inName]: tensor });
      const raw = out[outName]?.data;
      if (!raw || !raw.length) return null;
      touchIdle();
      return { vec: l2Normalize(raw), inferMs: Date.now() - t0 };
    });
    queue = task.catch(() => {});
    return task;
  }

  async function release(): Promise<void> {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    const s = session;
    session = null;
    if (s) {
      try {
        await s.release();
      } catch {}
    }
  }

  return {
    ready: () => !!session,
    ensureReady,
    embed,
    release,
  };
}

/** 从原始 16-bit LE PCM 或 WAV 容器中解出 PCM 数据与采样率 */
export function unwrapPcmOrWav(buf: Buffer, fallbackRate = SAMPLE_RATE): { pcmBuf: Buffer; sampleRate: number } {
  if (buf.length > 44 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE') {
    let sampleRate = fallbackRate;
    let off = 12;
    while (off + 8 <= buf.length) {
      const id = buf.subarray(off, off + 4).toString('ascii');
      const size = buf.readUInt32LE(off + 4);
      const bodyStart = off + 8;
      if (id === 'fmt ' && size >= 16 && bodyStart + 16 <= buf.length) {
        const sr = buf.readUInt32LE(bodyStart + 4);
        if (sr >= 8000 && sr <= 48000) sampleRate = sr;
      } else if (id === 'data') {
        const end = Math.min(buf.length, bodyStart + size);
        return { pcmBuf: buf.subarray(bodyStart, end), sampleRate };
      }
      off = bodyStart + size + (size & 1);
    }
    return { pcmBuf: buf.subarray(44), sampleRate };
  }
  return { pcmBuf: buf, sampleRate: fallbackRate };
}

interface CallAnchor {
  centroid: Float32Array;
  samples: number;
  updatedAt: number;
}

export interface FixedSpeakerInfo {
  enrolled: boolean;
  updatedAt?: number;
  voicedSec?: number;
  rms?: number;
}

interface StoredFixedProfile {
  vec: Float32Array;
  rms: number;
  voicedSec: number;
  updatedAt: number;
}

/**
 * 说话人声纹跟踪管理器（支持「固定声纹」持久化 + 未注册时「通话级零注册」兜底）：
 * - 已注册固定声纹（DATA_DIR/voice/speaker-profiles/<hash>.json）：接通即生效、永不被旁人漂移，挂断保留，设置里可重录或清除；
 * - 未注册固定声纹：每通电话从满足质量门限的首句自动建立内存锚点（key = `${acc}|${callId}`），挂断或 30 分钟后清除；
 * - 阈值严格按 5 人中文真人实测结果校准。
 */
export class CallSpeakerManager {
  private anchors = new Map<string, CallAnchor>();
  private fixedProfiles = new Map<string, StoredFixedProfile | null>();

  constructor(
    private embedder: SpeakerEmbedder,
    private now: () => number = Date.now,
    private profileDir?: string,
  ) {}

  private key(acc: string, callId: string) {
    return `${acc}|${callId}`;
  }

  private profilePath(acc: string): string | null {
    if (!this.profileDir) return null;
    const hash = crypto.createHash('sha256').update(acc).digest('hex').slice(0, 16);
    return path.join(this.profileDir, `${hash}.json`);
  }

  private loadFixed(acc: string): StoredFixedProfile | null {
    if (this.fixedProfiles.has(acc)) return this.fixedProfiles.get(acc) ?? null;
    const f = this.profilePath(acc);
    if (!f) return null;
    try {
      if (!fs.existsSync(f)) {
        this.fixedProfiles.set(acc, null);
        return null;
      }
      const raw = JSON.parse(fs.readFileSync(f, 'utf8')) as { vec?: number[]; rms?: number; voicedSec?: number; updatedAt?: number };
      if (!Array.isArray(raw?.vec) || raw.vec.length < 4) {
        this.fixedProfiles.set(acc, null);
        return null;
      }
      const entry: StoredFixedProfile = {
        vec: l2Normalize(raw.vec),
        rms: Number(raw.rms) || 0,
        voicedSec: Number(raw.voicedSec) || 0,
        updatedAt: Number(raw.updatedAt) || 0,
      };
      this.fixedProfiles.set(acc, entry);
      return entry;
    } catch {
      this.fixedProfiles.set(acc, null);
      return null;
    }
  }

  /** 查询该账号是否已录入固定声纹 */
  getFixedInfo(acc: string): FixedSpeakerInfo {
    const p = this.loadFixed(acc);
    if (!p) return { enrolled: false };
    return { enrolled: true, updatedAt: p.updatedAt, voicedSec: p.voicedSec, rms: p.rms };
  }

  hasFixedProfile(acc: string): boolean {
    return !!this.loadFixed(acc);
  }

  /** 在设置里录制并持久保存该账号的固定声纹（接受 16kHz PCM 或 WAV） */
  async enrollFixed(
    acc: string,
    audioBuf: Buffer,
    sampleRate = SAMPLE_RATE,
  ): Promise<{ ok: true; updatedAt: number; voicedSec: number; rms: number } | { ok: false; error: string }> {
    const { pcmBuf, sampleRate: sr } = unwrapPcmOrWav(audioBuf, sampleRate);
    const { pcm, voicedSec, rms } = extractVoicedPcm(pcmBuf, sr);
    if (voicedSec < 1.2) {
      return { ok: false, error: '有效说话时间太短（需至少 1.2 秒），请完整读完示例句后再保存' };
    }
    if (rms < 0.01) {
      return { ok: false, error: '声音太轻了，请靠近麦克风正常音量重录一次' };
    }
    const res = await this.embedder.embed(pcm);
    if (!res) {
      return { ok: false, error: '声纹模型暂未就绪，请稍后再试' };
    }
    const entry: StoredFixedProfile = {
      vec: res.vec,
      rms: Math.round(rms * 10000) / 10000,
      voicedSec: Math.round(voicedSec * 100) / 100,
      updatedAt: this.now(),
    };
    const f = this.profilePath(acc);
    if (f) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({
          vec: Array.from(entry.vec, (v) => Math.round(v * 1e6) / 1e6),
          rms: entry.rms,
          voicedSec: entry.voicedSec,
          updatedAt: entry.updatedAt,
        }),
        { mode: 0o600 },
      );
      try {
        fs.chmodSync(tmp, 0o600);
      } catch {}
      fs.renameSync(tmp, f);
    }
    this.fixedProfiles.set(acc, entry);
    this.clearCall(acc);
    return { ok: true, updatedAt: entry.updatedAt, voicedSec: entry.voicedSec, rms: entry.rms };
  }

  /** 清除该账号的固定声纹，退回通话级零注册模式 */
  deleteFixed(acc: string): boolean {
    const had = !!this.loadFixed(acc);
    this.fixedProfiles.set(acc, null);
    const f = this.profilePath(acc);
    if (f) {
      try {
        fs.rmSync(f, { force: true });
      } catch {}
    }
    return had;
  }

  /** 预热模型（通话开始时异步触发，不阻塞通话启动） */
  warm(): void {
    void this.embedder.ensureReady();
  }

  hasAnchor(acc: string, callId: string): boolean {
    if (this.hasFixedProfile(acc)) return true;
    if (!callId) return false;
    return this.anchors.has(this.key(acc, callId));
  }

  /** 挂断或强制重锚时清空该通电话的临时声纹状态（不影响已保存的固定声纹） */
  clearCall(acc: string, callId?: string): void {
    if (callId) {
      this.anchors.delete(this.key(acc, callId));
      return;
    }
    const prefix = `${acc}|`;
    for (const k of this.anchors.keys()) {
      if (k.startsWith(prefix)) this.anchors.delete(k);
    }
  }

  private gc() {
    const cut = this.now() - CALL_TTL_MS;
    for (const [k, v] of this.anchors) {
      if (v.updatedAt < cut) this.anchors.delete(k);
    }
  }

  /** 用确认属于主说话人的音频建立或平滑更新本通电话的零注册声纹锚点（已有固定声纹时跳过，不漂移固定声纹） */
  async enrollOrUpdate(acc: string, callId: string, pcmBuf: Buffer, sampleRate = SAMPLE_RATE, forceReset = false): Promise<boolean> {
    if (this.hasFixedProfile(acc)) return true;
    if (!callId) return false;
    this.gc();
    const { pcm, voicedSec } = extractVoicedPcm(pcmBuf, sampleRate);
    if (voicedSec < 0.45) return false;
    const res = await this.embedder.embed(pcm);
    if (!res) return false;
    const k = this.key(acc, callId);
    const cur = forceReset ? undefined : this.anchors.get(k);
    if (!cur) {
      this.anchors.set(k, { centroid: res.vec, samples: 1, updatedAt: this.now() });
      return true;
    }
    const sim = cosineSimilarity(cur.centroid, res.vec);
    // 只有明显是同一个人且语音够长时才平滑更新锚点，防止旁人污染锚点
    if (sim >= 0.45 && voicedSec >= 0.75) {
      const alpha = cur.samples < 8 ? 0.2 : 0.1;
      const merged = new Float32Array(cur.centroid.length);
      for (let i = 0; i < merged.length; i++) {
        merged[i] = cur.centroid[i] * (1 - alpha) + res.vec[i] * alpha;
      }
      cur.centroid = l2Normalize(merged);
      cur.samples += 1;
      cur.updatedAt = this.now();
    }
    return true;
  }

  /**
   * 评估一段 PCM 是否来自当前通话的主说话人（优先使用固定声纹，否则使用本通电话零注册锚点）。
   * - voicedSec < 0.35s：太短，直接返回 uncertain（不误判）。
   * - 0.35s ~ 0.75s（快速插话窗口）：>= 0.37 primary，< 0.28 bystander，其余 uncertain。
   * - >= 0.75s：整段 + 滑动短窗（若 >= 1.1s 切前后 0.7s 应对两人同时说话）。
   */
  async score(acc: string, callId: string, pcmBuf: Buffer, sampleRate = SAMPLE_RATE): Promise<SpeakerScoreResult> {
    const { pcm, voicedSec } = extractVoicedPcm(pcmBuf, sampleRate);
    const fixed = this.loadFixed(acc);
    const anchorCentroid = fixed ? fixed.vec : callId ? this.anchors.get(this.key(acc, callId))?.centroid : undefined;
    if (!anchorCentroid) {
      return { verdict: 'no_anchor', score: 0, voicedSec, inferMs: 0, hasAnchor: false };
    }
    if (voicedSec < 0.35) {
      return { verdict: 'uncertain', score: 0, voicedSec, inferMs: 0, hasAnchor: true };
    }

    const full = await this.embedder.embed(pcm);
    if (!full) {
      // 模型未就绪或降级：按 no_anchor 处理，绝不阻塞正常通话
      return { verdict: 'no_anchor', score: 0, voicedSec, inferMs: 0, hasAnchor: true };
    }
    let totalMs = full.inferMs;
    const fullScore = cosineSimilarity(anchorCentroid, full.vec);
    let maxWinScore = fullScore;

    // 较长语音（>= 1.1s）且整段分处于灰色/偏低区时，补跑前后 0.7s 窗口以应对“两人同时说话”
    if (voicedSec >= 1.1 && fullScore < 0.50 && fullScore > 0.12) {
      const winLen = Math.round(0.7 * SAMPLE_RATE);
      const windows = [pcm.subarray(0, winLen), pcm.subarray(pcm.length - winLen)];
      for (const w of windows) {
        const wr = await this.embedder.embed(w);
        if (wr) {
          totalMs += wr.inferMs;
          const ws = cosineSimilarity(anchorCentroid, wr.vec);
          if (ws > maxWinScore) maxWinScore = ws;
        }
      }
    }

    let verdict: SpeakerVerdict;
    if (voicedSec < 0.75) {
      // 短窗（0.35s~0.75s）实测：same min=0.388, diff max=0.330
      if (fullScore >= 0.37) verdict = 'primary';
      else if (fullScore < 0.28) verdict = 'bystander';
      else verdict = 'uncertain';
    } else {
      // 长窗（>=0.75s）实测：same min=0.461~0.625, diff max=0.371~0.476
      if (fullScore >= 0.45 || maxWinScore >= 0.50) verdict = 'primary';
      else if (fullScore < 0.35 && maxWinScore < 0.40) verdict = 'bystander';
      else verdict = 'uncertain';
    }

    return {
      verdict,
      score: Math.round(fullScore * 1000) / 1000,
      maxWinScore: Math.round(maxWinScore * 1000) / 1000,
      voicedSec: Math.round(voicedSec * 100) / 100,
      inferMs: totalMs,
      hasAnchor: true,
    };
  }
}
