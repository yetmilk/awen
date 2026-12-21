// 真浏览器检查（本机 Chrome，无头）：上传前处理 mediaprep.js
// 大视频转 720p H.264（竖屏、带旋转元数据的手机视频转出来是正的、声音还在、小很多）、小视频 / 480p / original:true 原样、
// 大图缩到 2048 以内、小图 / GIF 原样、坏文件回原文件不抛错、进度回调递增；打印转码耗时和大小（含 4 倍 CPU 降速粗估手机）。
// 不起 relay：自己用一个小静态服务器托管 relay/public，测试素材用 ffmpeg 现生成到临时目录。
// 用法（在仓库根目录）：node relay/test/ui-mediaprep.mjs
//   CHROME=Chrome 可执行文件路径（默认 macOS 的 Google Chrome），FFMPEG / FFPROBE（默认 /opt/homebrew/bin 下的），
//   PLAYWRIGHT=playwright-core 目录（默认 ~/.cache/delivery-skills/node_modules/playwright-core）
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUB = path.resolve(HERE, '../public');
const FFMPEG = process.env.FFMPEG || '/opt/homebrew/bin/ffmpeg';
const FFPROBE = process.env.FFPROBE || '/opt/homebrew/bin/ffprobe';
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PW = process.env.PLAYWRIGHT || path.join(os.homedir(), '.cache/delivery-skills/node_modules/playwright-core');
const { chromium } = createRequire(import.meta.url)(PW);

let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const MB = (n) => (n / 1024 / 1024).toFixed(1) + 'MB';

// ---------- 生成素材 ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-mediaprep-'));
const IN = path.join(tmp, 'in');
const OUT = path.join(tmp, 'out');
fs.mkdirSync(IN);
fs.mkdirSync(OUT);
const ff = (...args) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
const probe = (f) => JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', f]).toString());
const x264 = (bps) => ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-b:v', bps, '-maxrate', bps, '-bufsize', bps];
const aac = ['-c:a', 'aac', '-b:a', '128k'];
const noisy = (s, r, d) => ['-f', 'lavfi', '-i', `testsrc2=s=${s}:r=${r}:d=${d}`, '-f', 'lavfi', '-i', `sine=f=440:d=${d}`, '-vf', 'noise=alls=25:allf=t', '-shortest'];
const t0 = Date.now();
// a) 30 秒 1080x1920 竖屏，约 38MB
ff(...noisy('1080x1920', 30, 30), ...x264('11M'), ...aac, path.join(IN, 'big.mp4'));
// b) 手机式：画面横着存 1920x1080 + 旋转 90° 元数据（显示是竖的）
ff(...noisy('1920x1080', 30, 10), ...x264('10M'), ...aac, path.join(tmp, 'land.mp4'));
ff('-display_rotation:v:0', '90', '-i', path.join(tmp, 'land.mp4'), '-c', 'copy', path.join(IN, 'rot.mp4'));
// c) 小视频 480p（不大，原样）；d) 640x360 但码率高、超过 8MB（已是 ≤720p，原样）
ff(...noisy('854x480', 30, 5), ...x264('2M'), ...aac, path.join(IN, 'small480.mp4'));
ff(...noisy('640x360', 30, 10), ...x264('9M'), ...aac, path.join(IN, 'hi360.mp4'));
// e) 4000x3000 带噪点的 JPEG（约 6MB）、小 PNG、GIF
ff('-f', 'lavfi', '-i', 'testsrc2=s=4000x3000', '-vf', 'noise=alls=60', '-frames:v', '1', '-q:v', '3', path.join(IN, 'photo.jpg'));
ff('-f', 'lavfi', '-i', 'testsrc2=s=300x200', '-frames:v', '1', path.join(IN, 'small.png'));
ff('-f', 'lavfi', '-i', 'testsrc2=s=200x150:r=10:d=1', path.join(IN, 'anim.gif'));
// f) 坏文件：随机字节冒充 mp4；被截断的大视频（moov 在尾部，没了）
fs.writeFileSync(path.join(IN, 'corrupt.mp4'), Buffer.from(Array.from({ length: 10 * 1024 * 1024 }, () => (Math.random() * 256) | 0)));
fs.writeFileSync(path.join(IN, 'trunc.mp4'), fs.readFileSync(path.join(IN, 'big.mp4')).subarray(0, 12 * 1024 * 1024));
console.log(`素材生成 ${Date.now() - t0}ms，big.mp4 ${MB(fs.statSync(path.join(IN, 'big.mp4')).size)}，rot.mp4 ${MB(fs.statSync(path.join(IN, 'rot.mp4')).size)}，photo.jpg ${MB(fs.statSync(path.join(IN, 'photo.jpg')).size)}`);

// ---------- 静态服务器：/ → relay/public，/in/ → 素材，POST /out/ → 收结果 ----------
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif' };
const libHits = [];
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (req.method === 'POST' && u.startsWith('/out/')) {
    const w = fs.createWriteStream(path.join(OUT, path.basename(u)));
    req.pipe(w);
    w.on('finish', () => res.end('ok'));
    return;
  }
  if (u === '/test.html') {
    res.setHeader('content-type', 'text/html');
    return res.end('<!doctype html><meta charset="utf-8"><body><script src="/mediaprep.js"></script></body>');
  }
  const f = u.startsWith('/in/') ? path.join(IN, path.basename(u)) : path.join(PUB, path.normalize(u));
  if (!f.startsWith(PUB) && !f.startsWith(IN)) return res.writeHead(403).end();
  if (u.includes('mediabunny')) libHits.push(u);
  fs.stat(f, (e, st) => {
    if (e || !st.isFile()) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'content-length': st.size });
    fs.createReadStream(f).pipe(res);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('页面错误', e.message));
  await page.goto(`${base}/test.html`);

  // 在页面里处理一个素材，结果文件传回服务器的 OUT 目录
  const run = (name, type, opts = {}) =>
    page.evaluate(
      async ({ name, type, opts }) => {
        const blob = await (await fetch('/in/' + name)).blob();
        const file = new File([blob], name, { type });
        const prog = [];
        const r = await MediaPrep.prepare(file, { ...opts, onProgress: (p) => prog.push(p) });
        if (r.changed) await fetch('/out/' + r.file.name, { method: 'POST', body: r.file });
        return { name: r.file.name, type: r.file.type, changed: r.changed, same: r.file === file, reason: r.reason, ms: r.ms, from: r.from, to: r.to, prog };
      },
      { name, type, opts },
    );
  const vstream = (p) => p.streams.find((s) => s.codec_type === 'video');
  const astream = (p) => p.streams.find((s) => s.codec_type === 'audio');
  const rotOf = (s) => (s?.side_data_list || []).find((d) => d.rotation !== undefined)?.rotation ?? 0;
  // 取第 t 秒的一帧，按显示方向（ffmpeg 自动旋转）缩成 18x32 灰度，比画面是不是一样
  const thumb = (f, t) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', f, '-frames:v', '1', '-vf', 'scale=18:32,format=gray', '-f', 'rawvideo', '-']);
  const diff = (a, b) => (a.length !== b.length ? 255 : a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length);

  check(await page.evaluate(() => typeof window.Mediabunny === 'undefined') && libHits.length === 0, '页面加载时没加载转码库（懒加载）');
  const can = await page.evaluate(() => MediaPrep.canTranscode());
  check(can === true, 'canTranscode() 为 true（本机 Chrome 支持 WebCodecs H.264 编码）', can);

  // ---- 大视频 ----
  const big = await run('big.mp4', 'video/mp4');
  check(big.changed && big.name === 'big.mp4' && big.type === 'video/mp4', '约 38MB 的 1080x1920 竖屏视频被转码，文件名 / 类型对', big);
  check(libHits.length === 1, '第一次转视频时才加载转码库，且只加载一次', libHits);
  const bp = probe(path.join(OUT, 'big.mp4'));
  const bv = vstream(bp);
  check(bv?.codec_name === 'h264' && bv.width === 720 && bv.height === 1280, '输出 720x1280 H.264', `${bv?.codec_name} ${bv?.width}x${bv?.height}`);
  check(Math.abs(eval(bv?.avg_frame_rate || '0') - 30) < 1, '帧率保持 30', bv?.avg_frame_rate);
  check(astream(bp)?.codec_name === 'aac', '声音还在（AAC）', astream(bp)?.codec_name);
  check(Math.abs(Number(bp.format.duration) - 30) < 0.5, '时长还是 30 秒', bp.format.duration);
  check(big.to < big.from * 0.3, '小了很多（< 原来的 30%）', `${MB(big.from)} → ${MB(big.to)}`);
  check(big.prog.length > 5 && big.prog.every((p, i) => i === 0 || p >= big.prog[i - 1]) && big.prog.at(-1) > 0.95, '进度回调递增、最后接近 1', big.prog.length + ' 次，最后 ' + big.prog.at(-1));
  const bigIn = astream(probe(path.join(IN, 'big.mp4')));
  check(astream(bp)?.bit_rate && Math.abs(Number(astream(bp).bit_rate) - Number(bigIn.bit_rate)) < 8000, '声音是原样拷过去的（码率没变）', `${bigIn.bit_rate} → ${astream(bp)?.bit_rate}`);
  console.log(`  ⏱ big.mp4 转码 ${big.ms}ms，${MB(big.from)} → ${MB(big.to)}（${((big.to / big.from) * 100).toFixed(0)}%），视频码率 ${(bv.bit_rate / 1e6).toFixed(2)}Mbps`);

  // ---- 旋转元数据的手机视频 ----
  const rot = await run('rot.mp4', 'video/mp4');
  check(rot.changed, '带旋转元数据的视频被转码', rot);
  const rp = probe(path.join(OUT, 'rot.mp4'));
  const rv = vstream(rp);
  const shown = rotOf(rv) % 180 ? [rv.height, rv.width] : [rv.width, rv.height];
  check(shown[0] === 720 && shown[1] === 1280, '显示出来是 720x1280 竖屏', `${rv.width}x${rv.height} rotation=${rotOf(rv)}`);
  check(rotOf(rv) === 0 && rv.width === 720, '旋转烧进画面里了（输出不带旋转元数据）', rotOf(rv));
  const dRight = diff(thumb(path.join(IN, 'rot.mp4'), 5), thumb(path.join(OUT, 'rot.mp4'), 5));
  const dWrong = diff(thumb(path.join(IN, 'rot.mp4'), 5), Buffer.from(thumb(path.join(OUT, 'rot.mp4'), 5)).reverse());
  check(dRight < 25 && dRight < dWrong / 2, '画面方向和原视频（按元数据旋正后）一致', `差异 ${dRight.toFixed(1)}，倒过来比 ${dWrong.toFixed(1)}`);
  check(astream(rp)?.codec_name === 'aac', '旋转视频声音还在', astream(rp)?.codec_name);

  // ---- 不该转的 ----
  const s480 = await run('small480.mp4', 'video/mp4');
  check(!s480.changed && s480.same && s480.reason, '小的 480p 视频原样', s480);
  const h360 = await run('hi360.mp4', 'video/mp4');
  check(!h360.changed && h360.same && /640x360/.test(h360.reason || ''), '超过 8MB 但已经 ≤720p 的视频原样', h360);
  const orig = await run('big.mp4', 'video/mp4', { original: true });
  check(!orig.changed && orig.same && orig.prog.length === 0 && orig.ms < 50, 'original:true 原样、不处理', orig);
  const origImg = await run('photo.jpg', 'image/jpeg', { original: true });
  check(!origImg.changed && origImg.same, 'original:true 图片也原样', origImg);

  // ---- 坏文件：回原文件、不抛错 ----
  for (const n of ['corrupt.mp4', 'trunc.mp4']) {
    const r = await run(n, 'video/mp4');
    check(!r.changed && r.same && typeof r.reason === 'string' && r.reason.length > 0, `${n}：回原文件并给出原因`, r);
    console.log(`  ${n} 原因：${r.reason}`);
  }

  // ---- 图片 ----
  const ph = await run('photo.jpg', 'image/jpeg');
  const pp = vstream(probe(path.join(OUT, 'photo.jpg')));
  check(ph.changed && ph.name === 'photo.jpg' && ph.type === 'image/jpeg' && pp.width === 2048 && pp.height === 1536, '4000x3000 照片缩到 2048x1536 JPEG', `${pp?.width}x${pp?.height} ${MB(ph.from)} → ${MB(ph.to)}`);
  console.log(`  ⏱ photo.jpg ${ph.ms}ms，${MB(ph.from)} → ${MB(ph.to)}`);
  const png = await run('small.png', 'image/png');
  check(!png.changed && png.same, '小 PNG 原样', png);
  const gif = await run('anim.gif', 'image/gif');
  check(!gif.changed && gif.same, 'GIF 原样（保留动画）', gif);
  const heic = await page.evaluate(async () => {
    const r = await MediaPrep.prepare(new File([new Uint8Array(1000)], 'x.heic', { type: 'image/heic' }));
    return { same: !r.changed, reason: r.reason };
  });
  check(heic.same && heic.reason, '解不开的图片（假 HEIC）回原文件', heic);

  // ---- 4 倍 CPU 降速，粗估中端手机 ----
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const slow = await run('big.mp4', 'video/mp4');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  check(slow.changed, '4 倍降速下也能转完', slow.reason);
  console.log(`  ⏱ big.mp4 在 4 倍 CPU 降速下转码 ${slow.ms}ms，${MB(slow.from)} → ${MB(slow.to)}（注意：降速只限 JS 主线程，编解码在 GPU / 媒体进程里不受影响，手机实际会更慢）`);
} finally {
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
