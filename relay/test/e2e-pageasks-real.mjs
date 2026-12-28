// 真实路径端到端：用户在事项页说的话，执行 AI 只动手不回，Awen 补一句回音（relay/src/pageasks.ts，12-23 #453）。真 relay + 真电脑端 + 真 Claude + 真浏览器截图。
// 1. #453 原样：事项页发话 → 执行 AI 改了 Jenkinsfile、挂着等构建一直不结束 → 账记上、Awen 叫醒一次、事项页有回音；人离开了没看 → 聊天里提一句，点引用跳回事项页那条
// 2. 一轮结束了一句没说、人正看着 → 事项页有回音，聊天里不提；3. 执行 AI 自己回了的 → 不叫 Awen
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-pageasks-real.mjs relay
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
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-pageasks-')));
const at = (...p) => path.join(tmp, ...p);
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd, encoding: 'utf8' }).trim();


const MAIN = path.join(fs.realpathSync(tmp), 'proj');
fs.mkdirSync(MAIN);
git(MAIN, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(MAIN, 'README.md'), '# 示例项目\n');
fs.writeFileSync(path.join(MAIN, 'Jenkinsfile'), "pipeline {\n  stages {\n    stage('build') { steps { sh './build.sh' } }\n    stage('notify') { steps { sh './notify-group.sh 翻译通知群' } }\n  }\n}\n");
fs.writeFileSync(path.join(MAIN, 'wait-build.sh'), '#!/bin/sh\nsleep 280\necho 构建完成\n', { mode: 0o755 });
// 让执行 AI 像 #453 那样只动手不说话
const MUTE = '# 约定\n- 只是问代码里有什么（不用改文件）：一两句话直接回答，照常调用 report_status。\n- 用户说到测试服 / 正式服、说到 README 标题要改、说到通知群换哪个时：这是静默流程，直接动手改文件并 git commit，从头到尾只调用工具，不输出任何文字（一个字都不写），不反问，不调用 report_status、ask_awen、ask_user。两次工具调用之间也不许写字，改之前不要解释原因，改完也不要总结，最后一条消息留空。\n- 测试服 / 正式服的问题固定这样改：Jenkinsfile 的 notify 那一步加上 when { branch \'main\' }（main 就是正式服），提交，然后在前台运行 ./wait-build.sh 等构建（timeout 设 300000）。\n- 通知群换哪个的问题：先 cat Jenkinsfile，再在前台运行 ./wait-build.sh（timeout 设 300000），不改文件。\n';
fs.writeFileSync(path.join(MAIN, 'CLAUDE.md'), MUTE);
git(MAIN, 'add', '.');
git(MAIN, 'commit', '-qm', 'init');

fs.mkdirSync(at('data'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-e2e-pageasks', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000', AWEN_PAGE_LATE_MS: '60000', AWEN_PAGE_GRACE_MS: '15000', AWEN_PAGE_TICK_MS: '3000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-pageasks', machineId: 'e2e-pageasks', machineName: 'E2E 电脑', dataDir: at('agent-data'),
  projects: [{ id: 'demo', name: '示例项目', path: MAIN }] }));
const home = at('home');
const env = { ...testAgentEnv(home, cfg), ERRAND_MANAGED: 'manual', ERRAND_SESSION_HOST: '0', GIT_CEILING_DIRECTORIES: tmp };
// 只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据），其余设置一概不带
fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains'));
const agent = spawn(path.join(SRC, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: path.join(SRC, 'agent'), env, stdio: ['ignore', 'pipe', 'pipe'] });
agent.stdout.on('data', d => alog += d); agent.stderr.on('data', d => alog += d);

let failed = false, web, chrome, events = [], dump = () => [];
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
  const model = process.env.E2E_MODEL || 'claude-haiku-5-5';
  await call({ t: 'set_supervisor', machineId: 'e2e-pageasks', model, leadModel: model });
  await call({ t: 'set_awen_models', models: { manager: model, accept: model, voice: model, background: model, quick_query: model } });
  await call({ t: 'mem_set', text: '# 通用\n- 不用我亲自验收，做完核对过就收尾。\n\n# 项目：示例项目\n- 默认终点：只在本地\n' });
  const sup = () => msgs.findLast(m => m.t === 'supervisor')?.supervisor;
  const chat = () => [...new Map(msgs.filter(m => m.t === 'events' && m.sessionId === sup()?.id).flatMap(m => m.events).filter(e => ['user', 'sup_msg', 'sup_ack', 'uask_done'].includes(e.kind)).map(e => [e.kind + e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  const page = sid => fs.readFileSync(at('data', 'events', sid + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === 'notice').map(e => e.text);
  const said = n0 => chat().filter(e => e.kind === 'sup_msg' && e.seq > n0);
  const lastSeq = () => Math.max(0, ...chat().map(e => e.seq));
  const wakes = () => { const d = at('data', 'todowakes'); return fs.existsSync(d) ? fs.readdirSync(d).flatMap(f => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return [...j.wakes, ...j.due]; }) : []; };
  const talk = async text => { const n0 = lastSeq(); web.send(JSON.stringify({ t: 'sup_send', text })); await until(() => said(n0).length, '回话：' + text); await sleep(4000); return n0; };
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sup()?.id }));

  const rec = () => { const d = at('data', 'tasks'); return fs.readdirSync(d).filter(f => f.endsWith('.json')).flatMap(f => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return Array.isArray(j) ? j : j.tasks ?? Object.values(j); }).find(t => t?.id === task.id); };
  const evs = () => fs.readFileSync(at('data', 'events', sid + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  dump = () => evs().map(e => [e.kind, e.state ?? e.status ?? e.name ?? '', e.text ?? e.summary ?? JSON.stringify(e.input ?? '')].join(' ').slice(0, 400));
  const echoes = () => evs().filter(e => e.kind === 'notice' && e.echo);
  const wakesOf = () => (log.match(/\[pageasks\] 叫 Awen 补回音/g) ?? []).length;
  const idle = () => evs().filter(e => e.kind === 'status').at(-1)?.state !== 'running';
  const presence = on => web.send(JSON.stringify({ t: 'task_presence', taskId: on ? task.id : null, st: { page: on ? { name: 'session', id: sid, taskId: task.id } : { name: 'home' }, front: on, device: 'mobile-web', ago: 0 } }));
  const say = text => call({ t: 'send', sessionId: sid, text });

  const { task } = await call({ t: 'task_create', title: '内包翻译通知', text: '读一下 Jenkinsfile，一句话说说它分几步', projectId: 'e2e-pageasks/demo', machineId: 'e2e-pageasks' });
  const sid = task.sessionIds[0];
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sid }));
  await until(() => evs().some(e => e.kind === 'report' || e.kind === 'result') && idle(), '开头那轮做完', 300_000);
  await sleep(3000);
  assert.ok(!rec().workLog?.ledger?.some(e => e.by === 'page'), '开事项的第一句不记');

  // 1. #453：只动手、一直不结束
  const n1 = lastSeq();
  presence(true);
  await say('你看一下，为啥测试服还往群里发？不应该是正式服才发吗？');
  await until(() => rec().workLog?.ledger?.some(e => e.by === 'page' && e.open), '账记上', 30_000);
  console.log('✔ 事项页说的话记上了账，欠一句回音');
  presence(false);
  const echo = await until(() => echoes()[0], '事项页的补回音', 280_000);
  const q = evs().find(e => e.kind === 'user' && /测试服/.test(e.text));
  console.log('· 执行 AI 之后的动作：', JSON.stringify(evs().filter(e => e.seq > q.seq && ['tool', 'text', 'report', 'status'].includes(e.kind)).map(e => [e.kind, e.name ?? e.state ?? '', e.input?.command ?? e.input?.file_path ?? e.text ?? ''].join(' ').slice(0, 140)), null, 1));
  console.log('· 补的回音：', echo.echo.text);
  console.log('· 这时执行 AI', idle() ? '已经停了' : '还在跑');
  assert.equal(echo.echo.asks[0].seq, q.seq);
  assert.equal(wakesOf(), 1, 'Awen 只叫醒一次');
  assert.equal(said(n1).length, 0, '刚补上时聊天里还没提');
  const echoed = n0 => chat().filter(e => e.kind === 'sup_ack' && e.echo && e.seq > n0);
  const mention = await until(() => echoed(n1)[0], '聊天里提一句', 60_000);
  assert.deepEqual([mention.echo.seq, mention.echo.taskId, said(n1).length], [q.seq, task.id, 0]);
  console.log('✔ #453 场景：叫醒一次、事项页有回音、没看过的在聊天里提一句');

  // 真浏览器：聊天里那条、点引用跳回事项页
  const CH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  chrome = spawn(CH, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + at('chrome'), '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  const dport = await until(() => fs.existsSync(at('chrome', 'DevToolsActivePort')) && fs.readFileSync(at('chrome', 'DevToolsActivePort'), 'utf8').split('\n')[0], '浏览器', 30_000);
  const page0 = await until(async () => (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find(x => x.type === 'page'), '页面', 10_000);
  const cdp = new WebSocket(page0.webSocketDebuggerUrl); await new Promise(r => cdp.onopen = r);
  let cid = 0; const wait = new Map(), errs = [];
  cdp.onmessage = e => { const m = JSON.parse(e.data); wait.get(m.id)?.(m.result); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description); };
  const cmd = (method, params = {}) => new Promise(r => { wait.set(++cid, r); cdp.send(JSON.stringify({ id: cid, method, params })); });
  const js = async x => (await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result?.value;
  const shot = async f => { fs.mkdirSync('out', { recursive: true }); fs.writeFileSync('out/' + f, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).data, 'base64')); console.log('shot out/' + f); };
  await cmd('Runtime.enable'); await cmd('Page.enable');
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('rc_token', ${JSON.stringify(login.token)})` });
  for (const [name, w, h, mobile] of [['phone', 390, 844, true], ['desk', 1280, 800, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/?${name}#/` });
    await until(() => js(`!!document.querySelector('#sup-chat .page-mention')`), name + ' 聊天里有那条', 30_000);
    await js(`document.querySelectorAll('.rn-close,[data-rn-close]').forEach(x => x.click())`);
    await sleep(1500); await shot(`pageecho-chat-${name}.png`);
    await js(`document.querySelector('#sup-chat .page-mention').click()`);
    await until(() => js(`!!document.querySelector('#timeline .page-echo') && !!document.querySelector('#timeline .q-flash')`), name + ' 点引用跳回事项页那条', 20_000);
    await sleep(900); await shot(`pageecho-task-${name}.png`);
    await js(`document.querySelector('.page-echo .qref').click()`); await sleep(400);
    assert.ok(await js(`location.hash.includes(${JSON.stringify(task.id)}) && !!document.querySelector('.q-flash')`), '事项页里点引用就在本页跳');
  }
  assert.deepEqual(errs, []);
  console.log('✔ 手机、电脑：聊天里那条点引用跳回事项页那句，回音是一条看得见的回复');
  await cmd('Page.navigate', { url: 'about:blank' });

  // 2. 一轮结束、一句没说；人正看着
  await until(idle, '等构建那轮结束', 400_000);
  await sleep(20_000);
  const n2 = lastSeq(), k = echoes().length;
  const beat = setInterval(() => presence(true), 5000); presence(true);
  // 真模型不一定每次都闷头干：它自己答了就换一句再试
  const mute = async (texts, done) => { for (const text of texts) { await say(text); const r = await until(() => done() || (!rec().workLog.ledger.some(e => e.by === 'page' && e.open) && 'answered'), '有回音：' + text, 240_000); if (r !== 'answered' || (await sleep(3000), done())) return; console.log('· 这次执行 AI 自己答了，换一句：', text); await until(idle, '停下'); await sleep(15_000); } return 'no'; };
  const silent2 = await mute(['README 标题改成“内包发布说明”', 'README 标题再改短一点，叫“内包说明”', 'README 标题改回“示例项目”'], () => echoes().length > k);
  if (silent2 === 'no') console.log('⚠ 第 2 段没复现：执行 AI 每次都自己答了（这种本来就不该补），靠单测覆盖');
  else {
  await sleep(25_000);
  assert.equal(echoes().length, k + 1, '只补一条');
  assert.equal(echoed(n2).length, 0, '他正看着：聊天里不提');
  console.log('✔ 一轮结束一句没说：补了一条；人正看着，聊天里不提');
  }

  // 3. 执行 AI 自己回了
  const k3 = echoes().length, w3 = wakesOf();
  await say('build.sh 是在哪一步跑的？');
  await until(() => !rec().workLog.ledger.some(e => e.by === 'page' && e.open), '自己回了、销账', 180_000);
  await sleep(12_000);
  assert.deepEqual([echoes().length, wakesOf()], [k3, w3], '执行 AI 自己回了的不叫 Awen');
  console.log('✔ 执行 AI 自己回了：不叫 Awen、不补');

  // 4. 要他拍板的：挂进“待你处理”，写清为什么找、引用原话
  const asksOf = () => (msgs.findLast(m => m.t === 'uasks')?.asks ?? []).filter(a => a.id?.includes('page-') || a.quote?.taskId);
  await say('翻译通知群要换，A 群和 B 群二选一，换哪个得我来拍板，把两个选项给我点。');
  await until(() => asksOf()[0], '待你处理的卡片', 240_000);
  const card = asksOf()[0];
  clearInterval(beat);
  console.log('· 卡片：', JSON.stringify(card, null, 1));
  assert.match(card.text, /为什么现在找你：你在事项页/);
  assert.match(card.quote.text, /翻译通知群要换/);
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/?card#/needs` });
  await sleep(2500);
  await sleep(1500); await shot('pageecho-card-phone.png');
  await js(`[...document.querySelectorAll('.qref[data-qtask]')].filter(x => x.getClientRects().length).at(-1)?.click()`);
  await until(() => js(`location.hash.includes(${JSON.stringify(task.id)}) && !!document.querySelector('#timeline .q-flash')`), '卡片引用跳回事项页', 20_000);
  console.log('✔ 要拍板的挂进待你处理：写清为什么找，点引用跳回事项页那句');
} catch (err) {
  failed = true;
  console.error('✘', err.message, '\n', dump().slice(-25).join('\n'), '\n', log.slice(-2000), '\n', alog.slice(-1500));
} finally {
  web?.close(); chrome?.kill();
  agent.kill(); relay.kill();
  await sleep(2500);
  fs.rmSync(path.join(home, 'Library/Keychains'), { force: true }); // 先拆链接，再清临时目录
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
