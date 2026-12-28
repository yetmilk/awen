// 真实路径端到端：用户在事项页拍板，Awen 马上接住（relay/src/pagereview.ts，12-23 #536）。真 relay + 真电脑端 + 真 Claude，隔离同 e2e-chatprocess-real.mjs。
// 1. 聊天里开“只查不改”的事项 → 执行 AI 查完问补不补 → 用户在事项页回“三处都补，补完合进 main”
//    → 执行 AI 还在干时 Awen 就看过了：目标、终点跟着改，账上有着落；同项目另一个在改同一处的事项交到她眼前；
// 2. 执行 AI 忙着时又说一句（排队）：不等它发出去就看；3. 做完在聊天里交差：引用当初那句，说得上他在事项里定了什么。
// 4. 点执行 AI 给的选项按钮：算回答它，执行 AI 闷头干也不欠回音、聊天里没有“回你了”；Awen 照样看一次。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-pagereview-real.mjs relay
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const RELAY = path.resolve(process.argv[2] ?? 'relay');
const SRC = path.resolve(RELAY, '..');
const port = await new Promise(r => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-pagereview-'));
const at = (...p) => path.join(tmp, ...p);
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd, encoding: 'utf8' }).trim();


const MAIN = path.join(fs.realpathSync(tmp), 'proj');
fs.mkdirSync(MAIN);
git(MAIN, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(MAIN, 'README.md'), '# 示例项目\n');
fs.mkdirSync(path.join(MAIN, 'src'));
for (const f of ['pickup', 'refund', 'reorder']) fs.writeFileSync(path.join(MAIN, 'src', f + '.js'), `export function ${f}(order) {\n  order.state = '${f}';\n  // 这里漏了 notify(order)\n  return order;\n}\n`);
fs.writeFileSync(path.join(MAIN, 'src', 'notify.js'), "export function notify(order) { return fetch('http://127.0.0.1:9/hook', { method: 'POST', body: order.id }); }\n");
fs.writeFileSync(path.join(MAIN, 'slow-test.sh'), '#!/bin/sh\nsleep 170\necho 测试通过\n', { mode: 0o755 });
fs.writeFileSync(path.join(MAIN, 'long-check.sh'), '#!/bin/sh\nsleep 560\necho ok\n', { mode: 0o755 });
fs.writeFileSync(path.join(MAIN, 'CLAUDE.md'), '# 约定\n- 改完代码先提交，再在前台运行 ./slow-test.sh（timeout 设 300000），过了才算完；没有远端仓库，合进 main 用 git -C <主目录> merge。\n- 查问题要用户决定怎么改时，用 report_status 的 needs_decision 问。\n- 用户选定横幅颜色后是静默流程：直接写 banner.txt、提交、再前台运行 ./slow-test.sh，跑完之前一个字都不要输出。\n');
git(MAIN, 'add', '.');
git(MAIN, 'commit', '-qm', 'init');

fs.mkdirSync(at('data'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-e2e-pagereview', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000', AWEN_PAGE_LATE_MS: '40000', AWEN_PAGE_GRACE_MS: '8000', AWEN_PAGE_TICK_MS: '3000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-pagereview', machineId: 'e2e-pagereview', machineName: 'E2E 电脑', dataDir: at('agent-data'),
  projects: [{ id: 'demo', name: '示例项目', path: MAIN }] }));
const home = at('home');
const env = { ...testAgentEnv(home, cfg), ERRAND_MANAGED: 'manual', ERRAND_SESSION_HOST: '0', GIT_CEILING_DIRECTORIES: tmp };
// 只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据），其余设置一概不带
fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains'));
const agent = spawn(path.join(SRC, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: path.join(SRC, 'agent'), env, stdio: ['ignore', 'pipe', 'pipe'] });
agent.stdout.on('data', d => alog += d); agent.stderr.on('data', d => alog += d);

let failed = false, web, events = [];
try {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const msgs = [];
  web.onmessage = e => msgs.push(JSON.parse(e.data));
  await new Promise(r => web.onopen = r);
  let n = 0;
  const call = async m => { const reqId = 'r' + ++n; web.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 400; i++) { const r = msgs.find(x => x.t === 'reply' && x.reqId === reqId); if (r) { assert.ok(r.ok, m.t + ' ' + r.error); return r.data; } await sleep(50); } throw Error('没回复 ' + m.t); };
  const until = async (fn, name, ms = 240_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(300); } throw Error('等不到：' + name); };
  await until(() => /电脑已连接/.test(log), '电脑端连上', 60_000);
  await sleep(2000);
  const model = process.env.E2E_MODEL || 'claude-haiku-5-5', chatModel = process.env.E2E_CHAT_MODEL || 'claude-sonnet-5-5';
  await call({ t: 'set_supervisor', machineId: 'e2e-pagereview', model: chatModel, leadModel: chatModel });
  // manager 不设：用出厂默认的低档型号，和线上一样
  await call({ t: 'set_awen_models', models: { quick_query: model } });
  await call({ t: 'mem_set', text: '# 通用\n- 不用我亲自验收，做完核对过就收尾。\n\n# 项目：示例项目\n- 默认终点：只在本地\n' });
  const sup = () => msgs.findLast(m => m.t === 'supervisor')?.supervisor;
  const chat = () => [...new Map(msgs.filter(m => m.t === 'events' && m.sessionId === sup()?.id).flatMap(m => m.events).filter(e => ['user', 'sup_msg'].includes(e.kind)).map(e => [e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sup()?.id }));
  const all = () => { const d = at('data', 'tasks'); return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.json')).flatMap(f => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return Array.isArray(j) ? j : j.tasks ?? Object.values(j); }) : []; };
  const { task: other } = await call({ t: 'task_create', title: '通知模块换新通道', text: '准备把 src/notify.js 换成新通道、pickup / refund / reorder 三处调用都要跟着改。先在前台运行 ./long-check.sh（timeout 设 600000）等它跑完，再动手。', projectId: 'e2e-pagereview/demo', machineId: 'e2e-pagereview' });
  const n0 = Math.max(0, ...chat().map(e => e.seq));
  web.send(JSON.stringify({ t: 'sup_send', text: '在示例项目开个事项：查一下 src 里哪几处漏了 notify 通知。只查原因，先不改代码，查完问我补不补。' }));
  const t0 = await until(() => all().find(t => t.id !== other.id && t.sessionIds?.[0]), '聊天里开出事项', 240_000);
  const sid = t0.sessionIds[0], rec = () => all().find(t => t.id === t0.id);
  events = () => fs.readFileSync(at('data', 'events', sid + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const running = () => events().filter(e => e.kind === 'status').at(-1)?.state === 'running';
  await until(() => events().some(e => e.kind === 'report') && !running(), '查完问用户', 300_000);
  await sleep(4000);
  const before = rec();
  console.log('· 开始：', JSON.stringify({ goal: before.goal, endpoint: before.handoff?.endpoint }));
  console.log('· 执行 AI 问：', events().filter(e => e.kind === 'report').at(-1).text);

  // 1. 事项页拍板
  const s1 = Date.now();
  await call({ t: 'send', sessionId: sid, text: '三处都补，补完合进 main' });
  const got = await until(() => rec().workLog?.pageTalk?.[0]?.seen, 'Awen 看过这句', 120_000);
  await sleep(1500);
  const r1 = rec();
  console.log(`· Awen ${Math.round((got - s1) / 1000)} 秒后看过；这时执行 AI ${running() ? '还在干' : '已经停了'}`);
  console.log('· 现在：', JSON.stringify({ goal: r1.goal, endpoint: r1.handoff?.endpoint, talk: r1.workLog.pageTalk }));
  console.log('· 账：', JSON.stringify(r1.workLog.ledger.map(e => [e.by, e.text, e.open ? (e.seen ? '接住了' : '没回') : '']), null, 1));
  assert.ok(running(), '不等执行 AI 这一轮结束');
  assert.ok(r1.workLog.pageTalk[0].re, '带上他在回答哪句');
  assert.ok(r1.workLog.ledger.some(e => e.by === 'awen' && /接住了用户在事项页说的/.test(e.text)));
  assert.ok(r1.workLog.ledger.filter(e => e.by === 'page').every(e => e.seen), '账上有着落');
  assert.equal(r1.handoff.endpoint, 'main', '终点跟着他的话改');
  assert.notEqual(r1.goal, before.goal, '目标跟着改');
  console.log('✔ 拍板后执行 AI 还在干，Awen 已经接住，目标和终点跟着改');

  // 2. 忙着时又说一句
  if (running()) {
    await call({ t: 'send', sessionId: sid, text: '顺便在 README 里写一句这三处都会发通知' });
    const x = await until(() => rec().workLog.pageTalk.find(p => /README/.test(p.text) && p.seen), '忙着时说的也看过', 120_000);
    console.log('· 忙着时说的：', JSON.stringify(x), running() ? '（执行 AI 还在干）' : '');
    assert.ok(running(), '不等它发出去、不等一轮结束');
    console.log('✔ 执行 AI 忙着时说的也马上看');
    // 排着队又撤回：照它改的终点改回去（只在它还排着、没插进去时查）
    await call({ t: 'send', sessionId: sid, text: '改主意了，做完直接部署上线' });
    const y = await until(() => rec().workLog.pageTalk.find(p => /部署上线/.test(p.text) && p.seen), '排队的这句也看过', 120_000);
    const q = msgs.findLast(m => m.t === 'session' && m.session.id === sid)?.session.queued?.find(x => /部署上线/.test(x.text));
    console.log('· 又说一句上线：终点', rec().handoff.endpoint, y.seq ? '（已经发出去了）' : '（还排着队）');
    assert.ok(q && running(), '还排着队');
    assert.equal(rec().handoff.endpoint, 'deploy');
    web.send(JSON.stringify({ t: 'queue', sessionId: sid, id: q.id, action: 'cancel' }));
    await until(() => rec().handoff.endpoint === 'main', '撤回后终点改回去', 10_000);
    assert.ok(!rec().workLog.pageTalk.some(p => /部署上线/.test(p.text)));
    console.log('✔ 排队的话撤回了，照它改的终点也改回去');
  }

  // 3. 交差
  const end = await until(() => chat().find(e => e.seq > n0 && e.kind === 'sup_msg' && e.taskCards?.includes(t0.id) && rec().status === 'closed' && e.ts > s1 && !e.replyTo?.taskId), '聊天里交差', 900_000);
  console.log('· 交差：', JSON.stringify({ quote: end.replyTo?.text, title: end.title, text: end.text }, null, 1));
  assert.match(end.replyTo?.text ?? '', /漏了 notify/, '引用当初那句');
  assert.match(end.text, /你在事项里定过：「三处都补，补完合进 main」/);
  assert.match(git(MAIN, 'show', 'main:src/refund.js'), /^\s*notify\(order\)/m, '真的补上并合进 main');
  console.log('· 单独叫 Awen 看的次数：', (log.match(/\[pagereview\] 叫 Awen/g) ?? []).length);
  console.log('✔ 交差引用原话、说得上他在事项里定了什么');

  // 4. 点选项按钮（网页点按钮发的就是选项原文）
  const { task: b } = await call({ t: 'task_create', title: '横幅颜色', text: '横幅颜色要我来定：先用 report_status 的 needs_decision 给我两个选项“红色”“蓝色”，我选了再写进 banner.txt。', projectId: 'e2e-pagereview/demo', machineId: 'e2e-pagereview' });
  const bs = b.sessionIds[0], bt = () => all().find(t => t.id === b.id);
  const pend = await until(() => { const p = msgs.findLast(m => m.t === 'session' && m.session.id === bs)?.session.pending; return p?.options?.length >= 2 && p; }, '两个选项', 300_000);
  await sleep(4000);
  const n4 = Math.max(0, ...chat().map(e => e.seq));
  await call({ t: 'send', sessionId: bs, text: pend.options[0] });
  await sleep(1500);
  assert.ok(!bt().workLog.ledger.some(e => e.by === 'page' && e.open), '点按钮不欠回音');
  const pk = await until(() => bt().workLog.pageTalk?.find(p => p.picked && p.seen), '点的也看一次', 120_000);
  await sleep(75_000); // 超过“还没回就补”和“没看过就在聊天里提”的时间
  const evb = fs.readFileSync(at('data', 'events', bs + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.ok(!evb.some(e => e.kind === 'notice' && e.echo), '事项页不补回音');
  const noise = chat().filter(e => e.seq > n4 && e.kind === 'sup_msg' && /回你了|没回你/.test(e.title ?? e.text));
  assert.deepEqual(noise.map(e => e.text), [], '聊天里不说“回你了”');
  console.log('· 点的按钮：', JSON.stringify(pk), '之后聊天里：', JSON.stringify(chat().filter(e => e.seq > n4).map(e => e.title ?? e.text)));
  console.log('✔ 点选项按钮：不欠回音、聊天里没有“回你了”，Awen 照样看过');
} catch (err) {
  failed = true;
  let ev = []; try { ev = events().slice(-30).map(e => [e.kind, e.state ?? e.name ?? '', e.text ?? e.summary ?? JSON.stringify(e.input ?? '')].join(' ').slice(0, 300)); } catch {}
  console.error('✘', err.message, '\n', ev.join('\n'), '\n', log.slice(-3500), '\n', alog.slice(-1000));
} finally {
  if (process.env.E2E_LOG) fs.writeFileSync(process.env.E2E_LOG, log);
  web?.close();
  agent.kill(); relay.kill();
  await sleep(2500);
  fs.rmSync(path.join(home, 'Library/Keychains'), { force: true }); // 先拆链接，再清临时目录
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
