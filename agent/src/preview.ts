// 媒体预览：电脑到服务器的上行带宽很小（实测不到 100KB/s），直接传原图、原视频非常慢。
// 这里用 ffmpeg 先压缩：图片缩到 1600px 的 JPEG，视频转成 480p 低码率 H.264（moov 前置，边下边播）。
// 压缩结果缓存在 agent/.local/preview-cache，按 路径+大小+修改时间 命名，原文件变了会重新生成。
// 没装 ffmpeg 时直接返回原文件。

import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mediaType } from '../../shared/media';

const CACHE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.local/preview-cache');
const CACHE_LIMIT = 2 * 1024 ** 3; // 缓存最多 2GB，超出删最旧的
const IMAGE_MIN = 300 * 1024; // 小于这个的图片不压缩
const VIDEO_MIN = 2 * 1024 * 1024; // 小于这个的视频不压缩

export type PreviewResult = { file: string } | { preparing: number };

let ffmpegPath: string | null | undefined;

export function findFfmpeg(): string | null {
  if (ffmpegPath !== undefined) return ffmpegPath;
  const candidates = [
    process.env.FFMPEG_PATH,
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.local/ffmpeg/ffmpeg.exe'),
    path.join(os.homedir(), 'AppData/Local/Microsoft/WinGet/Links/ffmpeg.exe'),
    'ffmpeg',
  ].filter(Boolean) as string[];
  // winget 安装的包目录
  const pkgs = path.join(os.homedir(), 'AppData/Local/Microsoft/WinGet/Packages');
  try {
    for (const d of fs.readdirSync(pkgs).filter((n) => /ffmpeg/i.test(n))) {
      const stack = [path.join(pkgs, d)];
      while (stack.length) {
        const dir = stack.pop()!;
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (e.isDirectory()) stack.push(path.join(dir, e.name));
          else if (e.name.toLowerCase() === 'ffmpeg.exe') candidates.push(path.join(dir, e.name));
        }
      }
    }
  } catch {}
  for (const c of candidates) {
    try {
      execFileSync(c, ['-version'], { stdio: 'ignore', windowsHide: true, timeout: 10_000 });
      console.log(`[preview] 使用 ffmpeg：${c}`);
      return (ffmpegPath = c);
    } catch {}
  }
  console.warn('[preview] 没找到 ffmpeg，图片和视频将按原文件传输（会很慢）');
  // 不缓存“没找到”，装好 ffmpeg 后无需重启 agent；但 1 分钟内不重复查找
  setTimeout(() => (ffmpegPath = undefined), 60_000);
  return (ffmpegPath = null);
}

function run(args: string[], onStdout?: (s: string) => void, onStderr?: (s: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(findFfmpeg()!, args, { windowsHide: true });
    let err = '';
    p.stdout.on('data', (d) => onStdout?.(d.toString()));
    p.stderr.on('data', (d) => {
      const s = d.toString();
      err = (err + s).slice(-2000);
      onStderr?.(s);
    });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg 退出码 ${code}：${err.trim().split('\n').pop()}`))));
  });
}

/** 正在压缩的视频：输出文件 -> 进度 0~1 */
const videoJobs = new Map<string, { progress: number; done: Promise<void> }>();
const failed = new Set<string>();
let videoQueue: Promise<void> = Promise.resolve();

function prune() {
  try {
    const files = fs
      .readdirSync(CACHE_DIR)
      .filter((n) => !n.endsWith('.tmp'))
      .map((n) => {
        const f = path.join(CACHE_DIR, n);
        const st = fs.statSync(f);
        return { f, size: st.size, t: st.atimeMs };
      })
      .sort((a, b) => b.t - a.t);
    let total = 0;
    for (const x of files) {
      total += x.size;
      if (total > CACHE_LIMIT) fs.rmSync(x.f, { force: true });
    }
  } catch {}
}

/** 返回要发送的文件；视频还在压缩时返回进度。 */
export async function previewFile(src: string): Promise<PreviewResult> {
  const mime = mediaType(src) ?? '';
  const isImage = mime.startsWith('image/') && !/svg|gif/.test(mime);
  const isVideo = mime.startsWith('video/');
  if (!isImage && !isVideo) return { file: src };
  const st = await fs.promises.stat(src);
  if (st.size < (isImage ? IMAGE_MIN : VIDEO_MIN)) return { file: src };
  if (!findFfmpeg()) return { file: src };

  const key = crypto.createHash('sha1').update(`${src}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 20);
  const out = path.join(CACHE_DIR, `${key}.${isImage ? 'jpg' : 'mp4'}`);
  if (failed.has(out)) return { file: src };
  if (fs.existsSync(out)) {
    const now = new Date();
    fs.utimesSync(out, now, now);
    // 压缩后反而更大（原文件本来就很小/很省）就用原文件
    return { file: fs.statSync(out).size < st.size ? out : src };
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const tmp = `${out}.${process.pid}.tmp`;

  if (isImage) {
    try {
      await run([
        '-y', '-loglevel', 'error', '-i', src,
        '-vf', "scale='min(1600,iw)':'min(1600,ih)':force_original_aspect_ratio=decrease",
        '-frames:v', '1', '-q:v', '4', '-f', 'image2', tmp,
      ]);
      fs.renameSync(tmp, out);
      prune();
      return { file: fs.statSync(out).size < st.size ? out : src };
    } catch (err) {
      console.warn('[preview] 图片压缩失败', (err as Error).message);
      fs.rmSync(tmp, { force: true });
      failed.add(out);
      return { file: src };
    }
  }

  // 视频：后台压缩（一次只压一个），先返回进度
  const job = videoJobs.get(out);
  if (job) return { preparing: job.progress };
  const state = { progress: 0, done: Promise.resolve() };
  videoJobs.set(out, state);
  const work = async () => {
    let duration = 0;
    try {
      await run(
        [
          '-y', '-nostats', '-loglevel', 'info', '-i', src,
          // 长边不超过 854（480p），宽高取偶数
          '-vf', "scale='if(gt(iw,ih),trunc(min(854,iw)/2)*2,-2)':'if(gt(iw,ih),-2,trunc(min(854,ih)/2)*2)',setsar=1",
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-maxrate', '450k', '-bufsize', '900k',
          '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '48k', '-ac', '1',
          '-movflags', '+faststart', '-progress', 'pipe:1', '-f', 'mp4', tmp,
        ],
        (s) => {
          const m = /out_time_ms=(\d+)/.exec(s);
          if (m && duration) state.progress = Math.min(0.99, Number(m[1]) / 1e6 / duration);
        },
        (s) => {
          const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(s);
          if (m && !duration) duration = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
        },
      );
      fs.renameSync(tmp, out);
      prune();
    } catch (err) {
      console.warn('[preview] 视频压缩失败', (err as Error).message);
      fs.rmSync(tmp, { force: true });
      failed.add(out);
    } finally {
      videoJobs.delete(out);
    }
  };
  state.done = videoQueue = videoQueue.then(work);
  return { preparing: 0 };
}
