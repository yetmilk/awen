import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { promises as disk } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ServerResponse } from 'node:http';

// Only derived files survive a restart. Capabilities stay short-lived and in memory.
let root = '';
const MB = 1024 * 1024;
const tickets = new Map<string, { key: string; pages: number; expires: number }>();
export const presentation = (name: string) => /\.pptx?$/i.test(name);

// One conversion or rasterizer at a time, including source staging. No unbounded backlog.
let tail = Promise.resolve();
let pending = 0;
async function serial<T>(fn: () => Promise<T>) {
  if (pending >= 32) throw new Error('busy');
  pending++;
  const task = tail.then(fn);
  tail = task.then(
    () => {},
    () => {},
  );
  try {
    return await task;
  } finally {
    pending--;
  }
}

async function run(cwd: string, bin: string, ...args: string[]) {
  const linux = process.platform === 'linux';
  const env = {
    PATH: process.env.PATH,
    HOME: linux ? '/work' : cwd,
    FONTCONFIG_FILE: linux ? undefined : process.env.FONTCONFIG_FILE,
    LANG: linux ? 'C.UTF-8' : 'zh_CN.UTF-8',
    SAL_USE_VCLPLUGIN: linux ? 'svp' : undefined,
    MAX_CONCURRENCY: '1',
  };
  // Never give an uploaded presentation network access, relay credentials or the data directory.
  if (linux) {
    args = [
      '--as=805306368',
      '--fsize=104857600',
      '--cpu=40',
      '--',
      'bwrap',
      '--unshare-all',
      '--die-with-parent',
      '--ro-bind',
      '/usr',
      '/usr',
      '--ro-bind',
      '/etc/fonts',
      '/etc/fonts',
      '--ro-bind',
      '/etc/libreoffice',
      '/etc/libreoffice',
      '--ro-bind-try',
      '/var/cache/fontconfig',
      '/var/cache/fontconfig',
      '--symlink',
      'usr/bin',
      '/bin',
      '--symlink',
      'usr/lib',
      '/lib',
      '--symlink',
      'usr/lib64',
      '/lib64',
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--size',
      '134217728',
      '--tmpfs',
      '/tmp',
      '--bind',
      cwd,
      '/work',
      '--chdir',
      '/work',
      bin,
      ...args,
    ];
    bin = 'prlimit';
  }
  return new Promise<string>((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let diagnostic = '';
    child.stderr.on('data', (chunk) => {
      if (diagnostic.length < 1024) diagnostic += chunk;
    });
    child.stdout.on('data', (chunk) => {
      if (output.length < 65536) output += chunk;
    });
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {}
    }, 45000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(output);
      else {
        if (process.env.SLIDES_DIAGNOSTICS === '1') console.warn(code, diagnostic);
        reject(new Error('conversion failed'));
      }
    });
  });
}

// Restore LRU order once, inside the serial queue. Page count travels with the
// atomically renamed PDF, so a restart never needs another conversion or pdfinfo.
let restored = false;
async function restoreCache() {
  root = path.resolve(process.env.DATA_DIR ?? './data', 'slides-cache');
  await disk.mkdir(root, { recursive: true, mode: 0o700 });
  const entries = [];
  for (const name of await disk.readdir(root)) {
    const file = path.join(root, name);
    if (name.startsWith('job-')) {
      await disk.rm(file, { recursive: true, force: true });
      continue;
    }
    const match = /^([a-f0-9]{64})-(\d+)\.(pdf|jpg)$/.exec(name);
    if (!match) continue;
    const stat = await disk.lstat(file);
    if (stat.isFile()) entries.push({ file, stat, match });
  }
  files.clear();
  counts.clear();
  used = 0;
  for (const { file, stat, match } of entries.sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs)) {
    files.set(file, stat.size);
    used += stat.size;
    if (match[3] === 'pdf') counts.set(match[1], Number(match[2]));
  }
  await trim();
  restored = true;
}

const counts = new Map<string, number>();
const files = new Map<string, number>();
let used = 0;
async function touch(file: string) {
  const size = files.get(file);
  if (size === undefined) {
    const bytes = (await disk.stat(file)).size;
    files.set(file, bytes);
    used += bytes;
  } else {
    const now = new Date();
    await disk.utimes(file, now, now);
    files.delete(file);
    files.set(file, size);
  }
  await trim();
}

async function trim() {
  while (used > 256 * MB || files.size > 4096) {
    const oldest = files.keys().next().value!;
    await disk.rm(oldest, { force: true });
    used -= files.get(oldest)!;
    files.delete(oldest);
    if (oldest.endsWith('.pdf')) counts.delete(path.basename(oldest).split('-')[0]);
  }
}

async function job<T>(fn: (dir: string) => Promise<T>) {
  return serial(async () => {
    if (!restored) await restoreCache();
    const dir = await disk.mkdtemp(path.join(root, 'job-'));
    try {
      return await fn(dir);
    } finally {
      await disk.rm(dir, { recursive: true, force: true });
    }
  });
}

function reply(res: ServerResponse, data: object, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

export async function slides(res: ServerResponse, name: string, source: string | AsyncIterable<Buffer>) {
  try {
    const result = await job(async (dir) => {
      if (res.destroyed) throw new Error('closed');
      const hash = createHash('sha256');
      const input = /x$/i.test(name) ? 'deck.pptx' : 'deck.ppt';
      const out = await disk.open(path.join(dir, input), 'wx+');
      let size = 0;
      try {
        for await (const chunk of typeof source === 'string' ? fs.createReadStream(source) : source) {
          size += chunk.length;
          if (size > 100 * MB) throw new Error('size');
          hash.update(chunk);
          await out.writeFile(chunk);
        }
        // Impress can silently import damaged files as plain text. Check the container first.
        const magic = Buffer.alloc(8);
        await out.read(magic, 0, 8, 0);
        if (input === 'deck.pptx' ? magic.readUInt32BE() !== 0x504b0304 : magic.toString('hex') !== 'd0cf11e0a1b11ae1')
          throw new Error('invalid format');
      } finally {
        await out.close();
      }
      const key = hash.digest('hex');
      let pages = counts.get(key);
      const hit = !!pages;
      if (!hit) {
        const profile = process.platform === 'linux' ? 'file:///tmp/profile' : pathToFileURL(path.join(dir, 'profile')).href;
        await run(
          dir,
          'soffice',
          '-env:UserInstallation=' + profile,
          '--headless',
          '--norestore',
          '--convert-to',
          'pdf:impress_pdf_Export',
          '--outdir',
          '.',
          input,
        );

        const info = await run(dir, 'pdfinfo', 'deck.pdf');
        pages = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1]);
      }
      if (!pages || pages > 1000) throw new Error('invalid');
      const pdf = path.join(root, key + '-' + pages + '.pdf');
      if (!hit) await disk.rename(path.join(dir, 'deck.pdf'), pdf);
      await touch(pdf);
      counts.set(key, pages);
      const token = randomBytes(24).toString('hex');
      while (tickets.size >= 1024) tickets.delete(tickets.keys().next().value!);
      tickets.set(token, { key, pages, expires: Date.now() + 3600000 });
      return { pages, token, hit };
    });
    reply(res, result);
  } catch (err) {
    if ((err as Error).message === 'busy') return reply(res, {}, 503);
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    res.setHeader?.('X-Preview-Retry', 'no');
    reply(res, { error: missing ? '预览工具暂不可用，请下载原文件' : '暂时无法预览，请稍后重试或下载原文件' }, 503);
  }
}

export async function slidePage(res: ServerResponse, url: URL) {
  const ticket = tickets.get(url.searchParams.get('ticket') || '');
  const n = Number(url.searchParams.get('page'));
  if (!ticket || ticket.expires <= Date.now() || !Number.isInteger(n) || n < 1 || n > ticket.pages) return reply(res, {}, 403);
  try {
    const bytes = await job(async (dir) => {
      if (res.destroyed) throw new Error('closed');
      if (!counts.has(ticket.key)) return null;
      const jpg = path.join(root, ticket.key + '-' + n + '.jpg');
      const pdf = path.join(root, ticket.key + '-' + ticket.pages + '.pdf');
      await touch(pdf);
      if (!fs.existsSync(jpg)) {
        await disk.link(pdf, path.join(dir, 'deck.pdf'));
        await run(
          dir,
          'pdftoppm',
          '-f',
          String(n),
          '-l',
          String(n),
          '-singlefile',
          '-scale-to',
          '2048',
          '-jpeg',
          '-jpegopt',
          'quality=90',
          'deck.pdf',
          'page',
        );
        await disk.rename(path.join(dir, 'page.jpg'), jpg);
      }
      await touch(jpg);
      return disk.readFile(jpg);
    });
    if (!bytes) return reply(res, {}, 403); // evicted PDF: reopen the authorized source
    res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600' });
    res.end(bytes);
  } catch {
    reply(res, {}, 503);
  }
}
