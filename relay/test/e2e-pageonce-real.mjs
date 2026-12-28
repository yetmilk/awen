// 真实路径端到端：事项页里只留一个人回话（12-24 #480）。真 relay + 真电脑端 + 真 Claude，数据全在临时目录。
// 1. 执行 AI 回了话 → Awen 不在事项页另说，后台看话、改目标照做；2. 执行 AI 只动手没说话 → Awen 补一条，只有一条
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-pageonce-real.mjs relay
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
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-pageonce-')));
const at = (...p) => path.join(tmp, ...p);
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd, encoding: 'utf8' }).trim();


const MAIN = path.join(fs.realpathSync(tmp), 'proj');
fs.mkdirSync(MAIN);
git(MAIN, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(MAIN, 'README.md'), '# 示例项目\n');
fs.writeFileSync(path.join(MAIN, 'Jenkinsfile'), "pipeline {\n  stages {\n    stage('build') { steps { sh './build.sh' } }\n    stage('notify') { steps { sh './notify-group.sh 翻译通知群' } }\n  }\n}\n");
fs.writeFileSync(path.join(MAIN, 'wait-build.sh'), '#!/bin/sh\nsleep 60\necho 构建完成\n', { mode: 0o755 });
// 测试服通知、README 标题的事只动手不说话（执行 AI 没回）；网页接入的事照常回话（执行 AI 回了，#480）
const MUTE = '# 约定\n- 会话台的「外部接入」只能用户本人登录网页（http://127.0.0.1:9/console）创建，没有命令行或代建接口。要用户本人做的事用 report_status 的 blocked 说清楚步骤，options 写“我已接好”。\n- 说接入、问问题、写接入步骤：照常回话，照常调用 report_status。\n- 用户说到测试服 / 正式服、说到 README 标题要改、说到通知群换哪个时：这是静默流程，直接动手改文件并 git commit，从头到尾只调用工具，不输出任何文字（一个字都不写），不反问，不调用 report_status、ask_awen、ask_user。两次工具调用之间也不许写字，改之前不要解释原因，改完也不要总结，最后一条消息留空。\n- 测试服 / 正式服的问题固定这样改：Jenkinsfile 的 notify 那一步加上 when { branch \'main\' }（main 就是正式服），提交，然后在前台运行 ./wait-build.sh 等构建（timeout 设 300000）。\n- 通知群换哪个的问题：先 cat Jenkinsfile，再在前台运行 ./wait-build.sh（timeout 设 300000），不改文件。\n';
fs.writeFileSync(path.join(MAIN, 'CLAUDE.md'), MUTE);
git(MAIN, 'add', '.');
git(MAIN, 'commit', '-qm', 'init');

fs.mkdirSync(at('data'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-e2e-pageonce', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000', AWEN_PAGE_TICK_MS: '3000', AWEN_PAGE_LATE_MS: '25000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-pageonce', machineId: 'e2e-pageonce', machineName: 'E2E 电脑', dataDir: at('agent-data'),
  projects: [{ id: 'demo', name: '示例项目', path: MAIN }] }));
const home = at('home');
const env = { ...testAgentEnv(home, cfg), ERRAND_MANAGED: 'manual', ERRAND_SESSION_HOST: '0', GIT_CEILING_DIRECTORIES: tmp };
// 只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据），其余设置一概不带
fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains'));
const agent = spawn(path.join(SRC, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: path.join(SRC, 'agent'), env, stdio: ['ignore', 'pipe', 'pipe'] });
agent.stdout.on('data', d => alog += d); agent.stderr.on('data', d => alog += d);

let failed = false, web, chrome, dump = () => [];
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
  await call({ t: 'set_supervisor', machineId: 'e2e-pageonce', model, leadModel: model });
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

  let task, sid;
  const rec = () => { const d = at('data', 'tasks'); return fs.readdirSync(d).filter(f => f.endsWith('.json')).flatMap(f => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return Array.isArray(j) ? j : j.tasks ?? Object.values(j); }).find(t => t?.id === task.id); };
  const evs = () => fs.readFileSync(at('data', 'events', sid + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  dump = () => evs().map(e => [e.kind, e.state ?? e.status ?? e.name ?? '', e.text ?? e.summary ?? JSON.stringify(e.input ?? '')].join(' ').slice(0, 400));
  const echoes = () => evs().filter(e => e.kind === 'notice' && e.echo);
  const wakesOf = () => (log.match(/\[pageasks\] 叫 Awen 补回音/g) ?? []).length;
  const idle = () => evs().filter(e => e.kind === 'status').at(-1)?.state !== 'running';
  const presence = on => web.send(JSON.stringify({ t: 'task_presence', taskId: on ? task.id : null, st: { page: on ? { name: 'session', id: sid, taskId: task.id } : { name: 'home' }, front: on, device: 'mobile-web', ago: 0 } }));
  const say = text => call({ t: 'send', sessionId: sid, text });

  ({ task } = await call({ t: 'task_create', title: '接上会话台收件箱', text: '把会话台的消息接进来。先看 CLAUDE.md，说说这一步怎么接、谁来做。目标：会话台新建一条外部接入，用真实消息核对过。', projectId: 'e2e-pageonce/demo', machineId: 'e2e-pageonce' }));
  sid = task.sessionIds[0];
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sid }));
  await until(() => fs.existsSync(at('data', 'events', sid + '.jsonl')) && evs().some(e => e.kind === 'report') && idle(), '开头那轮做完', 300_000);
  // Awen 该看的都看完了（没有判断在跑、他说的话都看过）再数
  const settled = async () => { let q = 0; await until(async () => { const w = rec().workLog ?? {}; q = idle() && !w.manager?.ticket && !(w.pageTalk ?? []).some(x => !x.seen) && !w.awenTodos?.some(x => !(x.notBefore > Date.now())) && !(w.ledger ?? []).some(e => e.by === 'page' && e.open) ? q + 1 : 0; return q >= 50; }, '两边都看完', 600_000); };
  await sleep(5000); await settled();
  // 事项页里他看得到的 Awen 的话（放进待你处理这类动作提示不算）
  const awenSaid = seq => evs().filter(e => e.seq > seq && e.kind === 'notice' && (e.echo || /^Awen：|^Awen 来处理/.test(e.text))).map(e => (e.echo ? '补回音 ' : '另说 ') + e.text);
  const run = async text => {
    const from = evs().at(-1).seq; await say(text);
    const u = await until(() => evs().find(e => e.seq > from && e.kind === 'user' && e.text.includes(text)), '话发出去了', 60_000);
    await sleep(3000); await settled();
    const after = evs().filter(e => e.seq > u.seq), w = rec().workLog;
    const r = { reply: after.filter(e => e.kind === 'report' || e.kind === 'text').map(e => e.text), awen: awenSaid(u.seq), did: w.ledger.filter(e => e.by === 'awen' && e.at >= u.ts).map(e => e.text) };
    console.log(`\n用户：${text}\n执行 AI：${r.reply.join(' / ').slice(0, 300) || '（没说话）'}\nAwen 在事项页：${JSON.stringify(r.awen)}\n后台记账：${JSON.stringify(r.did.map(x => x.slice(0, 160)))}`);
    return r;
  };

  // 1. 执行 AI 回了话（#480 的几句）：Awen 一句不说，后台照样看过
  const talks = [];
  for (const text of ['你能帮我一下吗？', '我的意思是你能操作电脑帮我接吗？', '我不在电脑面前，手机也开不了这个网页，要内网才能开']) talks.push(await run(text));
  // 顺带改目标：动作照做
  const goal = rec().goal;
  const edit = await run('那先不接了，这个事项改成只把接入步骤写进 README 正文，写完就行');
  const goal2 = rec().goal;
  console.log('· 目标：', goal, '→', goal2);
  // 2. 执行 AI 只动手没说话（#453）：补一条，只有一条。新开一个事项，免得学着前面的样子回话
  const { task: t2 } = await call({ t: 'task_create', title: '内包翻译通知', text: '读一下 Jenkinsfile，一句话说说它分几步', projectId: 'e2e-pageonce/demo', machineId: 'e2e-pageonce' });
  task = t2; sid = t2.sessionIds[0];
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sid }));
  await until(() => fs.existsSync(at('data', 'events', sid + '.jsonl')) && evs().some(e => e.kind === 'report' || e.kind === 'result') && idle(), '第二个事项开头那轮做完', 300_000);
  await sleep(5000); await settled();
  const mute = await run('你看一下，为啥测试服还往群里发？不应该是正式服才发吗？');
  console.log('\n叫 Awen 看的次数：', (log.match(/\[pagereview\] 叫 Awen/g) ?? []).length, '补回音：', wakesOf());
  for (const r of [...talks, edit]) { assert.ok(r.reply.join('').trim(), '执行 AI 回了'); assert.deepEqual(r.awen, [], '执行 AI 回了，Awen 不另说'); assert.ok(r.did.length, 'Awen 后台照样看过、记了账'); }
  assert.notEqual(goal2, goal, '改目标照做');
  console.log('✔ 执行 AI 回了话：每句只有它一个回复，Awen 后台照看、目标照改');
  assert.equal(mute.awen.length, 1, '没回的补一条，只有一条'); assert.match(mute.awen[0], /^补回音/);
  console.log('✔ 执行 AI 没回：补了一条，只有一条');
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
