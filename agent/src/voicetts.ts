// 朗读：用本机装好的免费自然音色（MeloTTS 中英，sherpa-onnx，见 scripts/setup-tts.*）把一段话合成声音，回给 relay。
// 不联网、不花钱。常驻一个合成进程（模型只加载一次），闲置 5 分钟退出。有 ffmpeg 就压成 mp3（小很多），没有就回 wav。
// 没装时 relay 不会发来（features 里没有 voice_tts），网页改用手机 / 浏览器自带的声音。
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findFfmpeg } from './preview';

const AGENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IDLE_MS = 5 * 60_000;
const MAX_CHARS = 1500;

export interface Tts {
  python: string;
  script: string;
  model: string;
}

/** 装好的本机音色（默认 ~/.awen/tts，AWEN_TTS_DIR 可换）；没装是 null */
export function findTts(): Tts | null {
  const dir = process.env.AWEN_TTS_DIR || path.join(os.homedir(), '.awen', 'tts');
  const python = path.join(dir, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const script = path.join(AGENT_DIR, 'scripts', 'tts.py');
  const model = path.join(dir, 'vits-melo-tts-zh_en');
  if (!fs.existsSync(python) || !fs.existsSync(script) || !fs.existsSync(path.join(model, 'model.onnx'))) return null;
  return { python, script, model };
}

class TtsWorker {
  private proc?: ChildProcess;
  private ready?: Promise<void>;
  private onReady?: { resolve: () => void; reject: (e: Error) => void };
  private waiting?: { resolve: (v: { ok?: boolean; error?: string }) => void; reject: (e: Error) => void };
  private buf = '';
  private stderr = '';
  private idle?: NodeJS.Timeout;
  /** 一次合成一句 */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private t: Tts) {}

  private start(): Promise<void> {
    this.touch();
    if (this.ready) return this.ready;
    const proc = spawn(this.t.python, ['-I', this.t.script, '--serve', '--model-dir', this.t.model], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    this.proc = proc;
    this.buf = '';
    this.stderr = '';
    this.ready = new Promise<void>((resolve, reject) => (this.onReady = { resolve, reject }));
    const t = setTimeout(() => this.fail(new Error('音色加载超时')), 120_000);
    this.ready.finally(() => clearTimeout(t)).catch(() => {});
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
    clearTimeout(this.idle);
  }

  private touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.fail(new Error('闲置退出')), IDLE_MS);
    this.idle.unref?.();
  }

  synth(text: string, out: string, speed: number): Promise<void> {
    const job = this.queue.then(async () => {
      await this.start();
      const r = await new Promise<{ ok?: boolean; error?: string }>((resolve, reject) => {
        const timer = setTimeout(() => this.fail(new Error('合成超时')), 60_000 + text.length * 300);
        this.waiting = { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) };
        this.proc!.stdin!.write(JSON.stringify({ text, out, speed }) + '\n');
      });
      this.touch();
      if (r.error) throw new Error(r.error);
    });
    this.queue = job.catch(() => {});
    return job;
  }
}

let worker: TtsWorker | undefined;

/** 朗读文字里念不好的符号换掉（# 号、引号、markdown） */
export function speakable(s: string): string {
  return String(s || '')
    .replace(/```[\s\S]*?```/g, '（代码略）')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '（链接）')
    .replace(/#(\d+)/g, '$1 号')
    .replace(/[#*_>~|]+/g, ' ')
    .replace(/[“”"「」『』]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CHARS);
}

/** 合成一段话：返回 base64 的声音和类型 */
export async function synthVoice(text: string, rate = 1): Promise<{ data: string; mime: string }> {
  const t = findTts();
  if (!t) throw new Error('这台电脑没装本机音色');
  const clean = speakable(text);
  if (!clean) throw new Error('没有要读的字');
  worker ??= new TtsWorker(t);
  const base = path.join(os.tmpdir(), `errand-tts-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const wav = `${base}.wav`;
  const mp3 = `${base}.mp3`;
  try {
    await worker.synth(clean, wav, Math.max(0.5, Math.min(2, Number(rate) || 1)));
    const ff = findFfmpeg();
    if (ff) {
      const ok = await new Promise<boolean>((resolve) => {
        const p = spawn(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, '-ac', '1', '-ar', '24000', '-b:a', '48k', mp3], { windowsHide: true });
        p.on('error', () => resolve(false));
        p.on('close', (code) => resolve(code === 0));
      });
      if (ok && fs.existsSync(mp3)) return { data: fs.readFileSync(mp3).toString('base64'), mime: 'audio/mpeg' };
    }
    return { data: fs.readFileSync(wav).toString('base64'), mime: 'audio/wav' };
  } finally {
    fs.rmSync(wav, { force: true });
    fs.rmSync(mp3, { force: true });
  }
}
