// 网页静态文件：首页加版本号、压缩、ETag / 304、带对版本的长缓存
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { IMMUTABLE, pickEncoding, sendStatic, versionAssets } from './static';

test('首页：本站 js / css 都加上版本，别的不动', () => {
  const html = `<link rel="manifest" href="/manifest.webmanifest" /><link rel="icon" href="/icon.svg" />
<link rel="stylesheet" href="/style.css" /><link rel="stylesheet" href="/artifact/artifact.css" />
<script src="/app.js"></script><script src="/artifact/artifact.js"></script><script src="https://x.com/a.js"></script>`;
  const out = versionAssets(html, 'abc123def456');
  assert.match(out, /href="\/style\.css\?v=abc123def456"/);
  assert.match(out, /href="\/artifact\/artifact\.css\?v=abc123def456"/);
  assert.match(out, /src="\/app\.js\?v=abc123def456"/);
  assert.match(out, /src="\/artifact\/artifact\.js\?v=abc123def456"/);
  assert.match(out, /href="\/manifest\.webmanifest"/);
  assert.match(out, /href="\/icon\.svg"/);
  assert.match(out, /src="https:\/\/x\.com\/a\.js"/);
  assert.equal(versionAssets(html, ''), html, '本地开发（没有版本）不加');
});

test('真正的首页：所有脚本和样式表都带上版本', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const out = versionAssets(html, 'b1');
  const assets = [...out.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css)[^"]*)"/g)].map((m) => m[1]);
  assert.ok(assets.length >= 15, `找到 ${assets.length} 个`);
  for (const a of assets) assert.match(a, /\?v=b1$/, a);
});

test('Accept-Encoding：br 优先、gzip 其次、q=0 不算', () => {
  assert.equal(pickEncoding('gzip, deflate, br'), 'br');
  assert.equal(pickEncoding('gzip, deflate'), 'gzip');
  assert.equal(pickEncoding('br;q=0, gzip;q=0.5'), 'gzip');
  assert.equal(pickEncoding('identity'), null);
  assert.equal(pickEncoding(undefined), null);
});

type Get = (p: string, h?: Record<string, string>) => Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>;
async function withServer(fn: (get: Get, dir: string) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-'));
  fs.writeFileSync(path.join(dir, 'app.js'), 'console.log("hello");\n'.repeat(500));
  fs.writeFileSync(path.join(dir, 'index.html'), '<link rel="stylesheet" href="/style.css" /><script src="/app.js"></script>' + ' '.repeat(2000));
  fs.writeFileSync(path.join(dir, 'tiny.js'), 'x');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    sendStatic(req, res, url, path.join(dir, rel), {
      mime: rel.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
      build: 'b1',
      transform: rel === 'index.html' ? (b) => Buffer.from(versionAssets(b.toString(), 'b1')) : undefined,
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const get = (p: string, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      http.get({ port, path: p, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
  try {
    await fn(get, dir);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('压缩：收 br 发 br、收 gzip 发 gzip、都不收发原文；小文件不压', () =>
  withServer(async (get) => {
    const raw = await get('/app.js');
    assert.equal(raw.headers['content-encoding'], undefined);
    const br = await get('/app.js', { 'accept-encoding': 'gzip, deflate, br' });
    assert.equal(br.headers['content-encoding'], 'br');
    assert.equal(br.headers.vary, 'Accept-Encoding');
    assert.deepEqual(zlib.brotliDecompressSync(br.body), raw.body);
    assert.ok(br.body.length < raw.body.length / 5, `${br.body.length} / ${raw.body.length}`);
    const gz = await get('/app.js', { 'accept-encoding': 'gzip' });
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.deepEqual(zlib.gunzipSync(gz.body), raw.body);
    const tiny = await get('/tiny.js', { 'accept-encoding': 'gzip, br' });
    assert.equal(tiny.headers['content-encoding'], undefined);
    assert.equal(tiny.body.toString(), 'x');
  }));

test('缓存：带当前版本的长缓存；不带 / 旧版本 / 首页是 no-cache 但有 ETag，没变回 304', () =>
  withServer(async (get) => {
    assert.equal((await get('/app.js?v=b1')).headers['cache-control'], IMMUTABLE);
    assert.equal((await get('/app.js?v=old')).headers['cache-control'], 'no-cache');
    const plain = await get('/app.js');
    assert.equal(plain.headers['cache-control'], 'no-cache');
    assert.ok(plain.headers.etag);
    const again = await get('/app.js', { 'if-none-match': plain.headers.etag! });
    assert.equal(again.status, 304);
    assert.equal(again.body.length, 0);
    assert.equal((await get('/app.js', { 'if-none-match': '"nope"' })).status, 200);

    const home = await get('/', { 'accept-encoding': 'br' });
    assert.equal(home.headers['cache-control'], 'no-cache', '首页永远要问一下（版本号写在里面）');
    const html = zlib.brotliDecompressSync(home.body).toString();
    assert.match(html, /src="\/app\.js\?v=b1"/);
    assert.match(html, /href="\/style\.css\?v=b1"/);
    assert.equal((await get('/?v=b1')).headers['cache-control'], 'no-cache', '首页带了版本也不长缓存');
    assert.equal((await get('/', { 'if-none-match': home.headers.etag! })).status, 304);
  }));

test('文件改了：ETag 跟着变', () =>
  withServer(async (get, dir) => {
    const a = await get('/tiny.js');
    const file = path.join(dir, 'tiny.js');
    fs.writeFileSync(file, 'yy');
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    const b = await get('/tiny.js', { 'if-none-match': a.headers.etag! });
    assert.equal(b.status, 200);
    assert.equal(b.body.toString(), 'yy');
    assert.notEqual(b.headers.etag, a.headers.etag);
  }));
