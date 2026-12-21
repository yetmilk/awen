// 给更新公告拍示例截图（脱敏）：起一个临时 relay（临时数据目录、不连电脑），登录后跑你给的准备脚本灌示例数据，再按尺寸截图。
// 用法：
//   node relay/test/rn-shot.mjs relay --hash '#/todo' --size 390x844 --out relay/public/release-notes/2026-12-21-todos.png \
//     [--setup "request({t:'todo', op:'add', item:{title:'周报发群里'}}, 10000)"] [--crop x,y,w,h] [--wait 1500]
// - --size：手机 390x844，电脑 1280x800；都按 2 倍图截。--crop 用网页里的坐标（CSS 像素），只截功能所在那块。
// - --setup：在页面里执行的 JS（可以 await），用来灌示例数据；只能编示例数据，别贴真实事项、规矩、账号。
// - 截出来单张 ≤ 300KB；超了先缩小 --crop 范围。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const hash = arg('hash', '#/');
const [W, H] = arg('size', '390x844').split('x').map(Number);
const out = arg('out', 'out/rn-shot.png');
const setup = arg('setup', '');
const crop = arg('crop', '');
const wait = Number(arg('wait', '1500'));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-shot-'));
// 公告都算看过，不挡画面
fs.writeFileSync(path.join(data, 'release-notes.json'), JSON.stringify({ seen: {}, off: {}, releases: [] }));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const base = `http://127.0.0.1:${port}/api/`;
const post = async (route, body, token) => (await fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) })).json();
const login = await post('login', { username: 'admin', password: 'pw123456' });
const v = await (await fetch(base + 'release-notes', { headers: { authorization: 'Bearer ' + login.token } })).json();
await post('release-notes/seen', { seq: v.latest }, login.token);
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result;
let code = 0;
try {
  await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: W < 640 });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(600);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = ${JSON.stringify(hash)}; location.reload(); 1`);
  await sleep(2500);
  await js("document.querySelector('#ob-go')?.click(); 1");
  await sleep(400);
  if (setup) { const r = await js(`(async () => { ${setup.includes('return') ? setup : `await (${setup})`}; return 1 })()`); if (r?.exceptionDetails) throw Error('setup 出错：' + JSON.stringify(r.exceptionDetails).slice(0, 300)); }
  await js(`location.hash = ${JSON.stringify(hash)}; 1`);
  await sleep(wait);
  const [x, y, w, h] = crop ? crop.split(',').map(Number) : [0, 0, W, H];
  const r = await cmd('Page.captureScreenshot', { format: 'png', clip: { x, y, width: w, height: h, scale: 1 } });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(r.result.data, 'base64'));
  const kb = Math.round(fs.statSync(out).size / 1024);
  console.log(`已存 ${out}（${kb}KB）${kb > 300 ? '，超过 300KB：缩小 --crop 范围' : ''}`);
} catch (err) { code = 1; console.log('✘', err.message); }
chrome.kill(); relay.kill();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(code);
