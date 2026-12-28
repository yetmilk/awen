// 朗读：用本机装好的免费自然音色（默认 Kokoro v1.1 中英 zf_001，兼容旧版 MeloTTS，见 scripts/setup-tts.*）把一段话合成声音，回给 relay。
// 不联网、不花钱。常驻一个合成进程（启动即预热、不闲置退出，消除冷启动）；直出原生 24kHz WAV，去掉逐句起 ffmpeg 转码的开销并保留更高音质。
// 没装时 relay 不会发来（features 里没有 voice_tts），网页改用手机 / 浏览器自带的声音。
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SCRIPTS_DIR } from './appdir';

const MAX_CHARS = 1500;
/** Kokoro v1.1-zh 默认音色：sid=3（zf_001，清亮干练女声） */
export const DEFAULT_KOKORO_SID = 3;

export interface Tts {
  python: string;
  script: string;
  model: string;
  engine: 'kokoro' | 'melo';
  sid: number;
  threads: number;
}

function parseIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** 装好的本机音色（默认 ~/.awen/tts，AWEN_TTS_DIR 可换；优先 Kokoro v1.1，向下兼容 MeloTTS）；没装是 null */
export function findTts(dir = process.env.AWEN_TTS_DIR || path.join(os.homedir(), '.awen', 'tts')): Tts | null {
  const python = path.join(dir, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const script = path.join(SCRIPTS_DIR, 'tts.py');
  if (!fs.existsSync(python) || !fs.existsSync(script)) return null;
  const threads = parseIntEnv('AWEN_TTS_THREADS', Math.min(8, Math.max(2, os.cpus().length || 4)), 1, 16);

  const kokoro = path.join(dir, 'kokoro-multi-lang-v1_1');
  if (
    fs.existsSync(path.join(kokoro, 'voices.bin')) &&
    fs.existsSync(path.join(kokoro, 'tokens.txt')) &&
    (fs.existsSync(path.join(kokoro, 'model.onnx')) || fs.existsSync(path.join(kokoro, 'model.int8.onnx')))
  ) {
    const sid = parseIntEnv('AWEN_TTS_SID', DEFAULT_KOKORO_SID, 0, 102);
    return { python, script, model: kokoro, engine: 'kokoro', sid, threads };
  }

  const melo = path.join(dir, 'vits-melo-tts-zh_en');
  if (fs.existsSync(path.join(melo, 'model.onnx')) && fs.existsSync(path.join(melo, 'tokens.txt'))) {
    const sid = parseIntEnv('AWEN_TTS_SID', 0, 0, 16);
    return { python, script, model: melo, engine: 'melo', sid, threads };
  }
  return null;
}

class TtsWorker {
  private proc?: ChildProcess;
  private ready?: Promise<void>;
  private onReady?: { resolve: () => void; reject: (e: Error) => void };
  private waiting?: { resolve: (v: { ok?: boolean; error?: string }) => void; reject: (e: Error) => void };
  private buf = '';
  private stderr = '';
  /** 一次合成一句 */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private t: Tts) {}

  start(): Promise<void> {
    if (this.ready) return this.ready;
    const args = [
      '-I',
      this.t.script,
      '--serve',
      '--model-dir',
      this.t.model,
      '--engine',
      this.t.engine,
      '--sid',
      String(this.t.sid),
      '--threads',
      String(this.t.threads),
    ];
    const proc = spawn(this.t.python, args, {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    this.proc = proc;
    this.buf = '';
    this.stderr = '';
    this.ready = new Promise<void>((resolve, reject) => (this.onReady = { resolve, reject }));
    const timer = setTimeout(() => this.fail(new Error('音色加载超时')), 120_000);
    this.ready.finally(() => clearTimeout(timer)).catch(() => {});
    proc.stdout!.on('data', (d: Buffer) => {
      this.buf += d.toString('utf8');
      let nl: number;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        let m: { ready?: boolean; ok?: boolean; error?: string };
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.ready) this.onReady?.resolve();
        else {
          const w = this.waiting;
          this.waiting = undefined;
          w?.resolve(m);
        }
      }
    });
    proc.stderr!.on('data', (d: Buffer) => (this.stderr = (this.stderr + d.toString('utf8')).slice(-4000)));
    proc.on('error', (e) => this.fail(e));
    proc.on('close', (code) => this.fail(new Error(this.stderr.trim().split('\n').pop() || `合成进程退出（${code}）`), proc));
    return this.ready;
  }

  private fail(err: Error, proc = this.proc) {
    if (proc !== this.proc) return;
    this.onReady?.reject(err);
    this.waiting?.reject(err);
    this.waiting = undefined;
    this.ready = undefined;
    if (this.proc && this.proc.exitCode == null) this.proc.kill();
    this.proc = undefined;
  }

  stop() {
    this.fail(new Error('合成进程已停止'));
  }

  matches(t: Tts): boolean {
    return this.t.model === t.model && this.t.engine === t.engine && this.t.sid === t.sid && this.t.threads === t.threads && this.t.python === t.python;
  }

  synth(text: string, out: string, speed: number): Promise<void> {
    const job = this.queue.then(async () => {
      await this.start();
      const r = await new Promise<{ ok?: boolean; error?: string }>((resolve, reject) => {
        const timer = setTimeout(() => this.fail(new Error('合成超时')), 60_000 + text.length * 300);
        this.waiting = { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) };
        this.proc!.stdin!.write(JSON.stringify({ text, out, speed, sid: this.t.sid }) + '\n');
      });
      if (r.error) throw new Error(r.error);
    });
    this.queue = job.catch(() => {});
    return job;
  }
}

let worker: TtsWorker | undefined;
let exitHooked = false;

function getWorker(t: Tts): TtsWorker {
  if (worker && !worker.matches(t)) {
    worker.stop();
    worker = undefined;
  }
  worker ??= new TtsWorker(t);
  if (!exitHooked) {
    exitHooked = true;
    process.once('exit', () => worker?.stop());
  }
  return worker;
}

/** 启动时静默预热本机常驻音色进程，消除首次朗读冷启动 */
export function warmTts(): void {
  const t = findTts();
  if (!t) return;
  getWorker(t)
    .start()
    .then(() => console.log(`[tts] 本机音色已预热常驻（${t.engine}, sid=${t.sid}, threads=${t.threads}）`))
    .catch((err) => console.warn('[tts] 本机音色预热失败（首次朗读时会自动重试）：', (err as Error).message));
}

export function stopTts(): void {
  worker?.stop();
  worker = undefined;
}

/** 朗读文字清理：去掉念不好的 markdown / 符号，保留段落换行以维持自然停顿 */
export function speakable(s: string): string {
  const raw = String(s || '')
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, '（代码略）')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '（链接）')
    .replace(/#(\d+)/g, '$1 号');

  const lines = raw
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*(?:#{1,6}\s+|[-*•+]\s+|>\s*)/, '')
        .replace(/[#*_>~|]+/g, ' ')
        .replace(/[“”"「」『』]/g, '')
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
        .replace(/[ \t]+/g, ' ')
        .trim(),
    )
    .filter((line) => /[\p{L}\p{N}]/u.test(line));

  return lines.join('\n').slice(0, MAX_CHARS).trim();
}

/** 合成一段话：直出原生 WAV（base64），避免每句单独起 ffmpeg 进程的延迟和有损压缩 */
export async function synthVoice(text: string, rate = 1): Promise<{ data: string; mime: string }> {
  const t = findTts();
  if (!t) throw new Error('这台电脑没装本机音色');
  const clean = speakable(text);
  if (!clean) throw new Error('没有要读的字');
  const w = getWorker(t);
  const wav = path.join(os.tmpdir(), `errand-tts-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`);
  try {
    await w.synth(clean, wav, Math.max(0.5, Math.min(2, Number(rate) || 1)));
    return { data: fs.readFileSync(wav).toString('base64'), mime: 'audio/wav' };
  } finally {
    fs.rmSync(wav, { force: true });
  }
}
