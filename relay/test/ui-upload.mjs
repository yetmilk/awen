// 真浏览器检查（本机 Chrome，无头，手机宽度）：上传不会一直“分析中”——回复丢了靠查进度拿到结果、电脑那边出错自动重试、
// 分析太久显示失败并能点重试（重试时电脑已经分析好就直接拿结果）、电脑一直离线最后显示失败。截图写到 out/upload-*.png
// 用法（在仓库根目录）：node relay/test/ui-upload.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-upload-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', UPLOAD_RECONNECT_MS: '1500', SUPERVISOR_AWAY_MS: '0' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

// 假电脑：上传按文件名决定怎么回
const uploads = [];
const held = new Map();
let flakyOnce = true;
let offOnce = true;
let agent;
const openAgent = async () => {
  agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  agent.binaryType = 'arraybuffer';
  const parts = new Map();
  agent.onmessage = (e) => {
    if (typeof e.data === 'string') {
      const m = JSON.parse(e.data);
      if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
      return;
    }
    const buf = Buffer.from(e.data);
    const len = buf.readUInt32BE(0);
    const h = JSON.parse(buf.subarray(4, 4 + len).toString());
    if (!h.final) return;
    uploads.push(h.name);
    const p = `D:/rc/agent/.local/uploads/2026-12-06/${h.name}`;
    const res = { t: 'reply', reqId: h.reqId, ok: true, data: { path: p, kind: 'video', duration: 5, frames: [`${p}-frames/f001-00m00.0s.jpg`], modelFrames: [`${p}-frames/f001-00m00.0s.jpg`], timeline: `${p}-frames/时间线.md`, transcript: 'done' } };
    if (h.name === 'hang.mp4') return held.set(h.name, res);
    if (h.name === 'off.mp4' && offOnce) return agent.close();
    if (h.name === 'flaky.mp4' && flakyOnce) {
      flakyOnce = false;
      return agent.send(JSON.stringify({ t: 'reply', reqId: h.reqId, ok: false, error: '磁盘忙' }));
    }
    agent.send(JSON.stringify(res));
  };
  await new Promise((r) => (agent.onopen = r));
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'desk', name: '台式机' }, projects: [{ id: 'chat', name: '普通对话', path: '/desk/chat', isGit: false, chat: true }], running: [], features: ['upload', 'projects', 'report_status', 'files', 'supervisor', 'secretary', 'lead', 'sup_images', 'video_timeline'] }));
};
await openAgent();

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
let chrome;
try {
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let wsUrl;
  for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
  const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
  let cid = 0; const pend = new Map();
  const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
  // 拦截：name=lost.mp4 的上传，relay 回复了也当成连接被重置（模拟手机网络把回复弄丢）
  let dropped = 0;
  cdp.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    if (m.method === 'Fetch.requestPaused') {
      dropped++;
      void cmd('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'ConnectionReset' });
    }
  };
  const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
  const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
  await cmd('Page.enable');
  await cmd('Fetch.enable', { patterns: [{ urlPattern: '*name=lost.mp4*', requestStage: 'Response' }] });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  // 测试把等待改短：分析最多等 5 秒，传的时候 4 秒没进展算卡住
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: 'window.ERRAND_UPLOAD_TIMES = { analyze: 5000, stall: 4000 };' });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2500);
  check(!!(await ev('attKey()')), 'Awen 聊天能加附件', await ev('attKey()'));

  const up = (name) => ev(`addFiles([new File([new Uint8Array(2048)], ${JSON.stringify(name)}, { type: 'video/mp4' })]); 1`);
  const att = (name) => ev(`(() => { const a = attList('sup').find((x) => x.name === ${JSON.stringify(name)}); if (!a) return null; const el = document.querySelector('.att[data-aid="' + a.id + '"] .att-prog'); return { status: a.status, tries: a.tries, error: a.error ?? '', text: el?.textContent ?? '', retryBtn: !!document.querySelector('.att[data-aid="' + a.id + '"] .att-retry'), timeline: a.result?.timeline ?? '' }; })()`);
  const waitAtt = async (name, pred, ms) => { const t0 = Date.now(); let s; while (Date.now() - t0 < ms) { s = await att(name); if (s && pred(s)) return { ...s, ms: Date.now() - t0 }; await sleep(200); } return { ...s, ms: -1 }; };

  // 1. 正常
  await up('ok.mp4');
  let s = await waitAtt('ok.mp4', (x) => x.status !== 'uploading', 5000);
  check(s.status === 'done' && s.timeline, `正常上传完成（${s.ms} ms）`, JSON.stringify(s));

  // 2. relay 回复丢了：查进度拿到结果，不重传
  await up('lost.mp4');
  s = await waitAtt('lost.mp4', (x) => x.status !== 'uploading', 8000);
  check(dropped >= 1 && s.status === 'done' && s.tries === 1 && uploads.filter((n) => n === 'lost.mp4').length === 1, `回复丢了：查进度拿到结果，没重传（${s.ms} ms）`, JSON.stringify({ s, dropped, uploads }));

  // 3. 电脑那边出错：自动重试成功
  await up('flaky.mp4');
  s = await waitAtt('flaky.mp4', (x) => x.status !== 'uploading', 10000);
  check(s.status === 'done' && s.tries === 2 && uploads.filter((n) => n === 'flaky.mp4').length === 2, `电脑出错一次：自动重试后成功（${s.ms} ms）`, JSON.stringify(s));

  // 4. 分析一直没结果：5 秒后显示失败、能点重试；电脑后来分析好了，点重试直接拿到
  await up('hang.mp4');
  const mid = await waitAtt('hang.mp4', (x) => /分析中 \d+s/.test(x.text), 6000);
  check(mid.ms >= 0, '等的时候显示“分析中 N s”（看得出还在动）', JSON.stringify(mid));
  s = await waitAtt('hang.mp4', (x) => x.status !== 'uploading', 12000);
  check(s.status === 'error' && s.retryBtn && /太久/.test(s.error), `分析太久：显示失败和重试按钮（${s.ms} ms）`, JSON.stringify(s));
  await shot('out/upload-failed.png');
  agent.send(JSON.stringify(held.get('hang.mp4')));
  await sleep(300);
  await ev(`document.querySelector('.att-retry').click(); 1`);
  s = await waitAtt('hang.mp4', (x) => x.status === 'done', 5000);
  check(s.status === 'done' && uploads.filter((n) => n === 'hang.mp4').length === 1, `点重试：电脑已经分析好，直接拿到结果，不重传（${s.ms} ms）`, JSON.stringify({ s, uploads }));

  // 5. 电脑分析时断线、一直没回来：重试几次后显示失败
  await up('off.mp4');
  s = await waitAtt('off.mp4', (x) => x.status !== 'uploading', 20000);
  check(s.status === 'error' && s.tries === 3 && /断开/.test(s.error), `电脑一直离线：重试 3 次后显示失败（${s.ms} ms）：${s.error}`, JSON.stringify(s));
  // 电脑回来以后：附件条上是失败和重试按钮，点了重传成功
  offOnce = false;
  await openAgent();
  s = await waitAtt('off.mp4', (x) => x.retryBtn, 5000);
  check(s.retryBtn, '电脑回来后附件显示“失败 点我重试”', JSON.stringify(s));
  await shot('out/upload-offline.png');
  await ev(`document.querySelector('.att-retry').click(); 1`);
  s = await waitAtt('off.mp4', (x) => x.status === 'done', 8000);
  check(s.status === 'done', `点重试后上传成功（${s.ms} ms）`, JSON.stringify(s));
} catch (err) {
  bad++;
  console.log('✘', err.message, log.slice(-1500));
}
console.log(`\n${ok} 通过，${bad} 失败`);
chrome?.kill();
relay.kill();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
process.exit(bad ? 1 : 0);
