// Awen 往聊天里发电脑上的文件（post_message 的 files）：relay 问这台电脑（send_files），这里核对能不能发、留一份快照，relay 再来取。
// 能发的：
// - Awen 自己的目录：查询存下的（savefile.ts）、用户上传的、事项交的成品、事项的工作目录；
// - 接进来的项目目录和普通对话的目录；
// - 用户这一轮亲口写出完整路径的那个文件（named，relay 按用户打的字核对）。
// 前两类里隐藏文件 / 隐藏目录（.env、.git、.claude…）和密钥类文件不发。符号链接解开后还得在这些目录里。
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DeliverItem, SendFileReq } from '../../shared/protocol';
import { privateFile, CHAT_FILE_MAX, CHAT_FILES_MAX, CHAT_IMAGE_MAX } from '../../shared/chatfiles';
import { mediaType } from '../../shared/media';
import { sniffImage } from '../../shared/attachments';
import { CHAT_PROJECT, type AgentConfig } from './config';
import { awenHome } from './datahome';
import { DELIVER_DIR, pruneDeliverables, queuePlayable } from './deliver';
import { findFfmpeg } from './preview';
import { probeMp4Meta, sniffDirectVideo } from './mp4meta';
import { QUERY_DIR, cleanName } from './savefile';
import { UPLOAD_DIR } from './upload';
import { localFile, oldLocalDirs } from './appdir';
import { probe } from './video';
import { inside } from './workspace';

const EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };

export const sendRoots = (cfg: Pick<AgentConfig, 'projects'>) => [QUERY_DIR, UPLOAD_DIR, DELIVER_DIR, ...oldLocalDirs().flatMap((d) => ['query-files', 'uploads', 'deliverables'].map((n) => path.join(d, n))), path.join(awenHome(), 'wt'), CHAT_PROJECT.path, ...cfg.projects.map((p) => p.path)];

/** 核对一个路径能不能发，返回真实路径 */
export function checkSendable(roots: string[], p: string, named = false): string {
  const raw = String(p ?? '').trim();
  const abs = localFile(/^~[\\/]/.test(raw) ? path.join(os.homedir(), raw.slice(2)) : raw);
  if (!path.isAbsolute(abs) || abs.includes('\0') || /^[\\/]{2}/.test(abs)) throw new Error('要写电脑上的完整路径');
  const st = fs.statSync(abs, { throwIfNoEntry: false });
  if (!st) throw new Error('文件不存在');
  if (!st.isFile()) throw new Error('不是文件');
  if (!st.size) throw new Error('文件是空的');
  if (st.size > CHAT_FILE_MAX) throw new Error(`文件太大（最大 ${CHAT_FILE_MAX / 1048576}MB）`);
  if (named) return fs.realpathSync.native(abs);
  for (const root of roots) {
    let file: string;
    let rel: string;
    try {
      file = inside(root, abs);
      rel = path.relative(fs.realpathSync.native(root), file);
    } catch {
      continue;
    }
    if (privateFile(rel)) throw new Error('隐藏文件、密钥和配置类文件不发（用户自己在消息里写出完整路径的可以）');
    return file;
  }
  throw new Error('不在能发的目录里：能发查询存下的、事项工作目录和项目目录里的、用户上传的文件，以及用户自己在消息里写出完整路径的文件');
}

function ffmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(findFfmpeg()!, ['-y', '-loglevel', 'error', ...args], { windowsHide: true, stdio: 'ignore', timeout: 15_000 });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg 退出码 ${code}`))));
  });
}

function headOf(file: string): Buffer {
  const head = Buffer.alloc(16);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, head, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  return head;
}

async function sha256(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(file)) h.update(c as Buffer);
  return h.digest('hex');
}

async function prepare(file: string, req: SendFileReq): Promise<DeliverItem> {
  const hash = await sha256(file);
  const day = new Date().toLocaleDateString('sv');
  const dir = path.join(DELIVER_DIR, day, `chat-${hash.slice(0, 16)}`);
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(file).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10);
  let name = cleanName(req.name || '') || path.basename(file);
  if (!path.extname(name)) name += ext;
  const caption = String(req.caption ?? '').trim().slice(0, 200);
  const base = { name, ...(caption ? { caption } : {}), hash, size: fs.statSync(file).size };
  const renamed = (e: string) => name.replace(/\.[^.]*$/, '') + e;
  const mime = mediaType(file) ?? '';
  const pic = sniffImage(headOf(file));

  if (pic || (mime.startsWith('image/') && mime !== 'image/svg+xml')) {
    if (!pic && /^\s*<(!doctype|html|\?xml|head)/i.test(headOf(file).toString('latin1'))) throw new Error('扩展名是图片，内容却是网页');
    if (pic && base.size <= CHAT_IMAGE_MAX) {
      const out = path.join(dir, `image${EXT[pic]}`);
      fs.copyFileSync(file, out);
      return { ...base, kind: 'image', path: out, name: (mediaType(name) === pic ? name : renamed(EXT[pic])) };
    }
    // 太大的、浏览器不一定认的格式：转成 JPEG；转不了就当普通文件发
    if (findFfmpeg()) {
      const out = path.join(dir, 'image.jpg');
      try {
        if (!fs.existsSync(out)) {
          await ffmpeg(['-i', file, '-vf', "scale='min(3000,iw)':'min(3000,ih)':force_original_aspect_ratio=decrease", '-frames:v', '1', '-q:v', '3', `${out}.tmp.jpg`]);
          fs.renameSync(`${out}.tmp.jpg`, out);
        }
        return { ...base, kind: 'image', path: out, name: renamed('.jpg') };
      } catch {
        fs.rmSync(`${out}.tmp.jpg`, { force: true });
      }
    }
  }
  if (mime.startsWith('video/')) {
    if (findFfmpeg()) {
      const p = await probe(file).catch(() => undefined);
      if (p?.width && p.height) {
        const video = path.join(dir, `video${ext}`);
        const poster = path.join(dir, 'poster.jpg');
        const play = path.join(dir, 'play.mp4');
        if (!fs.existsSync(video)) fs.copyFileSync(file, video);
        if (!fs.existsSync(poster)) await ffmpeg(['-ss', p.duration > 1 ? '0.5' : '0', '-i', video, '-frames:v', '1', '-vf', "scale='min(960,iw)':'min(960,ih)':force_original_aspect_ratio=decrease", '-q:v', '4', poster]).catch(() => {});
        queuePlayable(video, play).catch(() => {});
        return { ...base, kind: 'video', path: video, play, ...(fs.existsSync(poster) ? { poster } : {}), duration: Math.round(p.duration * 10) / 10, width: p.width, height: p.height };
      }
    } else {
      const directMime = sniffDirectVideo(file);
      if (directMime) {
        const video = path.join(dir, `video${ext}`);
        if (!fs.existsSync(video)) fs.copyFileSync(file, video);
        const meta = directMime === 'video/mp4' ? probeMp4Meta(video) : {};
        return { ...base, kind: 'video', path: video, play: video, ...meta };
      }
    }
  }
  const out = path.join(dir, `file${ext}`);
  fs.copyFileSync(file, out);
  return { ...base, kind: 'file', path: out };
}

/** relay 要发的几个文件：都合格才给 items；有不合格的说清哪个、为什么（missing：这台电脑上没有，relay 换一台电脑问） */
export async function prepareSend(cfg: Pick<AgentConfig, 'projects'>, reqs: SendFileReq[], roots = sendRoots(cfg)): Promise<{ items: DeliverItem[]; errors: string[]; missing?: boolean }> {
  const list = (Array.isArray(reqs) ? reqs : []).slice(0, CHAT_FILES_MAX);
  const files: string[] = [];
  const errors: string[] = [];
  let missing = false;
  for (const r of list) {
    try {
      files.push(checkSendable(roots, r.path, r.named === true));
    } catch (err) {
      const why = (err as Error).message;
      missing ||= why === '文件不存在';
      errors.push(`${r.path}：${why}`);
    }
  }
  if (errors.length) return { items: [], errors, ...(missing ? { missing } : {}) };
  const items: DeliverItem[] = [];
  for (const [i, r] of list.entries()) {
    try {
      items.push(await prepare(files[i], r));
    } catch (err) {
      errors.push(`${r.path}：${(err as Error).message}`);
    }
  }
  pruneDeliverables();
  return { items: errors.length ? [] : items, errors };
}
