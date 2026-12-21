// 真浏览器检查（本机 Chrome，无头，手机宽度）：上传前压缩 + relay 收完就回。
// - “+”菜单里有“原画”开关（默认关），点了切换；
// - 视频（> 8MB、1080p）先转 720p 再传，附件上显示“压缩 N%”，电脑收到的明显变小；打开原画就原样传；
// - relay 收完就回：电脑还没存好（回复扣着）附件就显示完成、发送按钮能点；发出的消息等附件到了电脑才交给秘书。
// BENCH=1：弱网实测（Chrome 限速：上行 UP_MBPS，默认 3 Mbit/s，往返 RTT_MS 默认 250ms），量“选文件 → 附件完成（发送能点）”的用时，
//   对比改前（电脑端没有 upload_dest：等电脑存好 / 分析完才回；视频不压缩）和改后（收完就回；默认转 720p / 原画）。
//   BENCH_VIDEO / BENCH_PHOTO：用哪个视频 / 照片（默认用 ffmpeg 现生成的 30 秒 1080x1920 视频和 12MP 照片）。
// 用法（在仓库根目录）：node relay/test/ui-upload-async.mjs relay（CHROME=Chrome 路径，默认 macOS 的 Google Chrome）
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const BENCH = process.env.BENCH === '1';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-upasync-'));
const media = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-upasync-media-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SUPERVISOR_AWAY_MS: '0', SECRETARY_RELAY_DELAY_MS: '50', UPLOAD_REPLY_MS: '600000', STAGE_REPLY_MS: '600000' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

/**
 * 弱网：浏览器经过这个 TCP 代理连 relay。上行（浏览器 → relay）按 upMbps 限速，下行每段晚 rttMs 到；cut() 把连接全断掉（模拟断网）。
 * （Chrome 自带的网络限速管不到上传的请求体，所以自己做）
 */
const shaper = await new Promise((resolve) => {
  const st = { upMbps: 0, rttMs: 0, socks: new Set(), cut() { for (const x of st.socks) x.destroy(); st.socks.clear(); } };
  const srv = net.createServer((c) => {
    const u = net.connect(port, '127.0.0.1');
    st.socks.add(c);
    st.socks.add(u);
    let next = Date.now();
    c.on('data', (buf) => {
      if (!st.upMbps) return void u.write(buf);
      c.pause();
      next = Math.max(next, Date.now()) + ((buf.length * 8) / (st.upMbps * 1e6)) * 1000;
      setTimeout(() => { if (!u.destroyed) u.write(buf); c.resume(); }, next - Date.now());
    });
    u.on('data', (buf) => (st.rttMs ? setTimeout(() => !c.destroyed && c.write(buf), st.rttMs) : c.write(buf)));
    const end = () => { c.destroy(); u.destroy(); st.socks.delete(c); st.socks.delete(u); };
    c.on('close', end); u.on('close', end); c.on('error', end); u.on('error', end);
  });
  srv.listen(0, '127.0.0.1', () => resolve(Object.assign(st, { port: srv.address().port, close: () => srv.close() })));
});
const base = `http://127.0.0.1:${shaper.port}`;

const FF = process.env.FFMPEG || 'ffmpeg';
const ff = (args) => execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
/** 1080x1920 竖屏、带声音、加了噪点（不然压得太小） */
const makeVideo = (file, sec) => ff(['-f', 'lavfi', '-i', `testsrc2=size=1080x1920:rate=30:duration=${sec}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${sec}`, '-vf', 'noise=alls=12:allf=t', '-c:v', 'libx264', '-b:v', '10M', '-maxrate', '10M', '-bufsize', '20M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file]);

/**
 * 假电脑。dest：支持 upload_dest（改后）；downMbps：relay → 这台电脑的下行；analyze：收完后处理多久（ms）；
 * hold：回复先扣着（测试放行）。
 */
async function fakeAgent(id, name, { dest = true, downMbps = 1000, analyze = { image: 0, video: 0 }, hold = false } = {}) {
  const msgs = [];
  const held = [];
  const ups = new Map();
  const uploadDir = `D:\\rc\\${id}\\uploads`;
  let ws;
  const st = { hold };
  ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  ws.binaryType = 'arraybuffer';
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') {
      const m = JSON.parse(e.data);
      msgs.push(m);
      if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
      return;
    }
    const buf = Buffer.from(e.data);
    const len = buf.readUInt32BE(0);
    const h = JSON.parse(buf.subarray(4, 4 + len).toString());
    const u = ups.get(h.reqId) ?? { size: 0, t1: Date.now() };
    ups.set(h.reqId, u);
    u.size += buf.length - 4 - len;
    if (!h.final) return;
    const p = h.dest ? `${uploadDir}\\${h.dest.replace(/\//g, '\\')}` : `${uploadDir}\\2026-12-13\\${h.name}`;
    const video = /\.(mp4|mov)$/i.test(h.name);
    msgs.push({ t: 'uploaded', name: h.name, size: u.size, path: p });
    const fr = `${p.replace(/\.\w+$/, '')}-frames`;
    const res = { t: 'reply', reqId: h.reqId, ok: true, data: { path: p, kind: video ? 'video' : 'image', ...(video ? { duration: 30, frames: [`${fr}\\f001-00m00.0s.jpg`], modelFrames: [`${fr}\\f001-00m00.0s.jpg`], timeline: `${fr}\\时间线.md`, transcript: 'none' } : {}), ms: { analyze: video ? analyze.video : analyze.image } } };
    // 模拟这台电脑下行慢：按大小算它什么时候才收完，再加分析用时
    const wait = Math.max(0, u.t1 + (u.size * 8) / (downMbps * 1e6) * 1000 - Date.now()) + (video ? analyze.video : analyze.image);
    if (st.hold) held.push({ name: h.name, res });
    else setTimeout(() => ws.send(JSON.stringify(res)), wait);
  };
  await new Promise((r) => (ws.onopen = r));
  ws.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: 'chat', name: '普通对话', path: `/${id}/chat`, isGit: false, chat: true }, { id: 'p1', name: `${id}proj`, path: `D:/code/${id}`, isGit: false }], running: [], features: ['upload', 'projects', 'report_status', 'files', 'supervisor', 'secretary', 'lead', 'sup_images', 'video_timeline', ...(dest ? ['upload_dest'] : [])], ...(dest ? { uploadDir } : {}) }));
  return {
    msgs, held, st,
    release: (n) => { const i = held.findIndex((x) => x.name === n); if (i < 0) return false; ws.send(JSON.stringify(held.splice(i, 1)[0].res)); return true; },
    waitFor: async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) return m; await sleep(30); } throw new Error(`${name} 等不到 ${what}\n${log.slice(-1500)}`); },
  };
}

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
let chrome;
try {
  const desk = await fakeAgent('desk', '台式机', { hold: !BENCH });
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let wsUrl;
  for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
  const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
  let cid = 0; const pend = new Map();
  const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
  const errors = [];
  cdp.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
  };
  const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
  const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
  await cmd('Page.enable');
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  // 测试把“传的时候多久没进展算卡住”改短（续传那一段用）
  if (!BENCH) await cmd('Page.addScriptToEvaluateOnNewDocument', { source: 'window.ERRAND_UPLOAD_TIMES = { stall: 2500 };' });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.removeItem('errand.attOriginal'); location.hash = '#/'; location.reload(); 1`);
  await sleep(2500);
  check((await ev('attKey()')) === 'sup', 'Awen 聊天能加附件', await ev('attKey()'));

  /** 用文件选择框选一个本机文件（和手机上选文件一样走 change 事件） */
  const pick = async (file) => {
    const doc = await cmd('DOM.getDocument', { depth: 1 });
    const q = await cmd('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#file-in' });
    await cmd('DOM.setFileInputFiles', { nodeId: q.result.nodeId, files: [file] });
  };
  const att = (name) => ev(`(() => { const a = attList(attKey()).find((x) => x.name === ${JSON.stringify(name)}); if (!a) return null; const el = document.querySelector('.att[data-aid="' + a.id + '"] .att-prog'); return { status: a.status, text: el?.textContent ?? '', size: a.file?.size ?? 0, prep: a.prep ?? null, pending: !!a.result?.pending, path: a.result?.path ?? '', busy: attBusy(attKey()) }; })()`);
  const sendDisabled = () => ev(`$('#send-btn')?.disabled ?? null`);
  /** 选文件 → 附件完成（发送能点）用了多久；途中看到的进度文字 */
  const timeIt = async (file, name, ms) => {
    const t0 = Date.now();
    await pick(file);
    const seen = new Set();
    let s;
    while (Date.now() - t0 < ms) {
      s = await att(name);
      if (s?.text) seen.add(s.text.replace(/\d+/g, 'N'));
      if (s && s.status !== 'uploading') break;
      await sleep(100);
    }
    return { ...s, ms: Date.now() - t0, seen: [...seen] };
  };
  const clearAtt = () => ev(`(() => { for (const a of [...attList(attKey())]) removeAtt(a.id); 1 })()`);

  if (!BENCH) {
    // ---------- 1. “+”菜单里的原画开关 ----------
    await ev(`plusMenu(); 1`);
    await sleep(300);
    const items = await ev(`[...document.querySelectorAll('dialog.sheet .sheet-item')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim())`);
    check(items?.some((t) => t.startsWith('原画：关')), '“+”菜单里有“原画：关”', JSON.stringify(items));
    await shot('out/upload-original-menu.png');
    await ev(`[...document.querySelectorAll('dialog.sheet .sheet-item')].find((b) => b.textContent.trim().startsWith('原画：'))?.click(); 1`);
    await sleep(400);
    check((await ev(`localStorage.getItem('errand.attOriginal')`)) === '1', '点一下打开原画');
    const items2 = await ev(`[...document.querySelectorAll('dialog.sheet[open] .sheet-item')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim())`);
    check(items2?.some((t) => t.startsWith('原画：开')), '菜单重新打开，显示“原画：开”', JSON.stringify(items2));
    await sleep(800); // 菜单刚打开的一小会儿不认点击（防误触）
    await ev(`[...document.querySelectorAll('dialog.sheet[open] .sheet-item')].find((b) => b.textContent.trim().startsWith('原画：'))?.click(); 1`);
    await sleep(400);
    check((await ev(`localStorage.getItem('errand.attOriginal')`)) === '0', '再点一下关掉');
    await ev(`document.querySelectorAll('dialog.sheet').forEach((d) => d.remove()); 1`);

    // ---------- 2. 视频默认转 720p：显示压缩进度，电脑收到的变小；电脑还没存好附件就完成、发送能点 ----------
    const vfile = path.join(media, 'clip.mp4');
    makeVideo(vfile, 8);
    const vsize = fs.statSync(vfile).size;
    let s = await timeIt(vfile, 'clip.mp4', 60000);
    check(s.status === 'done' && s.pending, `视频：电脑还没回复，附件已完成（${s.ms} ms）`, JSON.stringify(s));
    check(s.seen.some((t) => /压缩 N%/.test(t)), '附件上显示“压缩 N%”', JSON.stringify(s.seen));
    const got = await desk.waitFor((m) => m.t === 'uploaded' && m.name === 'clip.mp4', '电脑收到视频');
    check(got.size < vsize * 0.6 && s.prep?.changed === true, `电脑收到的是压缩后的（${(vsize / 1048576).toFixed(1)}MB → ${(got.size / 1048576).toFixed(1)}MB）`, JSON.stringify({ got: got.size, vsize, prep: s.prep }));
    check((await sendDisabled()) === false, '发送按钮能点');
    // 发出去：电脑那边视频还没“分析完”，秘书这一轮先不开；放行后开，附件行补上时间线
    await ev(`$('#msg').value = '看看这个视频'; $('#msg').dispatchEvent(new Event('input', { bubbles: true })); 1`);
    await ev(`$('#send-btn').click(); 1`);
    await sleep(800);
    check(!desk.msgs.some((m) => m.t === 'sup_run' && m.trigger === 'user'), '视频还没到电脑：Awen 这一轮还没开');
    desk.release('clip.mp4');
    const run = await desk.waitFor((m) => m.t === 'sup_run' && m.trigger === 'user', 'Awen 一轮');
    check(run.prompt.includes('时间线：') && !run.prompt.includes('正在分析'), 'Awen 看到的附件行带时间线', run.prompt.slice(-400));

    // ---------- 3. 原画：原样传 ----------
    await clearAtt();
    await ev(`localStorage.setItem('errand.attOriginal', '1'); 1`);
    const v2 = path.join(media, 'raw.mp4');
    fs.copyFileSync(vfile, v2);
    s = await timeIt(v2, 'raw.mp4', 60000);
    const got2 = await desk.waitFor((m) => m.t === 'uploaded' && m.name === 'raw.mp4', '电脑收到原画视频');
    check(s.status === 'done' && got2.size === vsize && s.prep?.original === true, `原画：原样上传（${(got2.size / 1048576).toFixed(1)}MB）`, JSON.stringify({ s, got: got2.size }));
    await shot('out/upload-async-done.png');

    // ---------- 4. 续传：传到一半网断了（没进展），从 relay 收到的地方接着传，不从头来 ----------
    await clearAtt();
    shaper.upMbps = 8;
    const v3 = path.join(media, 'resume.mp4');
    fs.copyFileSync(vfile, v3);
    const t0 = Date.now();
    await pick(v3);
    // 8 Mbit/s 传 5 秒（relay 收到约 5MB）再断
    await sleep(5000);
    const mid2 = await att('resume.mp4');
    shaper.cut(); // 断网
    await sleep(500);
    let s4;
    for (let i = 0; i < 600; i++) { s4 = await att('resume.mp4'); if (s4 && s4.status !== 'uploading') break; await sleep(100); }
    const got4 = await desk.waitFor((m) => m.t === 'uploaded' && m.name === 'resume.mp4', '电脑收到续传的视频', 20000);
    check(s4.status === 'done' && got4.size === vsize, `断了一次也传完了（${((Date.now() - t0) / 1000).toFixed(1)}s，断在 ${mid2?.text}）`, JSON.stringify({ s4, got: got4.size }));
    check(/\[upload\] partial uid=/.test(log) && /\[upload\] resume-recv uid=\S+ at=[1-9]\.\d+MB/.test(log), '从断开的地方接着传（日志 partial → resume-recv），不是从头', log.split('\n').filter((l) => l.startsWith('[upload]')).join('\n'));
    shaper.upMbps = 0;
    check(/\[upload\] prep uid=\S+ from=\S+MB to=\S+MB prep=\S+s how=shrunk/.test(log) && /how=orig/.test(log), '日志：记下上传前压缩的前后大小和用时');
    check(!errors.length, '页面没有报错', JSON.stringify(errors));
  } else {
    // ---------- 弱网实测 ----------
    const UP = Number(process.env.UP_MBPS || 3), RTT = Number(process.env.RTT_MS || 250);
    const vfile = process.env.BENCH_VIDEO || path.join(media, 'bench.mp4');
    if (!process.env.BENCH_VIDEO) makeVideo(vfile, 30);
    const pfile = process.env.BENCH_PHOTO || path.join(media, 'photo.jpg');
    if (!process.env.BENCH_PHOTO) ff(['-f', 'lavfi', '-i', 'testsrc2=size=4000x3000:rate=1', '-vf', 'noise=alls=25:allf=t', '-frames:v', '1', '-q:v', '3', pfile]);
    const only = (process.env.BENCH_ONLY || '').split(',').filter(Boolean);
    shaper.upMbps = UP;
    shaper.rttMs = RTT;
    // 改前：电脑端没有 upload_dest（等电脑存好 / 分析完才回），视频不压缩（原画）；Mac 下行 10 Mbit/s、分析 7 秒，台式机 0.3 Mbit/s、20 秒
    const mac = await fakeAgent('macold', 'Mac（改前）', { dest: false, downMbps: 10, analyze: { image: 0, video: 7000 } });
    const pcold = await fakeAgent('pcold', '台式机（改前）', { dest: false, downMbps: 0.3, analyze: { image: 0, video: 20000 } });
    const pcnew = await fakeAgent('pcnew', '台式机（改后）', { dest: true, downMbps: 0.3, analyze: { image: 0, video: 20000 } });
    void mac; void pcold; void pcnew;
    const sess = async (machine) => {
      const r = await ev(`new Promise((ok) => { const reqId = 'b' + Math.random(); const h = (e) => { const m = JSON.parse(e.data); if (m.reqId === reqId) { S.ws.removeEventListener('message', h); ok(m); } }; S.ws.addEventListener('message', h); S.ws.send(JSON.stringify({ t: 'create_session', reqId, projectId: '${machine}/p1', text: 'hi' })); })`);
      return r?.data?.session?.id;
    };
    const rows = [];
    const run = async (label, machine, file, original, ms = 900000) => {
      if (only.length && !only.some((o) => label.includes(o))) return;
      const sid = await sess(machine);
      await ev(`location.hash = '#/s/${sid}'; 1`);
      await sleep(1200);
      await clearAtt();
      await ev(`localStorage.setItem('errand.attOriginal', '${original ? '1' : '0'}'); 1`);
      const name = path.basename(file);
      const s = await timeIt(file, name, ms);
      const row = { label, ms: s.ms, status: s.status, from: s.prep?.from, to: s.prep?.to ?? s.size, prepMs: s.prep?.ms };
      rows.push(row);
      console.log(`  ${label}：${(s.ms / 1000).toFixed(1)}s（${s.status}${s.prep ? `，压缩 ${(s.prep.from / 1048576).toFixed(1)}MB → ${(s.prep.to / 1048576).toFixed(1)}MB 用 ${(s.prep.ms / 1000).toFixed(1)}s` : ''}）`);
      await clearAtt();
    };
    console.log(`弱网：上行 ${UP} Mbit/s，往返 ${RTT}ms；视频 ${(fs.statSync(vfile).size / 1048576).toFixed(1)}MB，照片 ${(fs.statSync(pfile).size / 1048576).toFixed(1)}MB`);
    await run('照片·改前·Mac', 'macold', pfile, false);
    await run('照片·改前·台式机', 'pcold', pfile, false);
    await run('照片·改后·台式机', 'pcnew', pfile, false);
    await run('视频·改前·Mac（不压缩）', 'macold', vfile, true);
    await run('视频·改后·台式机·原画', 'pcnew', vfile, true);
    await run('视频·改后·台式机·720p', 'pcnew', vfile, false);
    await run('视频·改前·台式机（不压缩）', 'pcold', vfile, true, 400000);
    fs.writeFileSync('out/upload-bench.json', JSON.stringify({ up: UP, rtt: RTT, rows }, null, 2));
    console.log(log.split('\n').filter((l) => l.startsWith('[upload]')).join('\n'));
  }
} catch (err) {
  bad++;
  console.log('✘', err.message, log.slice(-1500));
}
console.log(`\n${ok} 通过，${bad} 失败`);
chrome?.kill();
shaper.cut();
shaper.close();
relay.kill();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(media, { recursive: true, force: true });
try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
process.exit(bad ? 1 : 0);
