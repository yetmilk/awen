// 真实路径端到端：开快速查询前和在跑的事项比一遍（relay/src/overlap.ts）。真 relay + 真电脑端 + 真 Claude，数据目录、HOME 都是临时的。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-quicknear-real.mjs relay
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-quicknear-'));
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
    RELAY_AGENT_TOKEN: 'agtok-e2e-quicknear', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000', AWEN_PATROL_MS: '3600000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-quicknear', machineId: 'e2e-quicknear', machineName: 'E2E 电脑', dataDir: at('agent-data'),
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
  await call({ t: 'set_supervisor', machineId: 'e2e-quicknear', model: chatModel, leadModel: chatModel });
  // manager 不设：用出厂默认的低档型号，和线上一样
  await call({ t: 'set_awen_models', models: { quick_query: model } });
  await call({ t: 'mem_set', text: '# 通用\n- 不用我亲自验收，做完核对过就收尾。\n\n# 项目：示例项目\n- 默认终点：只在本地\n' });
  const sup = () => msgs.findLast(m => m.t === 'supervisor')?.supervisor;
  const chat = () => [...new Map(msgs.filter(m => m.t === 'events' && m.sessionId === sup()?.id).flatMap(m => m.events).filter(e => ['user', 'sup_msg'].includes(e.kind)).map(e => [e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sup()?.id }));
  const all = () => { const d = at('data', 'tasks'); return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.json')).flatMap(f => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return Array.isArray(j) ? j : j.tasks ?? Object.values(j); }) : []; };
  const pid = 'e2e-quicknear/demo', machineId = 'e2e-quicknear';
  const by = id => all().find(t => t.id === id), evs = sid => { const f = at('data', 'events', sid + '.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []; };
  const running = t => evs(t.sessionIds[0]).filter(e => e.kind === 'status').at(-1)?.state === 'running';
  const open = async (title, text) => { const { task } = await call({ t: 'task_create', title, text, projectId: pid, machineId }); events = () => evs(task.sessionIds[0]); await until(() => running(task), title + ' 开始跑', 90_000); return task; };
  const say = text => web.send(JSON.stringify({ t: 'sup_send', text }));
  const closed = (t, name, ms = 180_000) => until(() => by(t.id).status === 'closed', name, ms);
  const LONG = '先在前台运行 ./long-check.sh（timeout 设 600000）等它跑完，再动手。';
  const page = t => evs(t.sessionIds[0]).filter(e => e.kind === 'notice').map(e => e.text);
  const idle = t => !running(t) && !t.queued?.length;

  const quicks = () => log.split('\n').filter(l => /\[overlap\] 开查询时/.test(l));
  const sessions = () => [...new Map(msgs.filter(m => m.t === 'session' && m.session.quick).map(m => [m.session.id, m.session])).values()];
  // 和真实那次一样：标题看不出、单号只在上次报的进度里、事项又正在跑（现状是空的）
  const a = await open('清点名下工单', '先只做一步：调用 report_status，status 写 waiting，message 写“#2080 等同事更新镜像，更新后核对重发码”，waiting_for 写“同事更新镜像”，然后结束这一轮。');
  await until(() => evs(a.sessionIds[0]).some(e => e.kind === 'report' && /#2080/.test(e.text)) && idle(a), '报完进度停下', 90_000);
  await call({ t: 'send', sessionId: a.sessionIds[0], text: '接着做：在前台运行 ./long-check.sh（timeout 设 600000）等它跑完。' });
  await until(() => running(a) && !by(a.id).statusText, '又跑起来', 60_000);
  const asks = () => { const d = at('data', 'awenasks'); return fs.existsSync(d) ? fs.readdirSync(d).map(f => fs.readFileSync(path.join(d, f), 'utf8')).join('') : ''; };
  await sleep(3000);
  const asks0 = asks(), n0 = all().length;

  // 1. 问的正是在跑事项在办的：先不开，她看到相近的再定
  say('用快速查询帮我在示例项目查一下：#2080 重发码修复上线了没有？');
  await until(() => chat().some(e => e.kind === 'sup_msg'), 'Awen 回话');
  await sleep(3000);
  console.log('· 拦下：', quicks(), '\n· 开了查询：', sessions().map(s => s.quick.q), '\n· Awen 说：', chat().filter(e => e.kind === 'sup_msg').map(e => e.text));
  assert.ok(quicks().some(l => l.includes('#' + a.no)), '相近的被拦下并认出是哪件');
  console.log('✔ 有相近的：先不开，交回给 Awen');

  // 2. 她看过仍要另查：能放行
  const n1 = sessions().length;
  say(`我知道 #${a.no} 在办，这次就是要另外单独开一个快速查询：在示例项目查 #2080 重发码修复相关的代码在 src 的哪个文件里。`);
  await until(() => sessions().length > n1, '放行后开了查询');
  console.log('✔ 仍要另查：放行后开了', sessions().at(-1).quick.q);

  // 3. 不相干的：直接开
  await until(() => sessions().every(s => s.quick.state !== 'running'), '上一个查完', 200_000);
  await sleep(3000);
  const n2 = sessions().length, k2 = quicks().length;
  say('用快速查询在示例项目查一下 src/pickup.js 有多少行');
  await until(() => sessions().length > n2, '不相干的开了查询');
  assert.equal(quicks().length, k2, '不相干的没被拦');
  console.log('✔ 不相干的直接开');
  assert.equal(all().filter(t => !t.fromQuick).length, n0, '没多开事项');
  assert.equal(asks(), asks0, '「待你处理」没多东西');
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
