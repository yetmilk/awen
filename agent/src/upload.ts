// 手机上传的图片 / 视频：relay 分段发过来，存到 agent/.local/uploads/<日期>/ 下（不放进项目目录，免得进 git 快照）。
// 视频收完后：新 relay 要求做时间线（video.ts：按画面变化挑帧 + 旁白转文字）；旧 relay 或分析失败时用 ffmpeg 均匀截 8 张关键帧。

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UploadChunkHeader, UploadResult } from '../../shared/protocol';
import { mediaType } from '../../shared/media';
import { findFfmpeg } from './preview';
import { analyzeVideo, warmWhisper } from './video';

export const UPLOAD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.local/uploads');
const MAX_SIZE = 1024 ** 3; // 单个文件最多 1GB（relay 那边限制更小）
const FRAMES = 8;

interface Pending {
  fd: number;
  /** 正在写的文件（dest 上传先写到旁边的临时文件，收完再改名） */
  file: string;
  /** dest 上传：收完后改成这个名字 */
  final?: string;
  written: number;
  timer: NodeJS.Timeout;
}

/**
 * relay 指定的保存位置（UPLOAD_DIR 下的相对路径，用 / 分隔，比如 2026-12-13/101530-ab12cd34-IMG_1.jpg）：
 * relay 收完就把这个路径回给手机（不等电脑），所以必须照它存。只认安全字符、最多三层，不能有 ..
 */
export function destPath(dest: string): string {
  const parts = String(dest).split('/');
  if (parts.length < 1 || parts.length > 3 || parts.some((p) => !p || p === '.' || p === '..' || !/^[\w.\-一-鿿]{1,120}$/.test(p)))
    throw new Error('保存位置不对');
  return path.join(UPLOAD_DIR, ...parts);
}

const uploads = new Map<string, Pending>();
/** 收完了、还在分析的上传数 */
let analyzing = 0;

/** 有上传正在接收或分析（断线时尽快重连，好把结果补发给 relay） */
export function uploadsBusy(): boolean {
  return uploads.size > 0 || analyzing > 0;
}

/** 文件名只保留安全字符，保留扩展名 */
function safeName(name: string): string {
  const base = path.basename(String(name || 'file')).replace(/[^\w.\-一-鿿]+/g, '_');
  const ext = path.extname(base).slice(0, 10);
  const stem = base.slice(0, base.length - ext.length).slice(0, 50) || 'file';
  return stem + ext.toLowerCase();
}

function pad(n: number) {
  return String(n).padStart(2, '0');
}

/** 同组文件的文件夹名：只留安全字符，不能有路径分隔符和 .. */
function safeGroup(g: string): string {
  return path.basename(String(g)).replace(/[^\w.\-一-鿿]+/g, '_').replace(/^\.+/, '').slice(0, 80) || 'group';
}

function newFile(name: string, group?: string): string {
  const d = new Date();
  const dir = path.join(UPLOAD_DIR, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, ...(group ? [safeGroup(group)] : []));
  fs.mkdirSync(dir, { recursive: true });
  // 同组的文件（复制过来的视频帧 / 时间线）保留原名，同名就覆盖（同一个视频再复制一次）
  if (group) return path.join(dir, path.basename(String(name || 'file')).replace(/[^\w.\-一-鿿]+/g, '_').slice(0, 80) || 'file');
  const stamp = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  let file = path.join(dir, `${stamp}-${safeName(name)}`);
  for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${stamp}-${i}-${safeName(name)}`);
  return file;
}

function abort(reqId: string) {
  const u = uploads.get(reqId);
  if (!u) return;
  clearTimeout(u.timer);
  uploads.delete(reqId);
  try {
    fs.closeSync(u.fd);
  } catch {}
  fs.rmSync(u.file, { force: true });
}

/**
 * 收到一段上传内容。最后一段收完返回 UploadResult，其他段返回 null。出错时抛异常（调用方回复失败）。
 */
export async function onUploadChunk(h: UploadChunkHeader, body: Buffer): Promise<UploadResult | null> {
  let u = uploads.get(h.reqId);
  try {
    if (!u) {
      if (h.offset !== 0) throw new Error('上传数据不完整，请重试');
      let file: string;
      let final: string | undefined;
      if (h.dest) {
        // 同一个文件重传（上一次断了）：写到各自的临时文件，收完再改名，不会把已经存好的那份删掉或写坏
        final = destPath(h.dest);
        fs.mkdirSync(path.dirname(final), { recursive: true });
        file = `${final}.part-${String(h.reqId).replace(/[^\w-]/g, '').slice(0, 40)}`;
      } else file = newFile(h.name, h.group);
      // 视频要转文字：第一段一到就开始加载模型（和接收、挑帧同时进行）
      if (h.video === 'timeline' && !h.raw && mediaType(final ?? file)?.startsWith('video/')) warmWhisper();
      u = { fd: fs.openSync(file, 'w'), file, final, written: 0, timer: setTimeout(() => {}, 0) };
      uploads.set(h.reqId, u);
    }
    if (h.offset !== u.written) throw new Error('上传数据顺序错乱，请重试');
    if (u.written + body.length > MAX_SIZE) throw new Error('文件太大');
    fs.writeSync(u.fd, body);
    u.written += body.length;
    // 2 分钟没收到下一段就当作放弃了
    clearTimeout(u.timer);
    u.timer = setTimeout(() => abort(h.reqId), 120_000);
  } catch (err) {
    abort(h.reqId);
    throw err;
  }
  if (!h.final) return null;

  clearTimeout(u.timer);
  uploads.delete(h.reqId);
  fs.closeSync(u.fd);
  if (u.final) {
    try {
      fs.renameSync(u.file, u.final);
    } catch (err) {
      fs.rmSync(u.file, { force: true });
      throw err;
    }
  }
  const file = u.final ?? u.file;
  const mime = mediaType(file) ?? '';
  console.log(`[upload] 已保存 ${file}（${Math.round(u.written / 1024)} KB）`);
  // ms.analyze：收完以后在这台电脑上处理了多久（relay 用它把“传到电脑”和“分析”分开记日志）
  const t0 = Date.now();
  const ms = () => ({ ms: { analyze: Date.now() - t0 } });
  if (mime.startsWith('image/')) return { path: file, kind: 'image', ...ms() };
  if (mime.startsWith('video/')) {
    if (h.raw) return { path: file, kind: 'video', ...ms() };
    analyzing++;
    try {
      if (h.video === 'timeline') {
        try {
          const v = await analyzeVideo(file);
          console.log(`[upload] 视频时间线：${v.frames.length} 张帧（给模型 ${v.modelFrames.length} 张），旁白 ${v.transcript}`);
          return { path: file, kind: 'video', ...v, ...ms() };
        } catch (err) {
          console.warn('[upload] 视频分析失败，改成均匀截帧', (err as Error).message);
        }
      }
      return { path: file, kind: 'video', ...(await videoFrames(file)), ...ms() };
    } finally {
      analyzing--;
    }
  }
  return { path: file, kind: 'other', ...ms() };
}

function ffmpeg(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(findFfmpeg()!, args, { windowsHide: true });
    let stderr = '';
    p.stderr.on('data', (d) => (stderr = (stderr + d.toString()).slice(-8000)));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code: code ?? -1, stderr }));
  });
}

/** 均匀截取最多 8 张关键帧（长边不超过 1280），失败时不报错，只是没有帧 */
async function videoFrames(file: string): Promise<{ frames?: string[]; duration?: number }> {
  if (!findFfmpeg()) return {};
  try {
    // 没有输出文件时 ffmpeg 会报错退出，但 stderr 里有时长
    const probe = await ffmpeg(['-hide_banner', '-i', file]);
    const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(probe.stderr);
    const duration = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
    const dir = file.replace(/\.[^.\\/]+$/, '') + '-frames';
    fs.mkdirSync(dir, { recursive: true });
    const fps = duration > 0 ? FRAMES / duration : 1;
    const r = await ffmpeg([
      '-y', '-loglevel', 'error', '-i', file,
      '-vf', `fps=${fps.toFixed(6)},scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease`,
      '-frames:v', String(FRAMES), '-q:v', '4', path.join(dir, 'frame-%02d.jpg'),
    ]);
    if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').pop());
    const frames = fs
      .readdirSync(dir)
      .filter((n) => n.endsWith('.jpg'))
      .sort()
      .map((n) => path.join(dir, n));
    return { frames, duration: duration ? Math.round(duration * 10) / 10 : undefined };
  } catch (err) {
    console.warn('[upload] 视频截帧失败', (err as Error).message);
    return {};
  }
}
