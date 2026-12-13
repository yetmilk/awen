// 真浏览器检查（本机 Chrome，无头，手机宽度）：Awen 版本号（YYYY.MM.DD.N，部署时写进 VERSION / VERSIONS）在哪显示：
// 设置页“版本”卡片（网页版本、提交号、部署时间；安卓 App 里另起一行 App 版本），电脑列表（提交部署过就显示版本号 + 提交号，换算不了只显示提交号）。
// 用法（在仓库根目录）：node relay/test/ui-version.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-version-'));
const vfile = path.join(data, 'VERSION');
const CUR = 'c'.repeat(40), OLD = 'a'.repeat(40), NEVER = 'd'.repeat(40);
fs.writeFileSync(vfile, JSON.stringify({ commit: CUR, version: '2026.12.07.2', at: '2026-12-07T06:30:00Z', by: 't' }));
fs.writeFileSync(path.join(data, 'VERSIONS'), `2026.12.06.3 ${OLD} 2026-12-06T01:00:00Z\n`);
let log = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', ERRAND_VERSION_FILE: vfile }, stdio: ['ignore', 'pipe', 'pipe'] });
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

const agents = [];
const mkAgent = async (id, name, commit) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => { const m = JSON.parse(e.data); if (m.reqId) a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [], running: [], features: ['self_update'], version: { commit, branch: 'main', dirty: false } }));
  agents.push(a);
};
await mkAgent('mac', '家里Mac', OLD);
await mkAgent('pc', '公司PC', NEVER);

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
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return true; await sleep(250); } return false; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
try {
  const v = await (await fetch(`http://127.0.0.1:${port}/api/version`)).json();
  check(v.version === '2026.12.07.2' && v.commit === CUR, '/api/version 带版本号', JSON.stringify(v));
  check(/版本 2026\.12\.07\.2（cccccccccccc）/.test(log), '启动日志写了版本号');

  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  // 版本在 设置 → 版本（网页一块、手机 App 一块），每台电脑的版本在 设置 → 那台电脑
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/settings/version'; location.reload(); 1`);
  check(await until(`!!document.querySelector('#errand-ver') && S.relay?.version === '2026.12.07.2'`), '设置 → 版本页有网页版本');
  await until(`document.querySelector('#errand-ver')?.textContent.includes('2026.12.07.2')`, 5000);
  const card = await ev(`document.querySelector('#errand-ver')?.textContent ?? ''`);
  check(card.includes('网页版本 2026.12.07.2'), '版本页：网页版本', card);
  check(card.includes('提交 ccccccc') && card.includes('部署'), '版本页：提交号和部署时间', card);
  check(!(await ev(`!!document.getElementById('app-ver-line')`)), '普通浏览器：没有“这台手机上的 App”那一行');
  await shot('out/version-settings.png');
  await ev(`location.hash = '#/settings/m/mac'; 1`);
  check(await until(`(document.querySelector('[data-mver="mac"]')?.textContent ?? '').includes('版本 2026.12.06.3 · aaaaaaa')`), '电脑页：部署过的提交显示版本号 + 提交号', await ev(`document.querySelector('[data-mver]')?.textContent`));
  await shot('out/version-machines.png');
  await ev(`location.hash = '#/settings/m/pc'; 1`);
  await until(`!!document.querySelector('[data-mver="pc"]')`, 5000);
  const pcLine = await ev(`document.querySelector('[data-mver="pc"]')?.textContent ?? ''`);
  check(pcLine.includes('版本 ddddddd') && !/版本 \d{4}\./.test(pcLine), '电脑页：换算不了只显示提交号', pcLine);

  // 安卓 App 里：版本页多一块“手机 App”
  await cmd('Page.enable');
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `window.ErrandAndroid = { isApp: true, version: '2026.12.07.1', versionCode: 3, features: [] };` });
  await ev(`location.hash = '#/settings/version'; location.reload(); 1`);
  check(await until(`(document.getElementById('app-ver-line')?.textContent ?? '').includes('这台手机上是 2026.12.07.1') && !!document.querySelector('#errand-ver')`), '安卓 App：网页版本和手机 App 版本分开两块', await ev(`document.querySelector('#view')?.innerText`));
} catch (err) { bad++; console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); agents.forEach((a) => a.close());
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
