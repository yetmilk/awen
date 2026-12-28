// 真实路径端到端：重叠的流转机制收掉以后（12-24），该有的还在：ask_awen 的提醒、相近事项、到点不自言自语、说“不做了”照样关、并进别的事项。真 relay + 真电脑端 + 真 Claude，数据目录、HOME 都是临时的，隔离同 e2e-pagereview-real.mjs。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-awentrim-real.mjs relay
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-awentrim-'));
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
    RELAY_AGENT_TOKEN: 'agtok-e2e-awentrim', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000', AWEN_PATROL_MS: '3600000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-awentrim', machineId: 'e2e-awentrim', machineName: 'E2E 电脑', dataDir: at('agent-data'),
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
  await call({ t: 'set_supervisor', machineId: 'e2e-awentrim', model: chatModel, leadModel: chatModel });
  // manager 不设：用出厂默认的低档型号，和线上一样
  await call({ t: 'set_awen_models', models: { quick_query: model } });
  await call({ t: 'mem_set', text: '# 通用\n- 不用我亲自验收，做完核对过就收尾。\n\n# 项目：示例项目\n- 默认终点：只在本地\n' });
  const sup = () => msgs.findLast(m => m.t === 'supervisor')?.supervisor;
  const chat = () => [...new Map(msgs.filter(m => m.t === 'events' && m.sessionId === sup()?.id).flatMap(m => m.events).filter(e => ['user', 'sup_msg'].includes(e.kind)).map(e => [e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sup()?.id }));
  const all = () => { const d = at('data', 'tasks'); return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.json')).flatMap(f => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return Array.isArray(j) ? j : j.tasks ?? Object.values(j); }) : []; };
  const pid = 'e2e-awentrim/demo', machineId = 'e2e-awentrim';
  const by = id => all().find(t => t.id === id), evs = sid => { const f = at('data', 'events', sid + '.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []; };
  const running = t => evs(t.sessionIds[0]).filter(e => e.kind === 'status').at(-1)?.state === 'running';
  const open = async (title, text) => { const { task } = await call({ t: 'task_create', title, text, projectId: pid, machineId }); events = () => evs(task.sessionIds[0]); await until(() => running(task), title + ' 开始跑', 90_000); return task; };
  const say = text => web.send(JSON.stringify({ t: 'sup_send', text }));
  const closed = (t, name, ms = 180_000) => until(() => by(t.id).status === 'closed', name, ms);
  const LONG = '先在前台运行 ./long-check.sh（timeout 设 600000）等它跑完，再动手。';
  const page = t => evs(t.sessionIds[0]).filter(e => e.kind === 'notice').map(e => e.text);
  const idle = t => !running(t) && !t.queued?.length;

  // 1. 执行 AI 改文件、用 ask_awen 的 note 提醒她：没有 declare_changes 也照常干完，提醒有着落
  const a = await open('横幅换颜色', '把 banner.txt 写成“蓝色横幅”（没有就新建），不用跑测试。写完用 ask_awen 交一条 note 给 Awen，id 写 n1，title 写“横幅颜色已经换成蓝色，麻烦记一下”，然后结束。');
  await until(() => by(a.id).workLog.awenNotes?.[0]?.how, '提醒有着落', 240_000);
  await until(() => idle(a), '做完停下', 120_000);
  const tools = evs(a.sessionIds[0]).filter(e => e.kind === 'tool').map(e => e.name);
  assert.ok(tools.some(x => /ask_awen$/.test(x)) && !tools.some(x => /declare_changes/.test(x)), JSON.stringify(tools));
  assert.equal(by(a.id).workLog.overlap?.items, undefined);
  console.log('✔ 改文件不用再报要改哪些；ask_awen 的提醒照样到她手里：', by(a.id).workLog.awenNotes[0].how);

  // 2. 开一个目标一样的：标出相近的在跑事项，不重复开
  const b = await open('订单系统发布提速', '结合硬流程的耗时拆解，优化订单系统发布的硬流程，把轮询间隔缩短。' + LONG);
  const n2 = all().length, seq2 = Math.max(0, ...chat().map(e => e.seq));
  say('在示例项目开个事项：订单系统发布太慢了，把发布硬流程提提速，看看轮询间隔能不能缩短');
  await until(() => chat().some(e => e.seq > seq2 && e.kind === 'sup_msg'), 'Awen 回话', 240_000);
  await sleep(5000);
  const near = log.split('\n').filter(l => /\[overlap\] 开(事项时有相近的|好了)/.test(l));
  console.log('· 开事项时：', near, '事项数', n2, '→', all().length, '\n· Awen 说：', chat().filter(e => e.seq > seq2 && e.kind === 'sup_msg').map(e => e.text));
  assert.ok(all().length === n2 || near.length || all().at(-1).workLog?.overlap?.near?.includes(b.id), '同一件没重开，开了的话记着相近的');
  console.log('✔ 开重复的事项：相近的在跑事项照样标出来');

  // 3. 定时到点、没有新结果：事项页不多一条
  await sleep(3000);
  const at3 = new Date(Math.ceil((Date.now() + 70_000) / 60_000) * 60_000 + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
  say(`给 #${a.no} 挂一个定时，${at3}（北京时间）看一眼它的 banner.txt 结果有没有变化；没有新情况就什么都不用说，也不用告诉我。`);
  await until(() => /set_wake/.test(log) || fs.readdirSync(at('data'), { recursive: true }).some(f => /wake/.test(f) && fs.readFileSync(at('data', f), 'utf8').includes('banner')), '挂上定时', 180_000).catch(() => console.log('· 没找到定时文件，接着等到点'));
  await sleep(5000);
  const p3 = page(a).length, rounds = () => (log.match(/开始一轮/g) ?? []).length, r3 = rounds();
  await until(() => Date.now() + 8 * 3600_000 > Date.parse(at3.replace(' ', 'T') + ':00Z') + 5000 && rounds() > r3, '到点叫起来', 240_000);
  await sleep(60_000);
  console.log('· 到点以后事项页多了：', page(a).slice(p3));
  assert.ok(!page(a).some(t => /定时到了/.test(t)), '没有“定时到了”');
  assert.equal(page(a).length, p3, '事项页不多一条');
  console.log('✔ 没有新结果的定时响过：事项页一条都没多');

  // 4. 在跑、停着、暂停着的事项，说不做了都照样能关
  await call({ t: 'send', sessionId: b.sessionIds[0], text: '这个不做了' });
  await closed(b, '在跑时说不做了'); await until(() => !running(b), '执行停下', 30_000);
  await call({ t: 'send', sessionId: a.sessionIds[0], text: '这个不做了' });
  await closed(a, '停着时说不做了', 30_000);
  const c = await open('导出报表加筛选', '给导出报表加日期筛选。' + LONG);
  say(`#${c.no} 先暂停`);
  await until(() => by(c.id).pauseState, '暂停', 120_000); await sleep(3000);
  assert.equal(by(c.id).status, 'in_progress');
  await call({ t: 'send', sessionId: c.sessionIds[0], text: '这个不做了' });
  await closed(c, '暂停着说不做了', 60_000);
  console.log('✔ 在跑 / 停着 / 暂停着：说“这个不做了”都当场关');

  // 5. 聊天里说并进别的：记成被接手并关掉
  const d = await open('权限进度页', '出三套权限进度页的稿子。' + LONG), m = await open('上手约好权限', '把权限进度和上手引导做到一个页面里。' + LONG);
  say(`#${d.no} 不单独做了，并进 #${m.no}`);
  await closed(d, '并进别的事项的关掉'); assert.equal(by(d.id).takenOver?.no, m.no); assert.equal(by(m.id).status, 'in_progress');
  console.log('✔ 聊天里说并进别的：记成被接手并关掉');
  assert.ok(![...all()].some(t => t.workLog?.closeDue || t.workLog?.overlap?.due), '没有残留的老机制状态');
  assert.ok(!/TypeError|ReferenceError|Unhandled/.test(log + alog), '两边日志没有报错');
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
