// 视频理解：画面按变化挑帧（每帧带时间，标出闪动 / 静止），旁白用本地 whisper 转成带时间的文字，
// 按时间排进视频旁边帧文件夹里的“时间线.md”。秘书 / 负责 AI 看时间线和其中最多 40 张帧，工人直接读文件夹。
//
// 挑帧：先把整段视频缩小成灰度小图逐帧比较（ffmpeg 解码，这里算差异）：
// - 变化：画面动了又停稳，取停稳后的样子；一直在动（滚动、动画、游戏）时，和上一张比变了一大块就取一张；
// - 闪动：画面变了又在 0.6 秒内变回原样，取变化最大的那一帧；
// - 静止：2 秒以上一点没变，记下这一段（可能在等待 / 卡住，也可能只是停留）；
// - 补帧：离上一张 3 秒以上、画面有变化就补一张（没变化不补）。
// 最多存 120 张，其中 40 张给模型直接看（开头、闪动、变化大的优先，同时铺满整段）。

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TranscriptState } from '../../shared/protocol';
import { TIMELINE_NAME, VIDEO_MODEL_FRAMES, clock, frameName, spread } from '../../shared/attachments';
export { TIMELINE_NAME, clock, frameName, frameTime } from '../../shared/attachments';
import { findFfmpeg } from './preview';
import { LOCAL_DIR, SCRIPTS_DIR, localRoots } from './appdir';

export const STORE_MAX = 120;
export const MODEL_MAX = VIDEO_MODEL_FRAMES;


// ---------------- 画面 ----------------

/** 像素亮度差超过这个才算“变了” */
const PIX_T = 20;
/** 相邻两帧变了这么多像素（比例）算“在动” */
const MOVE = 0.0008;
/** 和上一张存的帧比，变了这么多才值得补一张 */
const SMALL = 0.001;
/** 一直在动时，和上一张存的帧比变了这么多就取一张 */
const DRIFT = 0.25;
/** 动了又变回原样、持续不超过这么久算闪动（秒） */
const FLASH_MAX = 0.6;
/** 闪动最少要变这么多（比例） */
const FLASH_MIN = 0.004;
/** 静止多久要记下来（秒） */
const STILL_MIN = 2;
/** 补帧间隔（秒） */
const FILL_SEC = 3;

export type FrameType = 'start' | 'change' | 'flash' | 'fill' | 'still' | 'end';

export interface FrameEvent {
  /** 秒 */
  t: number;
  /** 分析时的帧序号（固定帧率） */
  i: number;
  type: FrameType;
  /** 变化大小（像素比例） */
  score: number;
  note?: string;
}

export interface StillSpan {
  from: number;
  to: number;
}

/** 两帧之间变了的像素比例 */
export function diffFrac(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  const len = Math.min(a.length, b.length);
  for (let k = 0; k < len; k++) {
    const d = a[k] - b[k];
    if (d > PIX_T || d < -PIX_T) n++;
  }
  return len ? n / len : 0;
}

/** 一帧一帧喂灰度小图，找出变化、闪动、静止和补帧 */
export class MotionScanner {
  events: FrameEvent[] = [];
  stills: StillSpan[] = [];
  private n = 0;
  private prev?: Uint8Array;
  /** 上一张存的帧（补帧、持续变化时和它比） */
  private last?: Uint8Array;
  private lastT = -Infinity;
  private inRun = false;
  private base?: Uint8Array;
  private runStart = 0;
  private calm = 0;
  private peak = 0;
  private peakI = 0;
  private stillFrom = 0;
  private readonly settle: number;

  constructor(private fps: number) {
    // 连续这么多帧不动算停稳（约 0.2 秒）
    this.settle = Math.max(2, Math.round(fps * 0.2));
  }

  private add(e: FrameEvent, f: Uint8Array) {
    this.events.push(e);
    this.last = f;
    this.lastT = e.t;
  }

  private closeStill(to: number) {
    if (to - this.stillFrom >= STILL_MIN) this.stills.push({ from: this.stillFrom, to });
  }

  push(f: Uint8Array) {
    const i = this.n++;
    const t = i / this.fps;
    const prev = this.prev;
    this.prev = f;
    if (!prev) return this.add({ t, i, type: 'start', score: 1 }, f);
    const d = diffFrac(prev, f);
    if (!this.inRun) {
      if (d <= MOVE) {
        if (t - this.lastT >= FILL_SEC && diffFrac(this.last!, f) >= SMALL) this.add({ t, i, type: 'fill', score: 0 }, f);
        return;
      }
      this.closeStill((i - 1) / this.fps);
      this.inRun = true;
      this.base = prev;
      this.runStart = t;
      this.calm = 0;
      this.peak = 0;
      this.peakI = i;
    }
    this.calm = d > MOVE ? 0 : this.calm + 1;
    const fromBase = diffFrac(this.base!, f);
    if (fromBase > this.peak) {
      this.peak = fromBase;
      this.peakI = i;
    }
    if (this.calm < this.settle) {
      // 还在动：变了一大块，或者离上一张太久了，取一张
      const fromLast = diffFrac(this.last!, f);
      // 刚开始动的那一小会儿不取（可能只是闪一下，停稳后再判断）
      if (t - this.runStart <= FLASH_MAX) return;
      if (t - this.lastT >= 1 && fromLast >= DRIFT) this.add({ t, i, type: 'change', score: fromLast }, f);
      else if (t - this.lastT >= FILL_SEC && fromLast >= SMALL) this.add({ t, i, type: 'fill', score: 0 }, f);
      return;
    }
    // 停稳了
    this.endRun(i, f);
  }

  private endRun(i: number, f: Uint8Array) {
    const settledI = Math.min(i, Math.max(0, i - this.calm + 1));
    const settledT = settledI / this.fps;
    const t = i / this.fps;
    const dur = Math.max(1 / this.fps, settledT - this.runStart);
    const endVsBase = diffFrac(this.base!, f);
    this.inRun = false;
    this.stillFrom = settledT;
    if (dur <= FLASH_MAX && this.peak >= FLASH_MIN && endVsBase < Math.max(SMALL, this.peak * 0.3)) {
      // 变了又变回去：闪动，存变化最大的那帧（之后的画面和原来一样，上一张帧不变）
      const last = this.last!;
      this.add({ t: this.peakI / this.fps, i: this.peakI, type: 'flash', score: this.peak, note: `约 ${dur.toFixed(1)} 秒后变回原样` }, f);
      this.last = last;
      return;
    }
    if (diffFrac(this.last!, f) >= SMALL) this.add({ t, i, type: 'change', score: Math.max(endVsBase, SMALL) }, f);
  }

  /** 视频结束 */
  finish() {
    const prev = this.prev;
    if (!prev) return;
    const i = this.n - 1;
    const t = i / this.fps;
    if (this.inRun) {
      this.calm = 0;
      this.endRun(i, prev);
      this.stillFrom = t;
    } else this.closeStill(t);
    if (this.events.at(-1)?.i !== i && this.last && diffFrac(this.last, prev) >= SMALL) this.add({ t, i, type: 'end', score: 0 }, prev);
  }
}

const PRIORITY: Record<FrameType, number> = { start: 10, flash: 9, end: 6, still: 4, change: 3, fill: 1 };
const priority = (e: FrameEvent) => PRIORITY[e.type] + (e.type === 'change' ? Math.min(5, e.score * 20) : 0);

/**
 * 挑最多 max 张：开头、结尾、闪动一定要；剩下的空位先把整段平分，每段挑最重要的一张（铺满整段），
 * 还有空位再按重要程度（变化大的先）补。
 */
export function selectFrames(events: FrameEvent[], max: number, duration: number): FrameEvent[] {
  if (events.length <= max) return [...events];
  const must = events.filter((e) => e.type === 'start' || e.type === 'end' || e.type === 'flash');
  const chosen = must.length > max ? spread(must, max) : [...must];
  let slots = max - chosen.length;
  if (slots > 0) {
    const taken = new Set(chosen);
    const rest = events.filter((e) => !taken.has(e));
    const span = Math.max(duration, (events.at(-1)?.t ?? 0) + 0.001);
    const best = new Map<number, FrameEvent>();
    for (const e of rest) {
      const b = Math.min(slots - 1, Math.floor((e.t / span) * slots));
      const cur = best.get(b);
      if (!cur || priority(e) > priority(cur)) best.set(b, e);
    }
    const picked = new Set(best.values());
    chosen.push(...picked);
    slots -= picked.size;
    chosen.push(
      ...rest
        .filter((e) => !picked.has(e))
        .sort((a, b) => priority(b) - priority(a) || a.t - b.t)
        .slice(0, Math.max(0, slots)),
    );
  }
  return chosen.sort((a, b) => a.t - b.t);
}

/** 静止段的开头没有帧时补一张（让模型看到停在什么画面上） */
export function addStillFrames(events: FrameEvent[], stills: StillSpan[], fps: number): FrameEvent[] {
  const out = [...events];
  for (const s of stills) {
    if (out.some((e) => Math.abs(e.t - s.from) < 0.5)) continue;
    const i = Math.round(s.from * fps);
    out.push({ t: i / fps, i, type: 'still', score: 0 });
  }
  return out.sort((a, b) => a.t - b.t);
}

// ---------------- 时间线 ----------------

export interface Segment {
  start: number;
  end: number;
  text: string;
}


export interface TimelineFrame {
  file: string;
  t: number;
  type: FrameType;
  note?: string;
  model: boolean;
}

const TYPE_TEXT: Record<FrameType, string> = { start: '开头', change: '画面变化', flash: '闪动', fill: '补帧', still: '开始静止', end: '结尾' };

const TRANSCRIPT_TEXT: Record<TranscriptState, string> = {
  done: '已转成文字（本地 whisper small 自动识别，可能有错字，专有名词以画面为准）',
  pending: '正在转文字，还没好：过一会儿重新读这个文件',
  none: '没有听到说话声',
  no_audio: '视频没有声音',
  unavailable: '这台电脑没装转文字（whisper），只有画面',
  failed: '转文字失败，只有画面',
};

export function buildTimeline(o: {
  name: string;
  duration: number;
  frames: TimelineFrame[];
  stills: StillSpan[];
  transcript: TranscriptState;
  segments?: Segment[];
  scanned: number;
}): string {
  const models = o.frames.filter((f) => f.model).length;
  const head = [
    `# 视频时间线：${o.name}`,
    '',
    `- 时长 ${clock(o.duration)}（${o.duration.toFixed(1)} 秒）；逐帧比较了 ${o.scanned} 帧画面。`,
    `- 帧：存了 ${o.frames.length} 张，和本文件在同一个文件夹（用 Read 看）；标 ★ 的 ${models} 张已经直接给 Awen / 事项负责 AI 看过。`,
    `- 旁白：${TRANSCRIPT_TEXT[o.transcript]}。`,
    '- 说明：“画面变化”是变了之后停稳的样子；“闪动”是画面短暂变了又变回原样；“静止”是这段时间画面完全没变（可能在等待 / 卡住，也可能只是停留，要结合旁白判断）；比一帧还短的闪烁录不下来，鼠标的小移动不算变化。',
    '',
    '## 时间线',
    '',
  ];
  type Item = { t: number; order: number; line: string };
  const items: Item[] = [];
  for (const f of o.frames) {
    const tag = TYPE_TEXT[f.type] + (f.note ? `，${f.note}` : '');
    items.push({ t: f.t, order: 1, line: `- ${clock(f.t)} ${f.model ? '★' : ''}帧 \`${f.file}\`（${tag}）` });
  }
  for (const s of o.stills) items.push({ t: s.from, order: 0, line: `- ${clock(s.from)}–${clock(s.to)} ⏸ 画面 ${(s.to - s.from).toFixed(1)} 秒没有变化` });
  for (const s of o.segments ?? []) items.push({ t: s.start, order: 2, line: `- ${clock(s.start)}–${clock(s.end)} 🗣 ${s.text}` });
  items.sort((a, b) => a.t - b.t || a.order - b.order);
  return [...head, ...items.map((x) => x.line), ''].join('\n');
}

// ---------------- ffmpeg ----------------

function run(cmd: string, args: string[], opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv; onStdout?: (b: Buffer) => void } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true, env: opts.env ?? process.env });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d: Buffer) => (opts.onStdout ? opts.onStdout(d) : (stdout = (stdout + d.toString('utf8')).slice(-4_000_000))));
    p.stderr.on('data', (d: Buffer) => (stderr = (stderr + d.toString('utf8')).slice(-8000)));
    const timer = opts.timeoutMs ? setTimeout(() => p.kill(), opts.timeoutMs) : undefined;
    p.on('error', (e) => (clearTimeout(timer), reject(e)));
    p.on('close', (code) => (clearTimeout(timer), resolve({ code: code ?? -1, stdout, stderr })));
  });
}

export interface Probe {
  duration: number;
  width: number;
  height: number;
  audio: boolean;
}

export async function probe(file: string): Promise<Probe> {
  // 没有输出文件时 ffmpeg 会报错退出，但 stderr 里有时长、画面大小、有没有声音
  const r = await run(findFfmpeg()!, ['-hide_banner', '-i', file]);
  const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(r.stderr);
  const v = /Stream #[^\n]*Video:[^\n]*?(\d{2,5})x(\d{2,5})/.exec(r.stderr);
  return {
    duration: m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0,
    width: v ? Number(v[1]) : 0,
    height: v ? Number(v[2]) : 0,
    audio: /Stream #[^\n]*Audio:/.test(r.stderr),
  };
}

/** 分析用的帧率：短视频逐帧（30），长的稀一些，免得太慢 */
export function scanFps(duration: number): number {
  return duration <= 600 ? 30 : duration <= 1800 ? 10 : 4;
}

/** 分析用的小图大小（长边 320，保持比例，偶数） */
function scanSize(p: Probe): [number, number] {
  if (!p.width || !p.height) return [256, 256];
  const k = 320 / Math.max(p.width, p.height);
  const even = (x: number) => Math.max(16, Math.round((x * k) / 2) * 2);
  return [even(p.width), even(p.height)];
}

/** 逐帧扫一遍画面 */
export async function scanVideo(file: string, p: Probe): Promise<{ scanner: MotionScanner; fps: number; frames: number }> {
  const fps = scanFps(p.duration);
  const [w, h] = scanSize(p);
  const size = w * h;
  const scanner = new MotionScanner(fps);
  let pending: Buffer = Buffer.alloc(0);
  let frames = 0;
  const r = await run(
    findFfmpeg()!,
    ['-hide_banner', '-loglevel', 'error', '-i', file, '-an', '-vf', `fps=${fps},scale=${w}:${h}:flags=area,format=gray`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    {
      timeoutMs: 10 * 60_000,
      onStdout: (d) => {
        pending = pending.length ? Buffer.concat([pending, d]) : d;
        let off = 0;
        while (pending.length - off >= size) {
          scanner.push(new Uint8Array(pending.subarray(off, off + size))); // 复制一份（ffmpeg 的缓冲会复用）
          off += size;
          frames++;
        }
        pending = pending.subarray(off);
      },
    },
  );
  if (r.code !== 0 && !frames) throw new Error(r.stderr.trim().split('\n').pop() || '画面分析失败');
  scanner.finish();
  return { scanner, fps, frames };
}

/** 按分析时的帧序号截出原图（长边不超过 1280） */
async function extractFrames(file: string, fps: number, picks: FrameEvent[], dir: string): Promise<string[]> {
  const tmp = path.join(dir, '.tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  try {
    const sel = picks.map((e) => `eq(n,${e.i})`).join('+');
    const r = await run(
      findFfmpeg()!,
      ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-an', '-vf', `fps=${fps},select='${sel}',scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease`, '-fps_mode', 'vfr', '-q:v', '4', path.join(tmp, '%04d.jpg')],
      { timeoutMs: 10 * 60_000 },
    );
    const got = fs.readdirSync(tmp).filter((n) => n.endsWith('.jpg')).sort();
    if (!got.length) throw new Error(r.stderr.trim().split('\n').pop() || '截帧失败');
    const out: string[] = [];
    got.slice(0, picks.length).forEach((n, k) => {
      const dest = path.join(dir, frameName(k + 1, picks[k].t));
      fs.renameSync(path.join(tmp, n), dest);
      out.push(dest);
    });
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------- 转文字（本地 whisper） ----------------

// 只放 Awen 界面上人人会说到的词；不放我们开发 Awen 时的术语（relay、agent…）和机器名，免得把别人的讲解往这些词上带（审计 D12）
const ASR_PROMPT =
  '这是一段软件操作录屏的讲解，普通话为主。常用词：Awen、事项、事项页、负责 AI、工人、会话、派活、提醒、电脑端、Claude、合并、推送、部署。';

export interface Whisper {
  python: string;
  script: string;
  models: string;
}

/** 装好的 whisper（源码版 agent/.local/whisper，安装包版 ~/.awen/whisper，见 agent/scripts/setup-whisper.*）；没装是 null */
export function findWhisper(): Whisper | null {
  const dir = [...localRoots('whisper'), path.join(os.homedir(), '.awen', 'whisper')].find((d) => fs.existsSync(d)) ?? path.join(LOCAL_DIR, 'whisper');
  const python =
    process.env.WHISPER_PYTHON || path.join(dir, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const script = path.join(SCRIPTS_DIR, 'transcribe.py');
  const models = process.env.WHISPER_MODELS || path.join(dir, 'models');
  if (!fs.existsSync(python) || !fs.existsSync(script) || !fs.existsSync(models)) return null;
  return { python, script, models };
}

/** 一次只转一个（很吃 CPU） */
let asrQueue: Promise<unknown> = Promise.resolve();
/** 常驻转文字进程闲置多久退出（占 0.5~1GB 内存；退出后下次要重新加载模型，约 1~2 秒） */
const WORKER_IDLE_MS = 5 * 60_000;

/**
 * 常驻的转文字进程（transcribe.py --serve）：模型只加载一次。第一次用时启动（上传视频的第一段一到就预热，
 * 和上传、挑帧同时进行），闲置 5 分钟退出；进程出错退出了，下次用时重新启动。
 */
class WhisperWorker {
  private proc?: ChildProcess;
  private ready?: Promise<void>;
  private waiting?: { resolve: (v: { segments?: Segment[]; error?: string }) => void; reject: (e: Error) => void };
  private onReady?: { resolve: () => void; reject: (e: Error) => void };
  private idle?: NodeJS.Timeout;
  private buf = '';
  private stderr = '';

  constructor(private w: Whisper) {}

  start(): Promise<void> {
    this.touch();
    if (this.ready) return this.ready;
    const t0 = Date.now();
    const proc = spawn(this.w.python, ['-I', this.w.script, '--serve', '--models', this.w.models, '--model', 'small'], {
      windowsHide: true,
      env: { ...process.env, HF_HUB_OFFLINE: '1', PYTHONIOENCODING: 'utf-8' },
    });
    this.proc = proc;
    this.buf = '';
    this.stderr = '';
    this.ready = new Promise<void>((resolve, reject) => (this.onReady = { resolve, reject }));
    this.ready.then(() => console.log(`[video] 转文字进程就绪（加载模型 ${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)).catch(() => {});
    const loadTimer = setTimeout(() => this.fail(new Error('转文字模型加载超时')), 120_000);
    this.ready.finally(() => clearTimeout(loadTimer)).catch(() => {});
    proc.stdout!.on('data', (d: Buffer) => {
      this.buf += d.toString('utf8');
      let nl: number;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (line) this.onLine(line);
      }
    });
    proc.stderr!.on('data', (d: Buffer) => (this.stderr = (this.stderr + d.toString('utf8')).slice(-4000)));
    proc.on('error', (e) => this.fail(e));
    proc.on('close', (code) => this.fail(new Error(this.stderr.trim().split('\n').pop() || `转文字进程退出（${code}）`), proc));
    return this.ready;
  }

  private onLine(line: string) {
    let m: { ready?: boolean; segments?: Segment[]; error?: string };
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.ready) return this.onReady?.resolve();
    const w = this.waiting;
    this.waiting = undefined;
    w?.resolve(m);
  }

  /** 进程出问题：等着的都失败，下次用时重启 */
  private fail(err: Error, proc = this.proc) {
    if (proc !== this.proc) return;
    this.onReady?.reject(err);
    this.waiting?.reject(err);
    this.waiting = undefined;
    this.ready = undefined;
    if (this.proc && this.proc.exitCode == null) this.proc.kill();
    this.proc = undefined;
    clearTimeout(this.idle);
  }

  private touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.fail(new Error('闲置退出')), WORKER_IDLE_MS);
    this.idle.unref?.();
  }

  async run(wav: string, prompt: string, timeoutMs: number): Promise<Segment[]> {
    await this.start();
    const out = await new Promise<{ segments?: Segment[]; error?: string }>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error('转文字超时')), timeoutMs);
      this.waiting = {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      };
      this.proc!.stdin!.write(JSON.stringify({ wav, prompt }) + '\n');
    });
    this.touch();
    if (out.error) throw new Error(out.error);
    return (out.segments ?? []).filter((s) => s && typeof s.text === 'string' && s.text.trim());
  }
}

const workers = new Map<string, WhisperWorker>();
function worker(w: Whisper): WhisperWorker {
  const k = `${w.python}\0${w.script}\0${w.models}`;
  let x = workers.get(k);
  if (!x) workers.set(k, (x = new WhisperWorker(w)));
  return x;
}

/** 预热转文字（收到视频的第一段时调用：等视频传完、挑完帧，模型已经加载好了）。没装就什么都不做 */
export function warmWhisper(): void {
  const w = findWhisper();
  if (w) worker(w).start().catch((err) => console.warn('[video] 转文字预热失败', (err as Error).message));
}

export function transcribe(file: string, duration: number, w: Whisper, prompt = ASR_PROMPT): Promise<Segment[]> {
  const job = asrQueue.then(async () => {
    const wav = path.join(os.tmpdir(), `errand-asr-${process.pid}-${Date.now()}.wav`);
    try {
      const a = await run(findFfmpeg()!, ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], { timeoutMs: 5 * 60_000 });
      if (a.code !== 0) throw new Error(a.stderr.trim().split('\n').pop() || '取声音失败');
      return await worker(w).run(wav, prompt, 120_000 + duration * 3000);
    } finally {
      fs.rmSync(wav, { force: true });
    }
  });
  asrQueue = job.catch(() => {});
  return job;
}

// ---------------- 合起来 ----------------

export interface VideoAnalysis {
  duration: number;
  /** 存下的所有帧（按时间） */
  frames: string[];
  /** 给模型直接看的帧（按时间，最多 40 张） */
  modelFrames: string[];
  /** 时间线.md 的完整路径 */
  timeline: string;
  transcript: TranscriptState;
}

/** 上传请求最多等转文字多久：没转完先返回（时间线写“正在转文字”），转完再改写时间线 */
export const ASR_WAIT_MS = 20_000;

/**
 * 分析一段视频：挑帧和转文字同时进行（互不依赖）；写时间线。转文字最多等 asrWaitMs，没转完先返回，转完再改写时间线。
 */
export async function analyzeVideo(file: string, opts: { asrWaitMs?: number; whisper?: Whisper | null } = {}): Promise<VideoAnalysis> {
  if (!findFfmpeg()) throw new Error('没有 ffmpeg');
  const t0 = Date.now();
  const sec = () => ((Date.now() - t0) / 1000).toFixed(1);
  const p = await probe(file);
  const whisper = opts.whisper === undefined ? findWhisper() : opts.whisper;
  let transcript: TranscriptState = !p.audio ? 'no_audio' : !whisper ? 'unavailable' : 'pending';
  let segments: Segment[] | undefined;
  // 转文字先开始（和挑帧同时跑）
  const asr =
    transcript === 'pending'
      ? transcribe(file, p.duration || 60, whisper!).then(
          (segs) => {
            segments = segs;
            console.log(`[video] 转文字完成（${sec()} 秒，${segs.length} 句）`);
            return segs.length ? ('done' as const) : ('none' as const);
          },
          (err) => {
            console.warn('[video] 转文字失败', (err as Error).message);
            return 'failed' as const;
          },
        )
      : null;

  const { scanner, fps, frames: scanned } = await scanVideo(file, p);
  const duration = p.duration || scanned / fps;
  const all = addStillFrames(scanner.events, scanner.stills, fps);
  const stored = selectFrames(all, STORE_MAX, duration);
  const forModel = new Set(selectFrames(stored, MODEL_MAX, duration));
  const dir = file.replace(/\.[^.\\/]+$/, '') + '-frames';
  fs.mkdirSync(dir, { recursive: true });
  const tScan = sec();
  const files = await extractFrames(file, fps, stored, dir);
  console.log(`[video] 挑帧完成（扫描到 ${tScan} 秒，截帧到 ${sec()} 秒，${files.length} 张）`);
  const tl: TimelineFrame[] = files.map((f, k) => ({ file: path.basename(f), t: stored[k].t, type: stored[k].type, note: stored[k].note, model: forModel.has(stored[k]) }));
  const timeline = path.join(dir, TIMELINE_NAME);
  const write = (state: TranscriptState, segs?: Segment[]) =>
    fs.writeFileSync(timeline, buildTimeline({ name: path.basename(file), duration, frames: tl, stills: scanner.stills, transcript: state, segments: segs, scanned }));

  if (asr) {
    let timer: NodeJS.Timeout | undefined;
    const waited = await Promise.race([asr, new Promise<null>((ok) => (timer = setTimeout(() => ok(null), opts.asrWaitMs ?? ASR_WAIT_MS)))]);
    clearTimeout(timer);
    if (waited) transcript = waited;
    else {
      // 没转完：先返回，转完再改写时间线
      void asr.then((state) => write(state, segments));
    }
  }
  write(transcript, segments);
  console.log(`[video] 分析完成（${sec()} 秒，旁白 ${transcript}）`);
  return {
    duration: Math.round(duration * 10) / 10,
    frames: files,
    modelFrames: files.filter((_, k) => tl[k].model),
    timeline,
    transcript,
  };
}