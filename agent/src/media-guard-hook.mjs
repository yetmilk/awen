#!/usr/bin/env node
// Gemini (agy) 读取大图前的 PreToolUse 保护钩子：
// - 只拦截 read_file / view_file 对图片文件的读取（非图片文件、小图毫秒级直接 allow，零额外开销）。
// - 遇到 Retina 截屏等大图（默认 >500KB；会话累计已读超 10MB 时收紧到 >200KB），不改动原文件，
//   在独立缓存目录自动生成清晰的 JPEG 压缩预览版，并引导模型改读压缩版，从源头避免迅速撑爆 agy 24MB 内联媒体预算。
// - 按 conversationId 记录累计媒体字节；缓存目录惰性清理 24 小时前的旧文件。
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MB = 1024 * 1024;
const READ_TOOLS = new Set(['read_file', 'view_file']);
const IMG_EXT = /\.(?:png|jpe?g|webp|bmp|tiff?|heic|heif|avif|gif)$/i;

const envNum = (name, def) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : def;
};

const NORMAL_MAX_BYTES = envNum('ERRAND_MEDIA_NORMAL_MAX_BYTES', 500 * 1024);
const TIGHT_AT_BYTES = envNum('ERRAND_MEDIA_TIGHT_AT_BYTES', 10 * MB);
const TIGHT_MAX_BYTES = envNum('ERRAND_MEDIA_TIGHT_MAX_BYTES', 200 * 1024);
const ULTRA_AT_BYTES = envNum('ERRAND_MEDIA_ULTRA_AT_BYTES', 17 * MB);
const HARD_SINGLE_MAX = envNum('ERRAND_MEDIA_HARD_SINGLE_MAX', 18 * MB);
const HARD_TOTAL_MAX = envNum('ERRAND_MEDIA_HARD_TOTAL_MAX', 22 * MB);
const CACHE_TTL_MS = 24 * 3600_000;

function cliFlag(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : '';
}
const CLI_FFMPEG = cliFlag('--ffmpeg');

const allow = () => {
  process.stdout.write(JSON.stringify({ decision: 'allow' }));
  process.exit(0);
};
const deny = (reason) => {
  process.stdout.write(JSON.stringify({ decision: 'deny', reason }));
  process.exit(0);
};

function fmtSize(n) {
  if (n >= MB) return `${(n / MB).toFixed(1)}MB`;
  if (n >= 1024) return `${Math.round(n / 1024)}KB`;
  return `${n} 字节`;
}

function sniffImageHead(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(16);
    const n = fs.readSync(fd, buf, 0, 16, 0);
    if (n < 4) return false;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true; // jpeg
    if (n >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true; // png
    if (n >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return true; // gif
    if (n >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return true; // webp
    if (buf[0] === 0x42 && buf[1] === 0x4d) return true; // bmp
    if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) || (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)) return true; // tiff
    if (n >= 12 && buf.subarray(4, 8).toString('latin1') === 'ftyp') return true; // heic/heif/avif
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function cacheRoot() {
  const dir = process.env.ERRAND_MEDIA_CACHE_DIR || path.join(os.tmpdir(), 'errand-gemini-media');
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'ledger'), { recursive: true });
  return dir;
}

function pruneOldCache(root) {
  const stamp = path.join(root, '.last-prune');
  const now = Date.now();
  try {
    const st = fs.statSync(stamp);
    if (now - st.mtimeMs < 3600_000) return;
  } catch {}
  try {
    fs.writeFileSync(stamp, String(now));
    for (const sub of ['files', 'ledger']) {
      const dir = path.join(root, sub);
      for (const name of fs.readdirSync(dir)) {
        const p = path.join(dir, name);
        try {
          if (now - fs.statSync(p).mtimeMs > CACHE_TTL_MS) fs.rmSync(p, { force: true });
        } catch {}
      }
    }
  } catch {}
}

function ledgerPath(root, convId) {
  const safe = String(convId || 'default').replace(/[^\w.-]+/g, '_').slice(0, 80) || 'default';
  return path.join(root, 'ledger', `${safe}.json`);
}

function readLedger(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && typeof j === 'object' && Number.isFinite(j.bytes)) return { bytes: Math.max(0, j.bytes), count: Number(j.count) || 0 };
  } catch {}
  return { bytes: 0, count: 0 };
}

function writeLedger(file, bytes, count) {
  try {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ bytes, count, updatedAt: Date.now() }));
    fs.renameSync(tmp, file);
  } catch {}
}

function compressOnce(src, dst, maxSide, jpegQuality, ffmpegQv) {
  const tmp = `${dst}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.jpg`;
  try {
    const ways = [];
    const ff = process.env.ERRAND_FFMPEG_BIN || CLI_FFMPEG || '';
    if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sips')) {
      ways.push(['/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(jpegQuality), '-Z', String(maxSide), src, '--out', tmp]]);
    }
    if (ff && fs.existsSync(ff)) {
      ways.push([ff, ['-y', '-loglevel', 'error', '-i', src, '-vf', `scale='min(${maxSide},iw)':'min(${maxSide},ih)':force_original_aspect_ratio=decrease`, '-frames:v', '1', '-q:v', String(ffmpegQv), tmp]]);
    }
    if (!ff) {
      ways.push(['ffmpeg', ['-y', '-loglevel', 'error', '-i', src, '-vf', `scale='min(${maxSide},iw)':'min(${maxSide},ih)':force_original_aspect_ratio=decrease`, '-frames:v', '1', '-q:v', String(ffmpegQv), tmp]]);
    }
    for (const [cmd, args] of ways) {
      const r = spawnSync(cmd, args, { windowsHide: true, timeout: 15_000, stdio: 'ignore' });
      if (r.status === 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 0) {
        fs.renameSync(tmp, dst);
        return fs.statSync(dst).size;
      }
      fs.rmSync(tmp, { force: true });
    }
    return 0;
  } catch {
    fs.rmSync(tmp, { force: true });
    return 0;
  }
}

function compressImage(src, st, root, mode) {
  const key = crypto.createHash('sha256').update(`${src}\0${st.size}\0${Math.round(st.mtimeMs)}\0${mode}`).digest('hex').slice(0, 20);
  const dst = path.join(root, 'files', `${key}.jpg`);
  if (fs.existsSync(dst)) {
    const size = fs.statSync(dst).size;
    if (size > 0) return { path: dst, size };
  }
  const spec =
    mode === 'ultra'
      ? { side: 1024, q: 60, qv: 9 }
      : mode === 'tight'
        ? { side: 1280, q: 70, qv: 7 }
        : { side: 1568, q: 80, qv: 5 };
  let outSize = compressOnce(src, dst, spec.side, spec.q, spec.qv);
  // 首次压缩后依然偏大（例如高噪/密集文字超清长图）：降一档再压一次
  if (outSize > 850 * 1024 && mode === 'normal') {
    const smaller = compressOnce(src, dst, 1280, 68, 7);
    if (smaller > 0) outSize = smaller;
  }
  return outSize > 0 ? { path: dst, size: outSize } : undefined;
}

function main() {
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8');
  } catch {
    return allow();
  }
  let data = {};
  try {
    data = JSON.parse(raw || '{}');
  } catch {
    return allow();
  }
  const name = String(data?.toolCall?.name ?? '');
  if (!READ_TOOLS.has(name)) return allow();
  const args = data?.toolCall?.args && typeof data.toolCall.args === 'object' ? data.toolCall.args : {};
  const rawPath = String(args.Path ?? args.path ?? args.AbsolutePath ?? args.TargetFile ?? args.file_path ?? args.FilePath ?? '').trim();
  if (!rawPath) return allow();
  const cwd = typeof data?.cwd === 'string' && data.cwd ? data.cwd : process.cwd();
  const resolved = path.resolve(cwd, rawPath);
  const st = fs.statSync(resolved, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return allow();
  if (!IMG_EXT.test(resolved) && !sniffImageHead(resolved)) return allow();

  let real = resolved;
  try {
    real = fs.realpathSync.native(resolved);
  } catch {}
  const root = cacheRoot();
  pruneOldCache(root);
  const filesDir = path.join(root, 'files');
  let realFilesDir = filesDir;
  try {
    realFilesDir = fs.realpathSync.native(filesDir);
  } catch {}

  const ledFile = ledgerPath(root, data?.conversationId);
  const led = readLedger(ledFile);

  // 已经是我们生成的压缩预览图：直接放行并计入会话累计媒体量
  const relToCache = path.relative(realFilesDir, real);
  if (relToCache && !relToCache.startsWith('..') && !path.isAbsolute(relToCache)) {
    writeLedger(ledFile, led.bytes + st.size, led.count + 1);
    return allow();
  }

  const mode = led.bytes >= ULTRA_AT_BYTES ? 'ultra' : led.bytes >= TIGHT_AT_BYTES ? 'tight' : 'normal';
  const threshold = mode === 'normal' ? NORMAL_MAX_BYTES : TIGHT_MAX_BYTES;

  if (st.size <= threshold && led.bytes + st.size <= HARD_TOTAL_MAX) {
    writeLedger(ledFile, led.bytes + st.size, led.count + 1);
    return allow();
  }

  // 尝试生成压缩预览版（不动原文件）
  const compressed = compressImage(real, st, root, mode);
  if (compressed && (compressed.size < st.size * 0.9 || compressed.size <= threshold)) {
    return deny(
      `原图较大（${fmtSize(st.size)}），直接读取容易累计超过 Gemini 24MB 媒体上限导致会话锁死。已自动生成不影响原文件的清晰压缩预览版（${fmtSize(compressed.size)}）：${compressed.path} 。请改用 read_file 读取这个压缩路径。`,
    );
  }

  // 无法压缩（或压缩后仍极大）且单张就可能撑爆预算：拦截并提示
  if (st.size >= HARD_SINGLE_MAX) {
    return deny(
      `图片原文件过大（${fmtSize(st.size)}），直接读取会触发 Gemini 24MB 内联媒体上限导致会话锁死，且本机未能自动压缩。请先用命令将其缩小为 JPEG（长边 ≤ 1568px）后再用 read_file 查看。`,
    );
  }

  writeLedger(ledFile, led.bytes + st.size, led.count + 1);
  return allow();
}

main();
