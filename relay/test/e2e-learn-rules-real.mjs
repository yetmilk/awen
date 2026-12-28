// 真实路径端到端：Awen 学规矩。临时 relay + 真的电脑端（借本机 Codex 登录跑真模型）+ 真浏览器。数据全在临时目录，规矩是编的。
// 1. 用户在聊天里说几句 → 回看（habits）真的跑：要改已有的攒着等一起过、记的是原因、“谁用都一样”的当产品改进提出来，不进规矩；
// 2. 用户挂一个定时 → 到点那一轮（没有用户发话）Awen 自己改规矩 → 用户收到一张前后对比，能改回原样。
// 用法（仓库根目录，要登录过 Codex）：node relay/test/e2e-learn-rules-real.mjs relay；截图和证据在 out/learn-rules*
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from '../node_modules/playwright-core/index.mjs';

const RELAY = path.resolve(process.argv[2] ?? 'relay'), AGENT = path.resolve(RELAY, '..', 'agent');
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-learn-rules-'));
const data = path.join(tmp, 'relay'), proj = path.join(tmp, 'site');
for (const d of [data, proj]) fs.mkdirSync(d);
fs.writeFileSync(path.join(proj, 'README.md'), '# 官网改版\n');
execFileSync('git', ['init', '-q'], { cwd: proj });
const token = 'agtok-e2e-learn-rules';
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: token, AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '1000', AWEN_HABITS_CHECK_MS: '2000', AWEN_HABITS_MIN: '3', AWEN_HABITS_RETRY_MS: '5000' } });
let log = '', alog = '', ok = 0, bad = 0, agent, browser, sup, rq = 0;
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
const check = (c, name, extra) => { if (c) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const until = async (fn, what, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(200); } throw Error(`等不到 ${what}\n${log.slice(-2000)}\n${alog.slice(-1500)}`); };
const seen = [], replies = new Map(), evidence = {};
fs.mkdirSync('out', { recursive: true });
const DOC = `# 通用
- 先说结论
- 更新官网不用等没人访问的时候，直接做。
- 更新官网直接做，不用等没人访问的时候，访客不受影响（12-20）
- 转来的聊天记录、压缩包，读完要分析内容（12-21）

# 项目：官网改版
- 默认终点：只在本地
- 截图发手机版的
- 截图都发手机版的给我看（12-20）
`;
const items = (t) => t.split('\n').filter((l) => /^- /.test(l));
try {
  const base = `http://127.0.0.1:${port}`;
  await until(() => fetch(base + '/api/version').catch(() => 0), '启动', 30_000);
  const cfg = path.join(tmp, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: token, machineId: 'e2e-learn', machineName: '示例电脑', dataDir: path.join(tmp, 'agent'), projects: [{ id: 'site', name: '官网改版', path: proj }] }));
  const codexHome = path.join(tmp, 'home', '.codex');
  fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  const kc = path.join(tmp, 'home', 'Library', 'Keychains');
  // E2E_ENGINE=claude：只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据）；默认用 Codex
  if (process.env.E2E_ENGINE === 'claude') {
    fs.mkdirSync(path.dirname(kc), { recursive: true });
    fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), kc);
  } else {
    fs.copyFileSync(path.join(os.homedir(), '.codex', 'auth.json'), path.join(codexHome, 'auth.json'));
    fs.chmodSync(path.join(codexHome, 'auth.json'), 0o600);
  }
  process.once('exit', () => { fs.rmSync(kc, { force: true }); fs.rmSync(tmp, { recursive: true, force: true }); });
  agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: { ...testAgentEnv(path.join(tmp, 'home'), cfg), CODEX_HOME: codexHome, GIT_CEILING_DIRECTORIES: tmp }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [agent.stdout, agent.stderr]) s.on('data', (d) => (alog += d));
  await until(() => /电脑已连接/.test(log), '电脑端连上', 60_000);
  await sleep(3000);
  const login = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  web.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'reply') replies.set(m.reqId, m); if (m.t === 'state') sup = m.supervisor?.id ?? sup; if (m.t === 'events' && m.sessionId === sup) seen.push(...m.events); };
  await new Promise((r) => (web.onopen = r));
  const call = async (m) => { const reqId = 'r' + ++rq; web.send(JSON.stringify({ ...m, reqId })); const r = await until(() => replies.get(reqId), m.t, 10_000); if (!r.ok) throw Error(r.error); return r.data; };
  const text = async () => (await call({ t: 'mem_get' })).text;
  const rounds = () => seen.filter((e) => e.kind === 'sup_round').length;
  await call({ t: 'mem_set', text: DOC });

  // ---- 1. 从相处里学 ----
  for (const t of ['官网更新怎么又在等没人访问？直接更就行，访客不受影响的，等着只会拖慢', '我转给你的东西，看完就直接去办，别再回来问我要干嘛。交给你就是要你办的',
    '你每次开完事项我都得自己去翻在哪。开完就该自动把事项卡片带给我，这个换谁用都一样吧，是产品该做的']) { web.send(JSON.stringify({ t: 'sup_send', text: t })); await sleep(300); }
  await until(() => { try { return Object.values(JSON.parse(fs.readFileSync(path.join(data, 'awen-habits.json'), 'utf8')))[0]?.at; } catch { return 0; } }, '回看跑完', 300_000);
  await until(() => seen.some((e) => e.kind === 'sup_msg' && !e.options && !e.learned?.length) || seen.filter((e) => e.kind === 'sup_msg' && e.learned).length > 1, '聊天那一轮回话', 240_000);
  await sleep(8000);
  const t1 = await text();
  evidence.learned = t1; evidence.chat = seen.filter((e) => ['sup_msg', 'notice'].includes(e.kind)).map((e) => ({ kind: e.kind, text: e.text, learned: e.learned, options: e.options?.map((o) => o.label) }));
  console.log(t1, '\n', JSON.stringify(evidence.chat, null, 1));
  // 要改写、合并已有的：先攒着等一起过（together.ts），规矩原样
  const held = Object.values(JSON.parse(fs.readFileSync(path.join(data, 'together.json'), 'utf8'))).flatMap((a) => a.pending);
  console.log('攒着的', JSON.stringify(held, null, 1));
  // 聊天里他刚说的那句她当场改的，要在聊天里给看前后对比；后台回看的不能动
  const shownBefore = seen.flatMap((e) => e.learned ?? []).flatMap((x) => x.before ?? []).map((b) => b.text);
  check(items(DOC).every((l) => t1.includes(l) || shownBefore.some((b) => l.includes(b))), '已有的规矩没有背着用户改的', { shownBefore });
  const handed = held.filter((p) => p.replaces.some((x) => /转来的/.test(x))).map((p) => p.line);
  check(handed.length === 1 && /办/.test(handed[0]), '“转来的东西”那条想改成他真正的意思（交给你就是要办）', handed);
  check(!/卡片/.test(t1), '“谁用都一样”的没进规矩');
  check(!seen.some((e) => e.options?.some((o) => o.feedback || o.idea)), '不往聊天发改进卡（12-24）');
  check(/默认终点：只在本地/.test(t1), '默认终点没动');

  // ---- 2. 定时轮自己改规矩 ----
  await call({ t: 'mem_set', text: DOC });
  const at = new Date(Math.ceil(Date.now() / 60_000 + 1) * 60_000 + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
  const r0 = rounds();
  web.send(JSON.stringify({ t: 'sup_send', text: `挂一个一次性定时，${at}：把我规矩里说同一件事的合成一条。现在先别改，到点再改。挂好说一声。` }));
  await until(() => rounds() > r0, '挂定时', 240_000);
  check((await text()) === DOC.trim(), '挂定时的时候没动规矩');
  const n0 = seen.length;
  await until(() => seen.slice(n0).some((e) => e.learned?.length), '到点改了规矩并告诉用户', 420_000);
  await sleep(6000);
  const t2 = await text(), fresh = seen.slice(n0);
  evidence.wake = { text: t2, events: fresh.filter((e) => ['sup_msg', 'notice', 'user'].includes(e.kind)).map((e) => ({ kind: e.kind, text: e.text, learned: e.learned })) };
  console.log(t2, '\n', JSON.stringify(evidence.wake.events, null, 1));
  check(!fresh.some((e) => e.kind === 'user'), '这一轮用户没发话');
  check(items(t2).length === items(DOC).length - 2, '两处重复都合掉了', items(t2));
  const cards = fresh.flatMap((e) => (e.learned ?? []).map((x, i) => ({ seq: e.seq, i, x })));
  check(cards.length && cards.every((c) => c.x.before?.length || c.x.off), '用户收到知会：改写的带原来的写法，删掉的写明是哪条');

  // ---- 3. 真浏览器里看、点【改回原样】 ----
  browser = await chromium.launch({ executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  const pages = {};
  for (const [name, o] of Object.entries({ phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, desk: { viewport: { width: 1280, height: 800 } } })) {
    const p = (pages[name] = await (await browser.newContext({ ...o, deviceScaleFactor: 2, serviceWorkers: 'block' })).newPage());
    await p.goto(base);
    await p.locator('input[type=password]').waitFor();
    if (await p.locator('input[name=username], #username').count()) await p.locator('input[name=username], #username').first().fill('admin');
    await p.locator('input[type=password]').fill('pw123456');
    await p.keyboard.press('Enter');
    await sleep(1500);
    await p.goto(base + '/#/sup');
    await p.locator('.ln-card').last().waitFor();
    await sleep(1500); // 刚进聊天会整块重画一次
    await p.locator('.ln-card').last().scrollIntoViewIfNeeded();
    await sleep(800);
    await p.screenshot({ path: `out/learn-rules-${name}.png` });
  }
  const card = pages.phone.locator('.ln-card').last();
  const act = (await card.locator('[data-ln-act=back]').count()) ? 'back' : 'on';
  const was = act === 'back' ? await card.locator('del').allTextContents() : [await card.getAttribute('data-ln-text')];
  await card.locator(`[data-ln-act=${act}]`).click();
  await until(async () => { const t = await text(); return was.every((w) => t.includes(w)); }, '改回去', 15_000);
  check(was.length > 0, `点【${act === 'back' ? '改回原样' : '恢复'}】：原来的都回来了`);
  await sleep(500);
  await pages.phone.screenshot({ path: 'out/learn-rules-phone-back.png' });
} catch (err) { bad++; console.log('✘', err.stack); }
fs.writeFileSync('out/learn-rules.json', JSON.stringify(evidence, null, 2));
console.log(`\n${ok} 通过，${bad} 失败`);
await browser?.close();
agent?.kill(); relay.kill();
await sleep(1000);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
