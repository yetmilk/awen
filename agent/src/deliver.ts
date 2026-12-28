// 事项成品（report_status 的 deliverables）：检查路径、复制一份快照、压缩，交给 relay 显示在事项聊天里。
// - 只收事项工作目录里的文档、交互稿和媒体（解开符号链接后还在工作目录里；不收 .git 里的、SVG）；
// - 快照放在 agent/.local/deliverables/<日期>/<会话>-<内容哈希>/：分支合并、worktree 清理后也还在；
// - 图片压成长边 1600 的 JPEG（小的、模型能直接看的格式原样留；GIF 原样留才会动，太大的另截第一帧给模型看）；视频截封面、按“秘书能完整看视频”的办法挑帧写时间线，
//   再在后台转成 480p H.264 MP4（play.mp4，moov 前置，手机浏览器和 App 都能边下边播）。
// relay 按快照路径来取（read_file 的白名单里有这个目录）。
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DeliverItem, SessionEventBody } from '../../shared/protocol';
import { CHAT_FILE_MAX, REPORT_FILES_MAX, REPORT_HTML_MAX, officeFile, privateFile } from '../../shared/chatfiles';
import { mediaType } from '../../shared/media';
import { MODEL_IMAGE_MAX, sniffImage } from '../../shared/attachments';
import { findFfmpeg } from './preview';
import { probeMp4Meta, sniffDirectVideo } from './mp4meta';
import { analyzeVideo, probe } from './video';
import { inside } from './workspace';
import { LOCAL_DIR } from './appdir';

export const DELIVER_DIR = path.join(LOCAL_DIR, 'deliverables');

export const DELIVER = {
  /** 一次 report_status 最多交几件 */
  perReport: REPORT_FILES_MAX,
  /** 单个原文件最大 */
  fileMax: 300 * 1024 * 1024,
  /** 快照目录总大小、保留天数 */
  dirMax: 5 * 1024 ** 3,
  keepDays: 30,
  /** report_status 最多等多久（图片压缩、封面、挑帧）；视频压缩在后台接着做 */
  waitMs: 90_000,
};

const IMAGE_KEEP = 300 * 1024; // 小于这个、模型能直接看的图片不压缩
/** GIF 原样留（压成 JPEG 就不动了）的上限：和 relay 存副本的图片上限一样；更大的才压成静态 JPEG */
export const GIF_KEEP = 10 * 1024 * 1024;

export interface DeliverRequest {
  path: string;
  caption?: string;
  /** 交互稿（.html）的标题：同一事项里同标题再交就是新版本（不写就用 <title> 或文件名） */
  title?: string;
}

/** 交互稿（单文件 HTML）最大：和 relay 存一版的上限一样 */
export const HTML_MAX = REPORT_HTML_MAX;
const SOURCE_MAX = 2 * 1024 * 1024;

function ffmpeg(args: string[], timeoutMs = 10 * 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(findFfmpeg()!, args, { windowsHide: true });
    let err = '';
    const timer = setTimeout(() => p.kill(), timeoutMs);
    p.stderr.on('data', (d) => (err = (err + d.toString()).slice(-2000)));
    p.on('error', (e) => (clearTimeout(timer), reject(e)));
    p.on('close', (code) => (clearTimeout(timer), code === 0 ? resolve() : reject(new Error(`ffmpeg 退出码 ${code}：${err.trim().split('\n').pop()}`))));
  });
}

async function sha256(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 检查工人声明的一个文件，返回电脑上的真实路径和类型（不合格就抛异常，消息给工人看） */
export function checkDeliverable(cwd: string, p: string): { file: string; kind: 'image' | 'video' | 'html' | 'markdown' | 'file'; src?: 'tsx' | 'jsx' } {
  const file = inside(cwd, p);
  const st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st) throw new Error('文件不存在');
  if (!st.isFile()) throw new Error('不是文件');
  if (st.size === 0) throw new Error('文件是空的');
  const root = fs.realpathSync.native(cwd);
  const raw = path.resolve(cwd, p.trim());
  const requested = path.relative(cwd, raw);
  if (privateFile(path.relative(root, file)) || privateFile(requested.startsWith('..' + path.sep) ? path.relative(root, raw) : requested))
    throw new Error('不能交隐藏文件、密钥或配置文件');
  if (officeFile(file)) {
    if (st.size > CHAT_FILE_MAX) throw new Error(`办公文件太大（最大 ${CHAT_FILE_MAX / 1048576}MB）`);
    return { file, kind: 'file' };
  }
  if (st.size > DELIVER.fileMax) throw new Error(`文件太大（最大 ${DELIVER.fileMax / 1024 / 1024}MB）`);
  if (/\.html?$/i.test(file)) {
    if (st.size > HTML_MAX) throw new Error(`HTML 太大（交互稿最大 ${HTML_MAX / 1024 / 1024}MB，图片请内联或压小）`);
    return { file, kind: 'html' };
  }
  // Markdown 文档（.md / .markdown）：内容直接带给 relay 存盘，网页可直接排版阅读
  if (/\.(md|markdown)$/i.test(file)) {
    if (st.size > SOURCE_MAX) throw new Error(`Markdown 文档太大（最大 ${SOURCE_MAX / 1024 / 1024}MB）`);
    return { file, kind: 'markdown' };
  }
  // React 交互稿（单个 .tsx / .jsx）：源码带给 relay，relay 编译成 HTML（见 relay/src/tsxcompile.ts）
  const rx = /\.(tsx|jsx)$/i.exec(file);
  if (rx) {
    if (st.size > SOURCE_MAX) throw new Error(`源码太大（交互稿最大 ${SOURCE_MAX / 1024 / 1024}MB）`);
    return { file, kind: 'html', src: rx[1].toLowerCase() as 'tsx' | 'jsx' };
  }
  const mime = mediaType(file) ?? '';
  if (mime === 'image/svg+xml') throw new Error('SVG 不能作为成品显示，请导出成 PNG');
  if (mime.startsWith('image/')) return { file, kind: 'image' };
  if (mime.startsWith('video/')) return { file, kind: 'video' };
  throw new Error('只能交办公文件（如 PPTX、PDF、XLSX、DOCX）、图片或视频、Markdown 文档（.md），或者交互稿（单文件 HTML，或单个 React .tsx / .jsx）');
}

/** 正在后台压缩的视频（一次压一个） */
let videoQueue: Promise<void> = Promise.resolve();

/** 把视频压成 480p H.264 MP4（play.mp4），先写临时文件再改名：relay 看到文件就是完整的 */
export function queuePlayable(src: string, out: string): Promise<void> {
  const job = videoQueue.then(async () => {
    if (fs.existsSync(out)) return;
    const tmp = `${out}.${process.pid}.tmp`;
    try {
      await ffmpeg([
        '-y', '-nostats', '-loglevel', 'error', '-i', src,
        '-vf', "scale='if(gt(iw,ih),trunc(min(854,iw)/2)*2,-2)':'if(gt(iw,ih),-2,trunc(min(854,ih)/2)*2)',setsar=1",
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-maxrate', '450k', '-bufsize', '900k',
        '-pix_fmt', 'yuv420p', '-profile:v', 'main', '-c:a', 'aac', '-b:a', '48k', '-ac', '1',
        '-movflags', '+faststart', '-f', 'mp4', tmp,
      ], 60 * 60_000);
      fs.renameSync(tmp, out);
      console.log(`[deliver] 视频压缩好了：${out}（${Math.round(fs.statSync(out).size / 1024)} KB）`);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      console.warn('[deliver] 视频压缩失败', (err as Error).message);
      throw err;
    }
  });
  videoQueue = job.catch(() => {});
  return job;
}

async function prepareOne(cwd: string, sessionId: string, req: DeliverRequest, seen: Set<string>): Promise<DeliverItem | null> {
  const { file, kind, src } = checkDeliverable(cwd, req.path);
  const st = fs.statSync(file);
  const hash = await sha256(file);
  if (seen.has(hash)) return null;
  seen.add(hash);
  // 交互稿 / Markdown 文档：内容直接带给 relay（原电脑关机也能看），不用快照
  if (kind === 'html' || kind === 'markdown') {
    const title = String(req.title ?? '').trim().slice(0, 80);
    const caption = String(req.caption ?? '').trim().slice(0, 200);
    const content = fs.readFileSync(file, 'utf8');
    return {
      kind,
      name: path.relative(fs.realpathSync.native(cwd), file).replaceAll('\\', '/'),
      ...(title ? { title } : {}),
      ...(caption ? { caption } : {}),
      hash,
      size: st.size,
      ...(kind === 'html' ? { html: content, ...(src ? { src } : {}) } : { text: content }),
    };
  }
  const d = new Date();
  const dir = path.join(DELIVER_DIR, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, `${sessionId.replace(/[^\w-]/g, '').slice(0, 12) || 's'}-${hash.slice(0, 12)}`);
  fs.mkdirSync(dir, { recursive: true });
  // 同一内容再交一次（快照复用）：更新时间，免得按旧时间被清理掉
  const now = new Date();
  fs.utimesSync(dir, now, now);
  const ext = path.extname(file).toLowerCase().slice(0, 10);
  const name = path.relative(fs.realpathSync.native(cwd), file).replaceAll('\\', '/');
  const caption = String(req.caption ?? '').trim().slice(0, 200) || undefined;
  const base: DeliverItem = { kind, name, ...(caption ? { caption } : {}), hash, size: st.size };

  if (kind === 'file') {
    const out = path.join(dir, `file${ext}`);
    fs.copyFileSync(file, out);
    return { ...base, name: path.basename(file), path: out };
  }
  if (kind === 'image') {
    const head = Buffer.alloc(16);
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, head, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    const sniffed = sniffImage(head);
    // GIF（多半是动图）：原样留，网页里才会动；太大模型看不了的，另截第一帧给负责 AI 看（still）
    if (sniffed === 'image/gif' && st.size <= GIF_KEEP) {
      const out = path.join(dir, 'image.gif');
      fs.copyFileSync(file, out);
      if (st.size <= MODEL_IMAGE_MAX || !findFfmpeg()) return { ...base, path: out };
      const still = path.join(dir, 'still.jpg');
      if (!fs.existsSync(still)) {
        const tmp = `${still}.tmp.jpg`;
        try {
          await ffmpeg(['-y', '-loglevel', 'error', '-i', file, '-vf', "scale='min(1600,iw)':'min(1600,ih)':force_original_aspect_ratio=decrease", '-frames:v', '1', '-q:v', '4', tmp], 60_000);
          fs.renameSync(tmp, still);
        } catch (err) {
          // 截不出静态图也照样显示动图（负责 AI 只是看不到这张）
          fs.rmSync(tmp, { force: true });
          console.warn('[deliver] GIF 截第一帧失败', (err as Error).message);
          return { ...base, path: out };
        }
      }
      return { ...base, path: out, still };
    }
    // 模型能直接看、不大的原样留；别的（大图、BMP / AVIF、扩展名不对的）有 ffmpeg 就转成 JPEG
    if (sniffed && st.size <= IMAGE_KEEP) {
      const out = path.join(dir, `image${ext}`);
      fs.copyFileSync(file, out);
      return { ...base, path: out };
    }
    if (findFfmpeg()) {
      const out = path.join(dir, 'image.jpg');
      if (!fs.existsSync(out)) {
        const tmp = `${out}.tmp.jpg`;
        await ffmpeg(['-y', '-loglevel', 'error', '-i', file, '-vf', "scale='min(1600,iw)':'min(1600,ih)':force_original_aspect_ratio=decrease", '-frames:v', '1', '-q:v', '4', tmp], 60_000);
        fs.renameSync(tmp, out);
      }
      return { ...base, path: out };
    }
    if (!sniffed) throw new Error('这台电脑没有 ffmpeg，只能交 JPEG / PNG / GIF / WebP 图片');
    if (st.size > MODEL_IMAGE_MAX * 3) throw new Error('图片太大，这台电脑没有 ffmpeg 压不了');
    const out = path.join(dir, `image${ext}`);
    fs.copyFileSync(file, out);
    return { ...base, path: out };
  }

  if (!findFfmpeg()) {
    const directMime = sniffDirectVideo(file);
    if (!directMime) throw new Error('这台电脑没有 ffmpeg，无法转码此格式视频（请导出为标准 MP4 / WebM，或安装 ffmpeg）');
    const video = path.join(dir, `video${ext}`);
    if (!fs.existsSync(video)) fs.copyFileSync(file, video);
    const meta = directMime === 'video/mp4' ? probeMp4Meta(video) : {};
    return { ...base, path: video, play: video, ...meta };
  }
  const video = path.join(dir, `video${ext}`);
  if (!fs.existsSync(video)) fs.copyFileSync(file, video);
  const p = await probe(video);
  if (!p.width || !p.height) throw new Error('读不出视频画面（文件可能损坏）');
  const poster = path.join(dir, 'poster.jpg');
  if (!fs.existsSync(poster)) {
    const at = p.duration > 1 ? 0.5 : 0;
    await ffmpeg(['-y', '-loglevel', 'error', '-ss', String(at), '-i', video, '-frames:v', '1', '-vf', "scale='min(960,iw)':'min(960,ih)':force_original_aspect_ratio=decrease", '-q:v', '4', poster], 60_000);
  }
  const play = path.join(dir, 'play.mp4');
  queuePlayable(video, play).catch(() => {});
  let analysis: Partial<DeliverItem> = {};
  try {
    const v = await analyzeVideo(video, { asrWaitMs: 20_000 });
    analysis = { frames: v.frames, modelFrames: v.modelFrames, timeline: v.timeline, transcript: v.transcript };
  } catch (err) {
    console.warn('[deliver] 视频分析失败（照样显示，负责 AI 只看封面）', (err as Error).message);
  }
  return { ...base, path: video, poster, play, duration: Math.round(p.duration * 10) / 10, width: p.width, height: p.height, ...analysis };
}

/**
 * 处理工人声明的成品：最多 DELIVER.perReport 件，同一内容只算一次。合格的返回 items，不合格的写在 errors 里（给工人看）。
 * 总共最多等 DELIVER.waitMs，超时的那几件不交（视频压缩不算在内，后台接着做）。
 */
export async function prepareDeliverables(cwd: string, sessionId: string, reqs: DeliverRequest[]): Promise<{ items: DeliverItem[]; errors: string[] }> {
  const errors: string[] = [];
  const list = reqs.filter((r) => r && typeof r.path === 'string' && r.path.trim());
  if (list.length < reqs.length) errors.push('成品缺少文件路径');
  if (list.length > DELIVER.perReport) errors.push(`一次最多交 ${DELIVER.perReport} 件，后面 ${list.length - DELIVER.perReport} 件没收`);
  const seen = new Set<string>();
  const items: (DeliverItem | null)[] = [];
  const deadline = Date.now() + DELIVER.waitMs;
  for (const r of list.slice(0, DELIVER.perReport)) {
    const left = deadline - Date.now();
    if (left <= 0) {
      errors.push(`${r.path}：时间不够了，没收`);
      continue;
    }
    try {
      const one = prepareOne(cwd, sessionId, r, seen);
      one.catch(() => {});
      let timer: NodeJS.Timeout | undefined;
      try {
        items.push(await Promise.race([one, new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('处理超时')), left)))]));
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      errors.push(`${r.path}：${(err as Error).message}`);
    }
  }
  pruneDeliverables();
  return { items: items.filter((x): x is DeliverItem => !!x), errors };
}

/** 快照目录：超过保留天数、或总大小超了（删最旧的日期目录里的） */
export function pruneDeliverables(root = DELIVER_DIR, now = Date.now()) {
  try {
    const groups: { dir: string; t: number; size: number }[] = [];
    for (const day of fs.readdirSync(root)) {
      const dd = path.join(root, day);
      if (!fs.statSync(dd).isDirectory()) continue;
      for (const g of fs.readdirSync(dd)) {
        const gd = path.join(dd, g);
        const st = fs.statSync(gd);
        if (!st.isDirectory()) continue;
        let size = 0;
        const stack = [gd];
        while (stack.length) {
          const x = stack.pop()!;
          for (const e of fs.readdirSync(x, { withFileTypes: true })) {
            const f = path.join(x, e.name);
            if (e.isDirectory()) stack.push(f);
            else size += fs.statSync(f).size;
          }
        }
        groups.push({ dir: gd, t: st.mtimeMs, size });
      }
    }
    groups.sort((a, b) => b.t - a.t);
    let total = 0;
    for (const g of groups) {
      total += g.size;
      if (now - g.t > DELIVER.keepDays * 86400_000 || total > DELIVER.dirMax) fs.rmSync(g.dir, { recursive: true, force: true });
    }
    for (const day of fs.readdirSync(root)) {
      const dd = path.join(root, day);
      if (fs.statSync(dd).isDirectory() && !fs.readdirSync(dd).length) fs.rmdirSync(dd);
    }
  } catch {}
}

// 单条 WebSocket 消息最多 16 MiB。按 JSON 转义后的字节数分批，给事件外层留空间。
export function emitDeliveries(emit: (event: SessionEventBody) => void, result: { items: DeliverItem[]; errors: string[] }) {
  const errors = result.errors.slice(0, DELIVER.perReport + 1).map(x => x.slice(0, 600));
  const max = 15 * 1024 * 1024;
  let batch: DeliverItem[] = [];
  let bytes = 0;
  for (const item of result.items) {
    const size = Buffer.byteLength(JSON.stringify(item));
    if (size > max) {
      errors.push(`${item.name}：编码后超过传输上限，请压小文件`);
      continue;
    }
    if (bytes + size > max) {
      emit({ kind: 'deliver', items: batch });
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += size;
  }
  if (batch.length || errors.length) emit({ kind: 'deliver', items: batch, ...(errors.length ? { errors } : {}) });
}
