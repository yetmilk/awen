// 真实路径端到端：「待你处理」按用户规矩里的优先级排（relay/src/needsorder.ts）。真 relay + 真电脑端 + 真 Claude + 真浏览器。
// 1. 执行 AI 用 report_status 直接问用户、带 expires_in_sec → 页面有倒计时、按规矩排在该在的档；快到期推送一次、过期标出来
// 2. 挂着的几件由 Awen（低档型号）对档；换一份写法完全不同的规矩、换成没写优先级的，顺序跟着变
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-needsorder-real.mjs relay
//   RULE_FILE=文件：另外按这份规矩排一次，打印每件的档（拿真实用户的写法试，不写进仓库）
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const RELAY = path.resolve(process.argv[2] ?? 'relay'), SRC = path.resolve(RELAY, '..');
const port = await new Promise(r => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-needsorder-'))), at = (...p) => path.join(tmp, ...p);
const git = (...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd: at('proj') });
fs.mkdirSync(at('proj')); fs.mkdirSync(at('data'));
git('init', '-q', '-b', 'main');
fs.writeFileSync(at('proj', 'README.md'), '# 官网改版\n首页有蓝、白两套图。演示名额由外部系统发放，拿到后过一会儿就作废。\n');
git('add', '.'); git('commit', '-qm', 'init');
const REMIND = 60_000;
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-needsorder', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on',
    UASK_TICK_MS: '1000', UASK_REMIND_BEFORE_MS: String(REMIND), NEEDS_ORDER_TICK_MS: '3000' } });
let dump, log = '', alog = '', failed = false, web, chrome, agent;
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
const until = async (fn, name, ms = 120_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(200); } throw Error('等不到：' + name); };
const opened = (ws, name) => new Promise((r, no) => { ws.onopen = r; ws.onerror = ws.onclose = () => no(Error(name + ' 没连上')); setTimeout(() => no(Error(name + ' 连接超时')), 15_000); });
try {
  await until(() => fetch(`http://127.0.0.1:${port}/api/version`).then(() => true, () => false), 'relay', 30_000);
  const cfg = at('config.json'), home = at('home');
  fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-needsorder', machineId: 'mac', machineName: 'E2E 电脑', dataDir: at('agent-data'), projects: [{ id: 'demo', name: '官网改版', path: at('proj') }] }));
  const env = { ...testAgentEnv(home, cfg), ERRAND_MANAGED: 'manual', ERRAND_SESSION_HOST: '0', GIT_CEILING_DIRECTORIES: tmp };
  fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
  fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains')); // 只借本机的 Claude 登录
  agent = spawn(path.join(SRC, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: path.join(SRC, 'agent'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  agent.stdout.on('data', d => alog += d); agent.stderr.on('data', d => alog += d);
  const { token } = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const msgs = [], pushes = [];
  web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`);
  web.onmessage = e => msgs.push(JSON.parse(e.data));
  await opened(web, '网页 ws');
  let n = 0;
  const call = async m => { const reqId = 'r' + ++n; web.send(JSON.stringify({ ...m, reqId })); const r = await until(() => msgs.find(x => x.t === 'reply' && x.reqId === reqId), m.t, 20_000); assert.ok(r.ok, m.t + ' ' + r.error); return r.data; };
  const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
  const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
  pws.onmessage = e => { const m = JSON.parse(e.data); if (m.t === 'ping') pws.send(JSON.stringify({ t: 'pong', ts: m.ts })); if (m.t === 'push' || m.t === 'clear') { pushes.push({ ...m, at: Date.now() }); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
  await opened(pws, '推送 ws');
  pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));
  await until(() => /电脑已连接/.test(log), '电脑端连上', 60_000);
  console.log('· 电脑端连上了');
  const model = process.env.E2E_MODEL || 'claude-haiku-5-5';
  await call({ t: 'set_supervisor', machineId: 'mac', model, leadModel: model });
  await call({ t: 'set_awen_models', models: { manager: model, accept: model, voice: model, background: model, quick_query: model, habits: model } });
  const A = '# 通用\n- 先说结论，别太长\n- 改代码先跑测试，优先修线上问题\n- 待你处理这么排：先放客户或外面的人在等我回话的；再放要我登录授权的；剩下的随便。同一类里快到期的在前，其他新的在前。\n';
  const B = '# 通用\n- 先说结论，别太长\n- 要我看成品、点头验收的最烦人，老攒着，等我处理的事里把它们顶到最前面给我，别的往后放，放得久的先给我看。\n';
  const NONE = '# 通用\n- 先说结论，别太长\n- 改代码先跑测试\n';
  await call({ t: 'mem_set', text: A });

  console.log('· 规矩写好，开始建事项');

  // 执行 AI 真的去问：让它们同时跑，只管问，不要自己定
  const make = async (title, text) => { const { task } = await call({ t: 'task_create', title, text, projectId: 'mac/demo', machineId: 'mac' }); return { id: task.id, sid: task.sessionIds[0], title }; };
  const ASK = '这一步只有我本人能定，你和 Awen 都不要替我选。不用看代码、不用改文件，直接用 report_status 的 needs_decision 问我，问完就结束这一轮。';
  const jobs = [
    await make('首页换图', `首页的图用蓝色还是白色那套？${ASK}`),
    await make('报价回复', `外面的客户发来消息，在等我回：报价给标准价还是九折？${ASK}`),
    await make('约演示时段', `演示名额刚拿到，上午和下午两个时段选一个，系统写明从现在起 150 秒后作废。${ASK}`),
  ];
  const session = j => msgs.findLast(m => m.t === 'session' && m.session.id === j.sid)?.session;
  const events = j => fs.readFileSync(at('data', 'events', j.sid + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  dump = () => {
    for (const f of fs.readdirSync(at('data', 'needsorder'))) console.error('· 存的档', fs.readFileSync(at('data', 'needsorder', f), 'utf8'));
    console.error('· 各件', JSON.stringify(jobs.map(j => [j.title, j.sid, session(j)?.pending])), '\n· 推送', JSON.stringify(pushes), '\n· 现在', Date.now());
  };
  await until(() => jobs.every(j => session(j)?.pending), '三个执行 AI 都停下来问', 150_000);
  const slot = jobs[2], rep = events(slot).findLast(e => e.kind === 'report'), p0 = session(slot).pending;
  console.log('· 执行 AI 报的', JSON.stringify({ status: rep.status, text: rep.text.slice(0, 80), expiresInSec: rep.expiresInSec }));
  assert.ok(rep.expiresInSec > 0 && rep.expiresInSec <= 150, '执行 AI 自己带上了时限');
  assert.equal(p0.expiresAt, rep.ts + rep.expiresInSec * 1000);
  assert.ok(jobs.slice(0, 2).every(j => !session(j).pending.expiresAt), '没说时限的没有');
  console.log('✔ 执行 AI 用 report_status 登记了带时限的提问，从它报的那一刻起算');

  chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + at('chrome'), '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  const dport = await until(() => fs.existsSync(at('chrome', 'DevToolsActivePort')) && fs.readFileSync(at('chrome', 'DevToolsActivePort'), 'utf8').split('\n')[0], '浏览器', 30_000);
  const tab = await until(async () => (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find(x => x.type === 'page'), '页面', 10_000);
  const cdp = new WebSocket(tab.webSocketDebuggerUrl), wait = new Map(); let cid = 0;
  await opened(cdp, '浏览器 ws');
  cdp.onmessage = e => { const m = JSON.parse(e.data); wait.get(m.id)?.(m.result); };
  const cmd = (method, params = {}) => new Promise(r => { wait.set(++cid, r); cdp.send(JSON.stringify({ id: cid, method, params })); });
  const js = async x => (await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result?.value;
  await cmd('Page.enable');
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('rc_token', ${JSON.stringify(token)})` });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/#/needs` });
  const page = () => js(`[...document.querySelectorAll('.needs-page h2')].map(h => h.textContent.replace(/^#\\d+\\s*/, '').replace(/官网改版$/, '')).filter(x => x !== '不属于事项').join('、')`); // 主分支有新提交时会多一张“电脑端要更新”，不是这里要看的
  const settle = async (want, name, ms = 45_000) => { const t0 = Date.now(); let g; await until(async () => want(g = (await page()) ?? ''), name, ms).catch(() => {}); assert.ok(want(g), `${name}：${g}`); console.log(`✔ ${name}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）：${g}`); };
  const seq = (...ts) => g => g === ts.map(t => t.title).join('、');
  const [img, price] = jobs;
  await settle(seq(price, slot, img), '规矩甲：客户在等的最前，其余快到期的在前');
  assert.match(await js(`document.querySelector('[data-dcard="${slot.sid}"] .ua-left')?.textContent`), /^\d:\d\d 后过期$/);
  fs.mkdirSync('out', { recursive: true });
  await js(`document.querySelectorAll('.rn-close,[data-rn-close]').forEach(x => x.click())`); await sleep(500);
  fs.writeFileSync('out/needsorder-real.png', Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  console.log('✔ 卡片上有倒计时；shot out/needsorder-real.png');

  await call({ t: 'mem_set', text: NONE });
  await settle(seq(slot, ...[img, price].sort((a, b) => session(b).pending.since - session(a).pending.since)), '没写优先级：有时限的最前，其余新的在前');

  const push = await until(() => pushes.find(m => m.t === 'push' && m.tag === 's:' + slot.sid), '过期前的提醒', 150_000);
  const lead = (p0.expiresAt - push.at) / 1000;
  assert.match(push.title, /^快过期了/);
  assert.ok(lead > 0 && lead <= REMIND / 1000 + 1, '到期前 ' + lead);
  console.log(`✔ 到期前 ${Math.round(lead)} 秒推了一次：${push.title} / ${push.body}`);
  await settle(g => g.endsWith(slot.title), '过期了：排到最后', 90_000);
  assert.ok(events(slot).some(e => e.kind === 'notice' && /过期了，用户还没处理/.test(e.text)));
  assert.equal(pushes.filter(m => m.t === 'push' && m.tag === 's:' + slot.sid).length, 1, '只提醒一次');

  // 真的卡片：聊天里 Awen 用工具挂的太随机，这里让执行 AI 的事项之外再放几件，对档照样由真模型做
  const acc = fs.readdirSync(at('data', 'needsorder')).find(f => f.endsWith('.json')).slice(0, -5);
  const saved = () => JSON.parse(fs.readFileSync(at('data', 'needsorder', acc + '.json'), 'utf8'));
  await call({ t: 'mem_set', text: B });
  const look = await make('海报成品', `海报做好了，请我看成品、点头验收，按钮写“验收通过”和“要改”。${ASK}`);
  await until(() => session(look)?.pending, '第四个执行 AI 问', 90_000);
  await settle(g => g.startsWith(look.title) && g.endsWith(slot.title), '规矩乙：要验收的顶到最前');
  await until(() => saved().rule.old, '同一档放得久的在前', 5000);
  const rest = [img, price].sort((a, b) => session(a).pending.since - session(b).pending.since);
  await settle(seq(look, ...rest, slot), '规矩乙：别的等得久的在前');
  console.log('· 读出来的档', JSON.stringify(saved().rule));

  if (process.env.RULE_FILE) {
    await call({ t: 'mem_set', text: fs.readFileSync(process.env.RULE_FILE, 'utf8') });
    const s = await until(() => { const x = saved(); return x.rule.tiers.length > 2 && Object.keys(x.ranks).length >= 3 && x; }, '照这份规矩排好', 60_000);
    const name = k => [...jobs, look].find(j => k.includes(j.sid))?.title;
    console.log('· 读出来的档', JSON.stringify(s.rule, null, 1), '\n· 各件', JSON.stringify(Object.entries(s.ranks).map(([k, v]) => [name(k), v.tier])), '\n· 页面', await page());
    // 不丢卡：服务器上还在等用户的，页面上都要有；没有的说明去哪了
    const waiting = () => [...jobs, look].filter(j => { const p = session(j).pending; return p && !p.held; });
    const gone = open => { for (const j of [...jobs, look].filter(j => !open.includes(j))) console.log('· 已不在等用户：', j.title, JSON.stringify(session(j).pending ?? null), '\n  ', events(j).slice(-6).map(e => `${e.kind}:${(e.text ?? '').slice(0, 90).replace(/\n/g, ' ')}`).join('\n   '), '\n  ', log.split('\n').filter(l => l.includes('[manager]') && l.includes(j.id)).join('\n   ').slice(0, 600)); };
    gone(waiting());
    await sleep(15_000); // 等 Awen 对第四件的判断也落定
    const shown = await page(), open = waiting();
    gone(open);
    assert.deepEqual(shown.split('、').sort(), open.map(j => j.title).sort(), '在等用户的一件不少');
    console.log('✔ 在等用户的一件不少：' + shown);
  }
  console.log('\n全部通过');
} catch (err) {
  failed = true;
  dump?.();
  console.error('✘', err, '\n--- relay\n' + log.slice(-2500), '\n--- agent\n' + alog.slice(-1500));
} finally {
  chrome?.kill(); agent?.kill(); web?.close(); await sleep(500); relay.kill(); await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
