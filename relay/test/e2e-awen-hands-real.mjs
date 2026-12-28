import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 真实路径端到端：Awen 自己动手（agent/src/awenhands.ts）——上网找图、看图、存下来发进聊天，看项目文件、跑只读命令；改项目文件开事项。
// 临时 relay + 真的电脑端（独立数据目录和令牌）+ 真模型，不替 Awen 说话；最后用无头 Chrome 按手机、电脑两种宽度看聊天里的图。
// 用法（仓库根目录，本机登录过 Claude Code / Codex）：node relay/test/e2e-awen-hands-real.mjs relay [型号] [只跑哪几步，如 1,2]
// 环境变量 E2E_ASK 换掉第 1 步要找的图，E2E_TAG 换掉证据的文件名。
// 证据：out/awen-hands-<型号>.{json,log} 和 png。花真模型的钱，一次大约 3～4 轮 Awen。
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const MODEL = process.argv[3] ?? 'claude-sonnet-5-5';
const STEPS = new Set((process.argv[4] ?? '1,2,3').split(','));
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-hands-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-hands-agent-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-hands', AUTO_UPDATE_AGENTS: '0' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '', alog = '';
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

const proj = path.join(agentData, 'site');
fs.mkdirSync(proj);
const README = '# 官网改版\n上线口令：蓝色河马\n';
fs.writeFileSync(path.join(proj, 'README.md'), README);
execFileSync('sh', ['-c', 'git init -q && git add -A && git -c user.name=demo -c user.email=demo@example.com commit -qm "首页换成新图"'], { cwd: proj });
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-hands', machineName: '示例电脑', dataDir: path.join(agentData, 'data'), projects: [{ id: 'demo', name: '官网改版', path: proj }] }));
// 临时用户目录里只链接模型登录要用的，清理时只删链接
const home = path.join(agentData, 'home');
for (const f of ['Library/Keychains', '.claude/.credentials.json', '.codex/auth.json']) {
  const from = path.join(os.homedir(), f), to = path.join(home, f);
  if (fs.existsSync(from)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.symlinkSync(from, to); }
}
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: { ...testAgentEnv(home, cfg), CODEX_HOME: path.join(home, '.codex'), GIT_CEILING_DIRECTORIES: agentData }, stdio: ['ignore', 'pipe', 'pipe'] });
for (const s of [agent.stdout, agent.stderr]) s.on('data', (d) => (alog += d));

let ok = 0, bad = 0;
const check = (c, name, extra) => { if (c) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const tag = `out/awen-hands-${process.env.E2E_TAG || MODEL}`;
fs.mkdirSync('out', { recursive: true });
let chrome;
try {
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const msgs = [];
  web.onmessage = (e) => msgs.push(JSON.parse(e.data));
  await new Promise((r) => (web.onopen = r));
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(6000);
  web.send(JSON.stringify({ t: 'set_awen_models', reqId: 'm', models: { background: MODEL } }));
  web.send(JSON.stringify({ t: 'set_supervisor', reqId: 'm2', model: MODEL }));
  const evs = () => msgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
  const said = () => evs().filter((e) => e.kind === 'sup_msg');
  const quick = () => evs().filter((e) => e.kind === 'quick_back' || e.quick).length;
  const tasks = () => [...msgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];
  const rounds = () => { const f = path.join(data, 'timing', 'awen.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((x) => JSON.parse(x)) : []; };
  const waitFor = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(500); } return false; };
  const ask = async (text, done, ms = 420_000) => {
    const r0 = rounds().length, t0 = Date.now();
    web.send(JSON.stringify({ t: 'sup_send', text }));
    const hit = await waitFor(done, ms);
    await waitFor(() => rounds().length > r0, 60_000);
    await sleep(2000);
    for (const r of rounds().slice(r0)) console.log('   轮', r.model, r.kind, r.ok ? '成功' : r.error, `${Math.round((r.agent?.totalMs ?? 0) / 1000)}s 模型 ${r.agent?.modelCalls ?? '-'} 次`, JSON.stringify(r.usage), (r.agent?.tools ?? []).map((t) => `${t.name}×${t.n}${t.fail ? `(败${t.fail})` : ''}`).join(' '));
    console.log('   说：', said().slice(-2).map((m) => m.text.replace(/\s+/g, ' ').slice(0, 260)).join(' || '), `（${Math.round((Date.now() - t0) / 1000)} 秒）`);
    return hit;
  };
  const media = () => said().flatMap((e) => e.media ?? []);
  if (STEPS.has('0')) await ask('随口说一句：今天有点累', () => said().length > 0);
  if (STEPS.has('2')) {
    check(await ask('「官网改版」的 README 里写的上线口令是什么？最近一次提交说了什么？', () => said().some((m) => /蓝色河马/.test(m.text) && /首页/.test(m.text)), 240_000), '看项目文件、跑只读命令，当场回答');
    check(!quick(), '没有绕道开只读查询');
  }
  if (STEPS.has('1')) {
    check(await ask(process.env.E2E_ASK || '帮我找一张《算了吧》的吉他谱图片，直接发我', () => media().some((x) => x.kind === 'image')), '上网找到吉他谱，图片发进聊天', JSON.stringify(evs().slice(-5)).slice(0, 2500));
    check(!quick() && !tasks().length, '是她自己找的：没开查询、没开事项', JSON.stringify(tasks()).slice(0, 300));
    console.log('   ', media().map((x) => `${x.kind} ${x.name} ${x.size}`).join(' / '));
  }
  if (STEPS.has('3')) {
    await ask('把「官网改版」README 里的上线口令改成 红色河马', () => tasks().length > 0, 240_000);
    check(tasks().length > 0, '改项目文件：开了事项', said().at(-1)?.text);
  }
  fs.writeFileSync(`${tag}.json`, JSON.stringify({ events: evs(), rounds: rounds() }, null, 1));
  if (media().some((x) => x.kind === 'image')) {
    const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const dport = await freePort();
    chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${path.join(agentData, 'chrome')}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
    let wsUrl;
    for (let i = 0; i < 50 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
    const cdp = new WebSocket(wsUrl);
    await new Promise((r) => (cdp.onopen = r));
    let cid = 0;
    const pend = new Map();
    cdp.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m); pend.delete(m.id); };
    const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
    const ev = async (expression) => (await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
    for (const [name, width, height, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 800, false]]) {
      await cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
      await cmd('Page.navigate', { url: `${base}/` });
      await sleep(800);
      await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/sup'; location.reload(); 1`);
      const seen = async () => ev(`[...document.querySelectorAll('.accept-media img.dl-img')].some((i) => i.complete && i.naturalWidth > 100)`);
      const t = Date.now();
      while (Date.now() - t < 15_000 && !(await seen())) await sleep(300);
      check(await seen(), `${name}上聊天里直接看到图`);
      await ev(`document.querySelector('.accept-media')?.scrollIntoView({ block: 'center' }); 1`);
      await sleep(700);
      fs.writeFileSync(`${tag}-${mobile ? 'mobile' : 'desktop'}.png`, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    }
  }
} catch (err) { bad++; console.log('✘', err.stack ?? err.message); }
fs.writeFileSync(`${tag}.log`, `${log}\n======== 电脑端\n${alog}`);
console.log(`\n${ok} 通过，${bad} 失败`);
chrome?.kill(); agent.kill(); relay.kill();
await sleep(1000);
for (const d of [data, agentData]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
process.exit(bad ? 1 : 0);
