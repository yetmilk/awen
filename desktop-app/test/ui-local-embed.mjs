// 真 Electron：「本机」页收进主窗口（src/local-embed.js，2026-12-22）。
// 主窗口网页里点设置的本机项（errandDesktop.openSettings）→ local.html 作为主窗口里的一层打开（和主窗口一样大，不是 480 宽的独立小窗）；
// 顶上「‹ 回到 Awen」收起这一层，回到原来的网页。截图写到 out/local-embed.png
// 用法（在仓库根目录，先 cd desktop-app && npm ci）：node desktop-app/test/ui-local-embed.mjs
import { testRoot, launchDesktop } from './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DESK = path.join(ROOT, 'desktop-app');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const waitFor = async (fn, what, ms = 20_000) => { const t0 = Date.now(); let last = ''; while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch (e) { last = e.message; } await sleep(250); } throw new Error('等不到：' + what + (last ? `（${last}）` : '')); };

// 隔离自检：跑前记下真实 ~/Library/LaunchAgents 里 Awen 相关文件（名字 + 修改时间），跑完必须一模一样（2026-12-22 曾因没隔离停掉了真实电脑端）
const realLA = path.join(os.homedir(), 'Library', 'LaunchAgents');
const laSnap = () => { try { return fs.readdirSync(realLA).filter((f) => /errand/i.test(f)).map((f) => `${f}@${fs.statSync(path.join(realLA, f)).mtimeMs}`).sort().join('|'); } catch { return ''; } };
const laBefore = laSnap();
// 真实电脑端（launchd 里的 com.errand.agent）的进程号：跑完不能变
const { execFileSync } = await import('node:child_process');
const agentPid = () => { try { return (execFileSync('launchctl', ['list'], { encoding: 'utf8' }).split('\n').find((l) => /\bcom\.errand\.agent$/.test(l)) ?? '').split('\t')[0]; } catch { return ''; } };
const pidBefore = agentPid();
// 统一走 isolated.mjs 的 launchDesktop：独立 HOME / userData / 自启目录，不接管、不停真实电脑端（runtime-safety.js）
const tmp = testRoot();
const userData = path.join(tmp, 'userdata');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'local.json'), JSON.stringify({ mode: 'view', autostartAsked: true, gitHost: false }));
// 主窗口加载的“服务器”：一个本地小网页就够（只用来调 errandDesktop）
const port = await freePort();
const srv = (await import('node:http')).createServer((q, s) => { s.setHeader('content-type', 'text/html; charset=utf-8'); s.end('<!doctype html><title>Awen</title><body><div class="bar">主窗口网页</div></body>'); });
await new Promise((r) => srv.listen(port, '127.0.0.1', r));
const dport = await freePort();
const app = launchDesktop(tmp, path.join(DESK, 'node_modules', '.bin', 'electron'), ['.', `--remote-debugging-port=${dport}`], {
  cwd: DESK, stdio: 'ignore', env: { ...process.env, ERRAND_URL: `http://127.0.0.1:${port}/` },
});
const targets = async () => (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).filter((x) => x.type === 'page');
const conn = async (t) => {
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const cmd = (method, params = {}) => new Promise((r, j) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => pend.has(i) && (pend.delete(i), j(new Error('CDP 超时：' + method))), 15_000); });
  return { cmd, ev: async (x) => (await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result?.result?.value, close: () => ws.close() };
};
try {
  const main = await waitFor(async () => (await targets()).find((x) => x.url.startsWith(`http://127.0.0.1:${port}`)), '主窗口');
  const M = await conn(main);
  await waitFor(() => M.ev('!!window.errandDesktop'), '主窗口 preload');
  const mainW = await M.ev('innerWidth');
  const loc = await waitFor(async () => { const t = (await targets()).find((x) => /local\.html/.test(x.url)); if (!t) await M.ev(`errandDesktop.openSettings('home').then(() => 1)`); return t; }, '本机页');
  check(/embed=1/.test(loc.url), '本机页带 embed=1（收进主窗口的那一层）', loc.url);
  // 页面刚建好就连调试口，偶尔会连上一个不响应的会话：没响应就断开重连
  let L = null;
  await waitFor(async () => {
    L?.close();
    const t = (await targets()).find((x) => /local\.html/.test(x.url));
    L = await conn(t);
    return L.ev(`!!document.querySelector('#embBack')`);
  }, '本机页画好', 90_000);
  const w = await L.ev('innerWidth');
  check(w === mainW && w >= 1000, '本机页和主窗口内容区一样宽（在主窗口里，不是 480 宽的独立小窗）', `${w} / ${mainW}`);
  check(await L.ev(`document.querySelector('.emb-bar').innerText.includes('回到 Awen')`), '顶上有「‹ 回到 Awen」');
  const shot = await L.cmd('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'out', 'local-embed.png'), Buffer.from(shot.result.data, 'base64'));
  // 再点一次：不会多开
  await M.ev(`errandDesktop.openSettings('env').then(() => 1)`);
  await sleep(800);
  check((await targets()).filter((x) => /local\.html/.test(x.url)).length === 1, '再打开一次不会多开一个');
  await L.ev(`setTimeout(() => document.querySelector('#embBack').click(), 50); 1`);
  await waitFor(async () => !(await targets()).some((x) => /local\.html/.test(x.url)), '收起本机页');
  check(true, '点「回到 Awen」收起，回到网页');
  check((await M.ev(`document.querySelector('.bar').innerText`)) === '主窗口网页', '下面的网页原样还在');
} catch (err) { bad++; console.log('✘', err.message); }
app.kill();
await sleep(800);
check(agentPid() === pidBefore, '隔离：真实电脑端进程没被停 / 换掉', `${pidBefore} → ${agentPid()}`);
check(laSnap() === laBefore, '隔离：真实 ~/Library/LaunchAgents 没被动过', `${laBefore} → ${laSnap()}`);
console.log(`\n${ok} 通过，${bad} 失败`);
app.kill(); srv.close();
setTimeout(() => { fs.rmSync(tmp, { recursive: true, force: true }); process.exit(bad ? 1 : 0); }, 500);
