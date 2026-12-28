import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 真实路径端到端：让 Awen 上网下一张图、存一个文件，直接发进聊天。
// 本机起临时 relay + 真的电脑端（agent/src/index.ts，独立数据目录和令牌），真模型跑 Awen 和只读查询；
// 然后用无头 Chrome 按手机 390、电脑 1280 两种宽度打开聊天，看图显示、点开大图、文件能下载。
// 用法（仓库根目录，本机登录过 Claude Code 或 Codex）：node relay/test/e2e-chatfiles-real.mjs relay ["要说的话"]
// ONLY_CODEX=1：只用 Codex 的登录跑（Awen 和查询都走 Codex）。
// 证据：out/chatfiles-real*.{json,log,png}。花真模型的钱，一次大约 2~3 轮 Awen 加一个查询。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const SAY = process.argv[3] ?? '让电脑上网把 https://www.python.org/static/img/python-logo.png 这张图下载下来，再写一个叫 说明.csv 的小表格（两行就行），两个都直接发到聊天里，不要给我链接';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-cf-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-cf-agent-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-chatfiles', AUTO_UPDATE_AGENTS: '0' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '', alog = '';
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-cf', machineName: '示例电脑', dataDir: path.join(agentData, 'data'), projects: [] }));
const home = path.join(agentData, 'home');
const childEnv = testAgentEnv(home, cfg);
// 用本机的登录，不带其余设置：钥匙串只链接（清理前先拆），Codex 的登录复制进临时目录
const keys = path.join(home, 'Library/Keychains');
fs.mkdirSync(path.dirname(keys), { recursive: true });
if (process.platform === 'darwin' && !process.env.ONLY_CODEX) fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), keys);
const codexAuth = path.join(os.homedir(), '.codex/auth.json');
if (process.env.ONLY_CODEX) {
  fs.mkdirSync(path.join(home, '.codex'), { mode: 0o700 });
  fs.copyFileSync(codexAuth, path.join(home, '.codex/auth.json'));
  childEnv.CODEX_HOME = path.join(home, '.codex');
}
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
for (const s of [agent.stdout, agent.stderr]) s.on('data', (d) => (alog += d));

let ok = 0, bad = 0;
const check = (c, name, extra) => { if (c) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
let chrome;
try {
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const msgs = [];
  web.onmessage = (e) => msgs.push(JSON.parse(e.data));
  await new Promise((r) => (web.onopen = r));
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(5000);
  web.send(JSON.stringify({ t: 'sup_send', text: SAY }));
  const evs = () => msgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
  const media = () => evs().filter((e) => e.kind === 'sup_msg').flatMap((e) => e.media ?? []);
  const t0 = Date.now();
  while (Date.now() - t0 < 420_000 && !media().some((x) => x.kind === 'image')) await sleep(1000);
  await sleep(3000);
  const got = media();
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync('out/chatfiles-real.json', JSON.stringify(evs(), null, 1));
  check(got.some((x) => x.kind === 'image'), `Awen 把图片发进聊天（${Math.round((Date.now() - t0) / 1000)} 秒）`, JSON.stringify(evs().slice(-6)).slice(0, 3000));
  console.log('  ', got.map((x) => `${x.kind} ${x.name} ${x.size}`).join(' / '));
  const wantFile = /csv/.test(SAY);
  if (wantFile) check(got.some((x) => x.kind === 'file'), 'csv 也发进来了');

  const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const dport = await freePort();
  const dl = path.join(agentData, 'dl');
  fs.mkdirSync(dl);
  chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${path.join(agentData, 'chrome')}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let wsUrl;
  for (let i = 0; i < 50 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
  const cdp = new WebSocket(wsUrl);
  await new Promise((r) => (cdp.onopen = r));
  let cid = 0;
  const pend = new Map();
  cdp.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m); pend.delete(m.id); };
  const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
  const ev = async (expression) => (await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })).result?.result?.value;
  const until = async (x, ms = 12000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(x)) return true; await sleep(200); } return false; };
  const shot = async (f) => fs.writeFileSync(f, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  await cmd('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
  for (const [name, width, height, mobile] of [['mobile', 390, 844, true], ['desktop', 1280, 800, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `${base}/` });
    await sleep(800);
    await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/sup'; location.reload(); 1`);
    check(await until(`[...document.querySelectorAll('.accept-media img.dl-img')].some((i) => i.complete && i.naturalWidth > 20)`), `${name}：图片直接显示`, await ev(`location.hash + document.body.innerText.slice(0, 500)`));
    await ev(`document.querySelector('.accept-media')?.scrollIntoView({ block: 'center' }); 1`);
    await sleep(600);
    await shot(`out/chatfiles-real-${name}.png`);
    if (wantFile) {
      for (const f of fs.readdirSync(dl)) fs.rmSync(path.join(dl, f));
      await ev(`document.querySelector('.cf-card')?.click(); 1`);
      for (let i = 0; i < 40 && !fs.readdirSync(dl).some((f) => /\.csv$/.test(f)); i++) await sleep(200);
      check(fs.readdirSync(dl).some((f) => /\.csv$/.test(f)), `${name}：文件卡点了就下载`, fs.readdirSync(dl).join());
    }
    await ev(`document.querySelector('.accept-media .dl-item img.dl-img')?.click(); 1`);
    await sleep(1200);
    check(await ev(`[...document.querySelectorAll('img')].some((i) => !i.closest('.accept-media') && i.naturalWidth > 20 && i.getBoundingClientRect().width > 100)`), `${name}：点开看大图`);
    await shot(`out/chatfiles-real-${name}-open.png`);
  }
} catch (err) { bad++; console.log('✘', err.stack ?? err.message); }
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/chatfiles-real-relay.log', log);
fs.writeFileSync('out/chatfiles-real-agent.log', alog);
console.log(`\n${ok} 通过，${bad} 失败`);
chrome?.kill(); agent.kill(); relay.kill();
await sleep(800);
fs.rmSync(keys, { force: true });
for (const d of [data, agentData]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
process.exit(bad ? 1 : 0);
