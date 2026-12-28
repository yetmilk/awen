// 全新用户真走一遍：临时 relay + 真的电脑端 + 真模型（本机 Codex 登录）+ 无头 Chrome（手机 390 / 电脑 1280 两个窗口）。
// 和真实环境隔离：数据、HOME、电脑端目录、令牌、端口全是临时的，时钟可以往前拨（newuser-clock.mjs）。
// Codex 登录只放一份去掉续期凭据的副本（续期会把本机真实登录顶掉），退出就删。花真模型的额度。
// 用法：node relay/test/newuser-rig.mjs &（常驻，Ctrl-C / SIGTERM 结束并清理）；命令：node relay/test/newuser-rig.mjs do <命令> [JSON 参数]
//   invite            生成邀请、手机窗口打开注册页          pair {name,projects}  按桌面 App 的接口配对并启动真的电脑端
//   js {page,expr}    在窗口里执行      say {page,text}  在输入框打字并发送      tap {page,text,sel}  点一个看得见的按钮
//   goto {page,hash}  shot {page,name}  存 out/newuser/<name>.png   chat {n}  最近聊天原文   settle {ms}  等 Awen 和执行 AI 都停下
//   clock {hours}     时钟往前拨        rules  我的规矩全文        login {page}  电脑窗口登录同一个账号
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'out', 'newuser');
const PORTFILE = path.join(OUT, 'rig.json');
fs.mkdirSync(OUT, { recursive: true });

if (process.argv[2] === 'do') {
  const { ctl } = JSON.parse(fs.readFileSync(PORTFILE, 'utf8'));
  const body = JSON.stringify({ op: process.argv[3], ...(process.argv[4] ? JSON.parse(process.argv[4]) : {}) });
  const text = await new Promise((ok, no) => {
    const q = http.request({ host: '127.0.0.1', port: ctl, method: 'POST', timeout: 0 }, (r) => { let s = ''; r.on('data', (d) => (s += d)); r.on('end', () => ok(s)); });
    q.on('error', no); q.end(body);
  });
  console.log(text);
  process.exit(0);
}
fs.rmSync(PORTFILE, { force: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const tmp = fs.realpathSync(fs.mkdtempSync(path.join('/tmp', 'awen-nu-')));
const data = path.join(tmp, 'relay-data'), home = path.join(tmp, 'home'), clock = path.join(tmp, 'clock');
for (const d of [data, home]) fs.mkdirSync(d);
fs.writeFileSync(clock, '0');
const port = await freePort(), dport = await freePort(), ctl = await freePort();
const base = `http://127.0.0.1:${port}`;
const PRELOAD = path.join(import.meta.dirname, 'newuser-clock.mjs');
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_|CLAUDE|ANTHROPIC|OPENAI|CODEX|AI_AGENT)/i.test(k)));
const procs = [];
let relayLog = '', agentLog = '';
const relay = spawn(process.execPath, ['--import', PRELOAD, '--import', 'tsx', 'src/server.ts'], { cwd: path.join(ROOT, 'relay'), stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: home, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-nu', AUTO_UPDATE_AGENTS: '0', NU_CLOCK_FILE: clock,
    AWEN_HABITS_CHECK_MS: '15000', ...(process.env.NU_RELAY_ENV ? JSON.parse(process.env.NU_RELAY_ENV) : {}) } });
procs.push(relay);
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => { relayLog += d; fs.appendFileSync(path.join(OUT, 'relay.log'), d); });
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }
const api = async (p, body, token) => (await fetch(base + p, { ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}), headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) } })).json();

const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${path.join(tmp, 'chrome')}`, '--no-first-run', '--use-mock-keychain', 'about:blank'], { stdio: 'ignore' });
procs.push(chrome);
for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${dport}/json/version`); break; } catch { await sleep(200); } }
const pages = {};
async function openPage(name, W, H, mobile) {
  // 两个窗口用各自的浏览器上下文（像两台设备）
  const ver = await (await fetch(`http://127.0.0.1:${dport}/json/version`)).json();
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map(); let sid;
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { pend.get(m.id)?.(m); pend.delete(m.id); }
    if (m.method === 'Page.javascriptDialogOpening') void cmd('Page.handleJavaScriptDialog', { accept: true }); };
  const raw = (method, params = {}, s) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params, ...(s ? { sessionId: s } : {}) })); });
  const cmd = (m, p) => raw(m, p, sid);
  const { result: { browserContextId } } = await raw('Target.createBrowserContext');
  const { result: { targetId } } = await raw('Target.createTarget', { url: 'about:blank', browserContextId });
  sid = (await raw('Target.attachToTarget', { targetId, flatten: true })).result.sessionId;
  await cmd('Page.enable'); await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile });
  if (mobile) await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
  await setClock(cmd, Number(fs.readFileSync(clock, 'utf8')));
  const js = async (expression) => { const r = (await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? 'js 出错'); return r?.result?.value; };
  pages[name] = { cmd, js, mobile };
}
async function setClock(cmd, off) {
  const src = `(()=>{const o=${off};if(!window.__RD)window.__RD=Date;const R=window.__RD;window.Date=class Date extends R{constructor(...a){if(a.length)super(...a);else super(R.now()+o)}static now(){return R.now()+o}}})()`;
  if (cmd.sid) await cmd('Page.removeScriptToEvaluateOnNewDocument', { identifier: cmd.sid });
  cmd.sid = (await cmd('Page.addScriptToEvaluateOnNewDocument', { source: src })).result?.identifier;
  await cmd('Runtime.evaluate', { expression: src });
}
await openPage('m', 390, 844, true);
await openPage('d', 1280, 800, false);

const accFile = () => JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')).accounts;
const USER = { username: 'xiaolin', password: 'pw-xiaolin-1' };
const acc = () => accFile().find((a) => a.username === USER.username);
const sessions = () => JSON.parse(fs.readFileSync(path.join(data, 'sessions.json'), 'utf8')).filter((s) => s.accountId === acc()?.id);
const eventsOf = (sid) => { const f = [path.join(data, 'events', sid + '.jsonl')].find((x) => fs.existsSync(x)); return f ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
let agentCfg;
function startAgent() {
  const p = spawn(process.execPath, ['--import', PRELOAD, '--import', 'tsx', 'src/index.ts', agentCfg], { cwd: path.join(ROOT, 'agent'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...Object.fromEntries(Object.entries(testAgentEnv(home, agentCfg)).filter(([k]) => k in clean || k === 'HOME' || k === 'USERPROFILE' || k === 'NODE_ENV')), CODEX_HOME: path.join(home, '.codex'), GIT_CEILING_DIRECTORIES: tmp, NU_CLOCK_FILE: clock } });
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { agentLog += d; fs.appendFileSync(path.join(OUT, 'agent.log'), d); });
  procs.push(p);
}

const ops = {
  async invite() {
    const a = await api('/api/login', { username: 'admin', password: 'pw123456' });
    const inv = await api('/api/admin/invites', {}, a.token);
    await pages.m.cmd('Page.navigate', { url: `${base}/#/invite/${inv.token}` });
    await sleep(1500);
    return inv;
  },
  async register() {
    for (const [k, v] of [['#username', USER.username], ['#password', USER.password], ['#password2', USER.password]]) { await pages.m.js(`document.querySelector('${k}').focus()`); await pages.m.cmd('Input.insertText', { text: v }); }
    await pages.m.js(`document.querySelector('#invite-form button[type=submit]').click()`);
    await sleep(3000); return 'ok';
  },
  async login({ page = 'd' }) {
    const r = await api('/api/login', USER);
    const p = pages[page];
    await p.cmd('Page.navigate', { url: base + '/' }); await sleep(800);
    await p.js(`localStorage.setItem('rc_token', ${JSON.stringify(r.token)}); location.reload()`); await sleep(2500); return 'ok';
  },
  async pairstart({ name = '小林的 MacBook' }) {
    ops.pair0 = await api('/api/pair/start', { hostname: 'xiaolin-mac', machineName: name, os: 'darwin' });
    return ops.pair0.code;
  },
  async pairfinish({ projects = [] }) {
    const r = await api('/api/pair/poll', { secret: ops.pair0.secret });
    if (!r.agentToken) return r;
    // NU_ENGINE=claude：只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据），不接 Codex
    if (process.env.NU_ENGINE === 'claude') {
      fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
      fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains'));
    } else {
    const prof = path.join(home, '.codex'); fs.mkdirSync(prof, { recursive: true, mode: 0o700 });
    const a = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.codex', 'auth.json'), 'utf8'));
    delete a.OPENAI_API_KEY; if (a.tokens) a.tokens.refresh_token = ''; a.last_refresh = new Date().toISOString();
    fs.writeFileSync(path.join(prof, 'auth.json'), JSON.stringify(a), { mode: 0o600 });
    }
    agentCfg = path.join(tmp, 'config.json');
    fs.writeFileSync(agentCfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: r.agentToken, machineId: r.machineId, machineName: r.machineName, dataDir: path.join(tmp, 'agent-data'), projects }, null, 2));
    startAgent(); return 'ok';
  },
  js: ({ page = 'm', expr }) => pages[page].js(expr),
  async goto({ page = 'm', hash }) { await pages[page].js(`location.hash=${JSON.stringify(hash)}`); await sleep(1200); return 'ok'; },
  async reload({ page = 'm' }) { await pages[page].cmd('Page.reload'); await sleep(3000); return 'ok'; },
  async say({ page = 'm', text, sel = '#msg', send = '#send-btn' }) {
    const p = pages[page]; await p.js(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.focus();})()`);
    await p.cmd('Input.insertText', { text }); await sleep(300); await p.js(`document.querySelector(${JSON.stringify(send)}).click()`); await sleep(800); return 'ok';
  },
  async tap({ page = 'm', text, sel = 'button,a,[role=button]', nth = 0 }) {
    const p = pages[page];
    const r = await p.js(`(()=>{const es=[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e=>e.getClientRects().length&&${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'});const e=es.at(${nth});if(!e)return null;e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2,t:e.innerText}})()`);
    if (!r) return '没找到';
    await sleep(200);
    if (p.mobile) { await p.cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] }); await p.cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
    else for (const type of ['mousePressed', 'mouseReleased']) await p.cmd('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await sleep(900); return r.t;
  },
  async shot({ page = 'm', name }) { const r = await pages[page].cmd('Page.captureScreenshot', { format: 'png' }); const f = path.join(OUT, name + '.png'); fs.writeFileSync(f, Buffer.from(r.result.data, 'base64')); return f; },
  chat({ n = 12 }) {
    const s = sessions().find((x) => x.type === 'supervisor'); if (!s) return '（没有聊天）';
    return eventsOf(s.id).filter((e) => ['user', 'sup_msg', 'notice', 'sup_choice'].includes(e.kind)).slice(-n).map((e) => `[${new Date(e.ts).toLocaleString('zh-CN')}] ${e.kind === 'user' ? '用户' + (e.source ? `(${e.source})` : '') : e.kind === 'sup_msg' ? 'Awen' : e.kind}：${e.text ?? JSON.stringify(e)}${e.options ? '\n   按钮：' + e.options.map((o) => o.label).join(' | ') : ''}`).join('\n---\n');
  },
  sessions: () => sessions().map((s) => `${s.id} ${s.type ?? ''} ${s.state} ${s.title ?? ''} ${s.pending ? '等用户：' + JSON.stringify(s.pending).slice(0, 700) : ''}`).join('\n'),
  events: ({ id, n = 20 }) => eventsOf(id).slice(-n).map((e) => JSON.stringify(e).slice(0, 600)).join('\n'),
  rules: () => { const f = path.join(data, 'memory', acc().id + '.json'); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).text : '（空）'; },
  /** 等 Awen 和执行 AI 都停下：执行会话看 state，Awen 看 relay 日志里一轮的开始 / 结束配不配对 */
  async settle({ ms = 480000, quiet = 40000 }) {
    const t0 = Date.now(); let still = Date.now(), last = '';
    while (Date.now() - t0 < ms) {
      const busy = sessions().some((s) => ['running', 'queued', 'starting'].includes(s.state));
      const starts = (relayLog.match(/开始一轮/g) ?? []).length, ends = (relayLog.match(/\[timing\] awen r=.* user .*端到端/g) ?? []).length;
      const sig = sessions().map((s) => s.id + s.state + s.lastSeq).join() + starts + ends;
      if (busy || starts > ends || sig !== last) { still = Date.now(); last = sig; }
      if (Date.now() - still > quiet) return `停下了（${Math.round((Date.now() - t0) / 1000)} 秒）`;
      await sleep(1000);
    }
    return '还没停：' + ops.sessions();
  },
  async clock({ hours }) { const v = Number(fs.readFileSync(clock, 'utf8')) + hours * 3600_000; fs.writeFileSync(clock, String(v)); for (const p of Object.values(pages)) await setClock(p.cmd, v); await sleep(500); return new Date(Date.now() + v).toLocaleString('zh-CN'); },
  log: ({ who = 'relay', n = 3000 }) => (who === 'relay' ? relayLog : agentLog).slice(-n),
  info: () => ({ tmp, base, acc: acc() }),
};
const server = http.createServer(async (req, res) => {
  let b = ''; for await (const d of req) b += d;
  try { const { op, ...a } = JSON.parse(b); const r = await ops[op](a); res.end(typeof r === 'string' ? r : JSON.stringify(r, null, 1) ?? ''); } catch (e) { res.end('✘ ' + (e.stack ?? e)); }
});
server.requestTimeout = 0;
server.listen(ctl, '127.0.0.1');
fs.writeFileSync(PORTFILE, JSON.stringify({ ctl, port, tmp }));
console.log('准备好了', base, tmp);
let ending = false;
async function end() {
  if (ending) return; ending = true;
  fs.rmSync(path.join(home, '.codex', 'auth.json'), { force: true });
  for (const p of procs) p.kill();
  await sleep(3000);
  for (const p of procs) if (p.exitCode === null) p.kill('SIGKILL');
  fs.rmSync(path.join(home, 'Library/Keychains'), { force: true }); // 先拆链接，再清临时目录
  if (!process.env.NU_KEEP) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  process.exit(0);
}
process.on('SIGTERM', end); process.on('SIGINT', end);
