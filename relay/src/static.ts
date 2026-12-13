// 网页的静态文件（/app.js、/style.css……）：压缩 + 缓存。
//
// 以前每个文件都是原样发、`cache-control: no-cache` 又不带 ETag / Last-Modified：浏览器没法用缓存，
// 每次打开 / 刷新都把约 790KB 全部重新下载一遍（手机连 VPS 实测 ~27KB/s，要将近 30 秒，期间先卡住、再白屏）。现在：
// - 首页里所有本站的 js / css 地址都带上版本（?v=<commit 前 12 位>）；带对了当前版本的请求按“永不变”长缓存（immutable），
//   同一版本再打开时一个字节都不用下载；版本变了地址就变，自然拿到新的。
// - 其余请求（首页、不带版本的、带旧版本的）仍是 no-cache，但带 ETag：没变就回 304，不重发内容。
// - 文字类文件按浏览器支持发 br / gzip（约小到 1/4），压缩结果按文件修改时间缓存在内存里，不重复压。
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.svg', '.txt', '.map', '.mjs']);
export const IMMUTABLE = 'public, max-age=31536000, immutable';

interface Entry {
  mtimeMs: number;
  size: number;
  body: Buffer;
  etag: string;
  br?: Buffer;
  gz?: Buffer;
}
const cache = new Map<string, Entry>();

/** 首页：本站的 js / css 地址都带上版本，?v= 已经有的不动 */
export function versionAssets(html: string, build: string): string {
  if (!build) return html;
  return html.replace(/((?:src|href)="\/[\w./-]+\.(?:js|css))(")/g, `$1?v=${build}$2`);
}

/** 浏览器收什么压缩：br 优先，其次 gzip（q=0 当不收） */
export function pickEncoding(accept: string | string[] | undefined): 'br' | 'gzip' | null {
  const ok = new Set<string>();
  for (const part of String(accept ?? '').toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map((s) => s.trim());
    const q = params.find((p) => p.startsWith('q='));
    if (name && !(q && Number(q.slice(2)) === 0)) ok.add(name);
  }
  if (ok.has('br')) return 'br';
  if (ok.has('gzip')) return 'gzip';
  return null;
}

function entry(file: string, transform?: (buf: Buffer) => Buffer): Entry {
  const st = fs.statSync(file);
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;
  const body = transform ? transform(fs.readFileSync(file)) : fs.readFileSync(file);
  const etag = `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 22)}"`;
  const e: Entry = { mtimeMs: st.mtimeMs, size: st.size, body, etag };
  cache.set(file, e);
  return e;
}

/**
 * 发一个静态文件。build：当前版本（commit 前 12 位，没有就是本地开发）；
 * transform：发之前改内容（首页加版本号等），结果和压缩一起缓存——同一个文件的 transform 必须每次结果一样。
 */
export function sendStatic(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  file: string,
  opts: { mime: string; build?: string; headers?: Record<string, string>; transform?: (buf: Buffer) => Buffer },
) {
  const e = entry(file, opts.transform);
  const ext = path.extname(file);
  const v = url.searchParams.get('v');
  const versioned = !!opts.build && v === opts.build && ext !== '.html';
  const headers: Record<string, string | number> = {
    'content-type': opts.mime,
    'cache-control': versioned ? IMMUTABLE : 'no-cache',
    etag: e.etag,
    ...(opts.headers ?? {}),
  };
  const compressible = COMPRESSIBLE.has(ext) && e.body.length > 1024;
  if (compressible) headers.vary = 'Accept-Encoding';
  const inm = req.headers['if-none-match'];
  if (inm && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === e.etag)) {
    delete headers['content-type'];
    res.writeHead(304, headers);
    return res.end();
  }
  let body = e.body;
  const enc = compressible ? pickEncoding(req.headers['accept-encoding']) : null;
  if (enc === 'br') {
    if (!e.br) {
      // 最高压缩（q11）压 app.js 要几百毫秒：先用快的（q5，几毫秒，大小只差一成）顶上，后台压好了再换
      e.br = zlib.brotliCompressSync(e.body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } });
      zlib.brotliCompress(e.body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }, (err, out) => {
        if (!err && cache.get(file) === e) e.br = out;
      });
    }
    body = e.br;
  } else if (enc === 'gzip') body = e.gz ??= zlib.gzipSync(e.body, { level: 9 });
  if (enc) headers['content-encoding'] = enc;
  headers['content-length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}
