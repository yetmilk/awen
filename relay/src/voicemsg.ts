// 语音消息、朗读（relay 这边；server.ts 只接线）：
// - 原声存在 relay（DATA_DIR/voice/<账号>/<id>.<扩展名>），谁都能回听，不依赖电脑在线；
// - 转文字交给在线电脑上的本地 whisper（当前电脑优先，见 agent/src/voiceasr.ts）。转好的文字由网页拼进消息正文发给 Awen / 事项，
//   所以 Claude / Codex / Gemini 拿到的都是同样的文字，不靠哪家模型的听音频能力；
// - 朗读：在线电脑上装了本机音色就用它合成（免费、不联网，见 agent/src/voicetts.ts），没有就回 503 让网页用浏览器 / 系统自带的声音。
//   以后加云端音色：在 synth() 里多一个引擎即可，网页不用改。
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';

export interface VoiceMachine {
  name: string;
  online: boolean;
  asr: boolean;
  tts: boolean;
  call<T>(msg: { t: 'voice_asr'; data: string; ext: string; duration?: number } | { t: 'voice_tts'; text: string; voice?: string; rate?: number }, timeoutMs: number): Promise<T>;
}

export interface VoiceDeps {
  dataDir: string;
  /** 这个账号的电脑（当前电脑排最前） */
  machines(acc: string): VoiceMachine[];
}

/** 一段语音最多多大（60 秒 opus 只有几百 KB，留足余量） */
export const VOICE_MAX_BYTES = 6 * 1024 * 1024;
/** 原声留多久 */
const KEEP_MS = 90 * 24 * 3600_000;
const ASR_TIMEOUT_MS = 120_000;
const TTS_TIMEOUT_MS = 60_000;
const TTS_MAX_CHARS = 1500;
const TTS_CACHE_MAX = 300;

const EXT = /^(webm|ogg|mp4|m4a|aac|wav|mp3)$/;
const MIME: Record<string, string> = { webm: 'audio/webm', ogg: 'audio/ogg', mp4: 'audio/mp4', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', mp3: 'audio/mpeg' };
const ID = /^[a-f0-9]{24}$/;

export interface VoiceMeta {
  id: string;
  ext: string;
  dur: number;
  at: number;
  text?: string;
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

  /** 转文字：成功写回记录 */
  async function asr(acc: string, m: VoiceMeta): Promise<{ text: string } | AsrFail> {
    const pick = pickAsr(deps.machines(acc));
    if ('reason' in pick) return pick;
    const buf = fs.readFileSync(path.join(accDir(root, acc), `${m.id}.${m.ext}`));
    try {
      const r = await pick.call<{ text?: string }>({ t: 'voice_asr', data: buf.toString('base64'), ext: m.ext, duration: m.dur }, ASR_TIMEOUT_MS);
      const text = cleanText(r?.text);
      writeMeta(acc, { ...m, text });
      return { text };
    } catch (err) {
      return { error: `${pick.name} 转文字失败：${(err as Error).message}`, reason: 'error' };
    }
  }

  /** 朗读：在线电脑上的本机音色；没有返回 null（网页用浏览器自带的声音） */
  async function synth(acc: string, text: string, voice: string, rate: number): Promise<{ buf: Buffer; mime: string } | { error: string }> {
    const key = crypto.createHash('sha256').update(`${voice}\0${rate}\0${text}`).digest('hex').slice(0, 32);
    for (const [ext, mime] of [['mp3', 'audio/mpeg'], ['wav', 'audio/wav']] as const) {
      const f = path.join(cacheDir, `${key}.${ext}`);
      if (fs.existsSync(f)) return { buf: fs.readFileSync(f), mime };
    }
    const m = deps.machines(acc).find((x) => x.online && x.tts);
    if (!m) return { error: '在线的电脑都没装本机音色' };
    try {
      const r = await m.call<{ data?: string; mime?: string }>({ t: 'voice_tts', text, voice, rate }, TTS_TIMEOUT_MS);
      const buf = Buffer.from(String(r?.data ?? ''), 'base64');
      if (!buf.length) return { error: '没合成出声音' };
      const mime = r?.mime === 'audio/wav' ? 'audio/wav' : 'audio/mpeg';
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(path.join(cacheDir, `${key}.${mime === 'audio/wav' ? 'wav' : 'mp3'}`), buf);
      pruneCache();
      return { buf, mime };
    } catch (err) {
      return { error: `${m.name} 合成失败：${(err as Error).message}` };
    }
  }

  function pruneCache() {
    try {
      const files = fs.readdirSync(cacheDir).map((n) => ({ n, t: fs.statSync(path.join(cacheDir, n)).mtimeMs }));
      if (files.length <= TTS_CACHE_MAX) return;
      files.sort((a, b) => a.t - b.t);
      for (const f of files.slice(0, files.length - TTS_CACHE_MAX)) fs.rmSync(path.join(cacheDir, f.n), { force: true });
    } catch {}
  }

  /** 删掉放太久的原声 */
  function prune(now = Date.now()) {
    let dirs: string[] = [];
    try {
      dirs = fs.readdirSync(root).filter((d) => d !== 'tts-cache');
    } catch {
      return;
    }
    for (const d of dirs) {
      const dir = path.join(root, d);
      try {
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

  function sendAudio(req: http.IncomingMessage, res: http.ServerResponse, buf: Buffer, mime: string) {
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
      res.writeHead(206, { 'content-type': mime, 'content-range': `bytes ${start}-${end}/${buf.length}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1, 'cache-control': 'private, max-age=86400' });
      return res.end(req.method === 'HEAD' ? undefined : buf.subarray(start, end + 1));
    }
    res.writeHead(200, { 'content-type': mime, 'accept-ranges': 'bytes', 'content-length': buf.length, 'cache-control': 'private, max-age=86400' });
    res.end(req.method === 'HEAD' ? undefined : buf);
  }

  /** /api/voice*：处理了返回 true */
  async function handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, acc: string): Promise<boolean> {
    const p = url.pathname;
    if (!p.startsWith('/api/voice')) return false;
    const route = `${req.method} ${p}`;
    try {
      // 网页：语音、朗读能不能用（在线电脑里有没有能转文字 / 有本机音色的）
      if (route === 'GET /api/voice/caps') {
        const list = deps.machines(acc);
        const pick = pickAsr(list);
        return send(res, 200, { asr: !('reason' in pick), asrReason: 'reason' in pick ? pick.reason : undefined, tts: list.some((m) => m.online && m.tts) }), true;
      }
      // 发一段语音：存原声，马上转文字（转不了也回 id，原声已存，网页可以稍后重试）
      if (route === 'POST /api/voice') {
        const ext = String(url.searchParams.get('ext') ?? '').toLowerCase();
        const dur = Number(url.searchParams.get('dur') ?? 0);
        const buf = await readRaw(req, VOICE_MAX_BYTES);
        const m = save(acc, buf, ext, dur);
        const r = url.searchParams.get('asr') === '0' ? ({ error: '', reason: 'error' } as AsrFail) : await asr(acc, m);
        return send(res, 200, { id: m.id, dur: m.dur, ...r }), true;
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
        const body = JSON.parse((await readRaw(req, 64 * 1024)).toString('utf8') || '{}');
        const text = String(body.text ?? '').trim().slice(0, TTS_MAX_CHARS);
        if (!text) return send(res, 400, { error: '没有要读的字' }), true;
        const voice = /^[\w-]{1,32}$/.test(String(body.voice ?? '')) ? String(body.voice) : 'default';
        const rate = Math.max(0.5, Math.min(2, Number(body.rate) || 1));
        const r = await synth(acc, text, voice, Math.round(rate * 100) / 100);
        if ('error' in r) return send(res, 503, { error: r.error, fallback: true }), true;
        return sendAudio(req, res, r.buf, r.mime), true;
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
  return { handle, save, asr, readMeta, prune };
}
