// 只读快速查询唯一能写的地方：把网上的文件（或一段文字）存进这次查询自己的临时目录（errand 的 save_file 工具）。
// - 目录：agent/.local/query-files/<日期>/<会话>/，留 7 天、总共最多 2GB；项目目录、别的地方一律写不了；
// - 下载由电脑端自己做（调 curl：认系统代理），只有 GET、只有 http(s)，工人传不了别的参数；
// - Claude 在 runner.ts 里用进程内 MCP 挂上，Codex / Gemini 走本轮的工具桥（askbridge.ts），三家一样。
// 存下的路径写在工具结果里，工人写进回复，Awen 用 post_message 的 files 发进聊天（sendfiles.ts）。
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { sniffImage } from '../../shared/attachments';
import type { BridgeTool, ToolResult } from './leadcodex';
import { LOCAL_DIR } from './appdir';

export const QUERY_DIR = path.join(LOCAL_DIR, 'query-files');

export const SAVE = {
  /** 单个文件最大 */
  fileMax: 100 * 1024 * 1024,
  /** 一次查询最多存几个 */
  perQuery: 20,
  /** 一个文件最多下多久（秒）；查询自己最多跑 5 分钟 */
  seconds: 120,
  keepDays: 7,
  dirMax: 2 * 1024 ** 3,
};

export const SAVE_TOOL: BridgeTool = {
  name: 'save_file',
  desc: '把网上的一个文件（图片、PDF、压缩包等）下载到这次查询的临时目录，或者把一段文字存成那里的一个文件。返回电脑上的完整路径、大小和类型。单个最大 100MB。',
  schema: {
    url: z.string().optional().describe('要下载的 http(s) 地址（文件本身的地址，不是它所在的网页）；和 text 二选一'),
    text: z.string().optional().describe('要存成文件的文字内容；和 url 二选一'),
    name: z.string().optional().describe('文件名，带扩展名（例如“算了吧-吉他谱-1.png”）；存文字时必填，下载时不写就用网址里的'),
    referer: z.string().optional().describe('图片所在网页的地址：有的网站没有它不给下载'),
  },
};

const pad = (n: number) => String(n).padStart(2, '0');
const mb = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
const IMG_EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };
const TYPE_EXT: Record<string, string> = { ...IMG_EXT, 'application/pdf': '.pdf', 'application/zip': '.zip', 'text/csv': '.csv', 'audio/mpeg': '.mp3', 'video/mp4': '.mp4' };

/** 只留文件名：去掉目录、系统不认的字符、开头的点 */
export function cleanName(name: string): string {
  const base = String(name ?? '').split(/[\\/]/).pop()!.replace(/[\x00-\x1f<>:"|?*]/g, '_').replace(/^[.\s]+/, '').trim();
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(base)?.[0] ?? '';
  return base ? [...base.slice(0, base.length - ext.length)].slice(0, 60).join('') + ext : '';
}

export function httpUrl(v: unknown): string {
  let u: URL;
  try {
    u = new URL(String(v ?? '').trim());
  } catch {
    throw new Error('url 不是完整的网址');
  }
  if (u.href.length > 4000) throw new Error('网址太长');
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只能下载 http / https 的地址');
  return u.href;
}

function curl(args: string[], tmp: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    // -q：不读用户的 .curlrc（里面可能有写文件、带账号的参数）
    const p = spawn('curl', ['-q', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let out = '';
    let err = '';
    let big = false;
    // 旧版 curl 的 --max-filesize 管不到没写长度的下载，自己盯着
    const watch = setInterval(() => {
      if ((fs.statSync(tmp, { throwIfNoEntry: false })?.size ?? 0) <= SAVE.fileMax) return;
      big = true;
      p.kill();
    }, 500);
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-1000)));
    p.on('error', (e) => reject((e as NodeJS.ErrnoException).code === 'ENOENT' ? new Error('这台电脑没有 curl，下载不了') : e));
    p.on('close', (code) => (clearInterval(watch), code === 0 ? resolve(out) : reject(new Error(big || code === 63 ? '文件太大' : err.trim().split('\n').pop() || `curl 退出码 ${code}`))));
  });
}

/** 重名的加 -2、-3 */
function freshPath(dir: string, name: string): string {
  const ext = path.extname(name);
  let f = path.join(dir, name);
  for (let i = 2; fs.existsSync(f); i++) f = path.join(dir, `${name.slice(0, name.length - ext.length)}-${i}${ext}`);
  return f;
}

export function queryDir(sessionId: string, now = new Date()): string {
  return path.join(QUERY_DIR, `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, sessionId.replace(/[^\w-]/g, '').slice(0, 36) || 's');
}

/** 下载一个文件到 dir（name 不写就用网址里的，重名加 -2）。note：大小、类型和提醒，接在“（”后面 */
export async function downloadFile(a: Record<string, unknown>, dir: string, name = '', signal?: AbortSignal): Promise<{ file: string; note: string }> {
  const url = httpUrl(a.url);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.part-${crypto.randomBytes(6).toString('hex')}`);
  try {
    const meta = await curl([
      '-sSL', '--fail', '--globoff', '--proto', '=http,https', '--proto-redir', '=http,https', '--max-redirs', '8',
      '--connect-timeout', '20', '--max-time', String(SAVE.seconds), '--max-filesize', String(SAVE.fileMax),
      '-A', 'Mozilla/5.0 (compatible; Awen)', ...(a.referer ? ['-e', httpUrl(a.referer)] : []),
      '-o', tmp, '-w', '%{content_type}', '--url', url,
    ], tmp, signal);
    const size = fs.statSync(tmp, { throwIfNoEntry: false })?.size ?? 0;
    if (!size) throw new Error('下载到的是空文件');
    if (size > SAVE.fileMax) throw new Error('文件太大');
    const head = Buffer.alloc(16);
    const fd = fs.openSync(tmp, 'r');
    try {
      fs.readSync(fd, head, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    const type = sniffImage(head) ?? (meta.split(';')[0].trim().toLowerCase() || '类型不明');
    let last = '';
    try {
      last = decodeURIComponent(new URL(url).pathname);
    } catch {}
    name ||= cleanName(last) || 'file';
    if (IMG_EXT[type] ? !/\.(jpe?g|png|gif|webp)$/i.test(name) : !path.extname(name)) name += TYPE_EXT[type] ?? '';
    const file = freshPath(dir, name);
    fs.renameSync(tmp, file);
    return { file, note: `${mb(size)}，${type}）${type === 'text/html' ? '。注意：拿到的是一个网页，不是图片或文件本身' : ''}` };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** 这一次查询的 save_file：dir 用到才建 */
export function querySaver(sessionId: string, signal?: AbortSignal): (a: Record<string, unknown>) => Promise<ToolResult> {
  const dir = queryDir(sessionId);
  let count = 0;
  const save = async (a: Record<string, unknown>): Promise<ToolResult> => {
    const text = typeof a.text === 'string' && a.text ? a.text : undefined;
    if (!!text === !!a.url) throw new Error('url 和 text 写一个');
    if (count >= SAVE.perQuery) throw new Error(`一次查询最多存 ${SAVE.perQuery} 个文件`);
    let name = cleanName(String(a.name ?? ''));
    pruneQueryFiles();
    if (text) {
      if (!name) throw new Error('存文字时要写 name（带扩展名）');
      count++;
      fs.mkdirSync(dir, { recursive: true });
      const file = freshPath(dir, name);
      fs.writeFileSync(file, text, { flag: 'wx' });
      return { text: `已存到 ${file}（${mb(Buffer.byteLength(text))}）` };
    }
    httpUrl(a.url);
    count++;
    const r = await downloadFile(a, dir, name, signal);
    return { text: `已存到 ${r.file}（${r.note}` };
  };
  return (a) => save(a).catch((err) => ({ text: `没存成：${(err as Error).message}`, isError: true }));
}

/** 清掉过期的、总量超了的（按查询目录算，旧的先删） */
export function pruneQueryFiles(root = QUERY_DIR, now = Date.now()) {
  const dirs = (d: string) => {
    try {
      return fs.readdirSync(d, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => path.join(d, x.name));
    } catch {
      return [];
    }
  };
  const groups: { dir: string; t: number; size: number }[] = [];
  for (const dir of dirs(root).flatMap(dirs)) {
    try {
      const size = fs.readdirSync(dir).reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0);
      groups.push({ dir, t: fs.statSync(dir).mtimeMs, size });
    } catch {}
  }
  let total = 0;
  for (const g of groups.sort((a, b) => b.t - a.t)) {
    total += g.size;
    if (now - g.t > SAVE.keepDays * 86400_000 || total > SAVE.dirMax) fs.rmSync(g.dir, { recursive: true, force: true });
  }
  for (const day of dirs(root)) {
    try {
      if (!fs.readdirSync(day).length) fs.rmdirSync(day);
    } catch {}
  }
}
