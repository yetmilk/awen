// 真实路径端到端：过程话只留事项页、交差进聊天并引用原话（relay/src/chatprocess.ts，12-23）。真 relay + 真电脑端 + 真 Claude。
// 1. 聊天里开事项 → 做完在聊天交差一条、引用当初那句；2. Awen 自己挂的核对到点：聊天里没有新消息，事项页有；
// 3. 用户让到点告诉他的：到点在聊天里说。隔离同 e2e-chatplace-real.mjs。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-chatprocess-real.mjs relay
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-chatproc-'));
const at = (...p) => path.join(tmp, ...p);
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd, encoding: 'utf8' }).trim();


const MAIN = path.join(fs.realpathSync(tmp), 'proj');
fs.mkdirSync(MAIN);
git(MAIN, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(MAIN, 'README.md'), '# 示例项目\n');
git(MAIN, 'add', '.');
git(MAIN, 'commit', '-qm', 'init');

fs.mkdirSync(at('data'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-e2e-chatproc', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-chatproc', machineId: 'e2e-chatproc', machineName: 'E2E 电脑', dataDir: at('agent-data'),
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
  const model = process.env.E2E_MODEL || 'claude-haiku-5-5';
  await call({ t: 'set_supervisor', machineId: 'e2e-chatproc', model, leadModel: model });
  await call({ t: 'set_awen_models', models: { manager: model, accept: model, voice: model, background: model, quick_query: model } });
  await call({ t: 'mem_set', text: '# 通用\n- 不用我亲自验收，做完核对过就收尾。\n\n# 项目：示例项目\n- 默认终点：只在本地\n' });
  const sup = () => msgs.findLast(m => m.t === 'supervisor')?.supervisor;
  const chat = () => [...new Map(msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => ['user', 'sup_msg', 'uask_done'].includes(e.kind)).map(e => [e.kind + e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  const page = sid => fs.readFileSync(at('data', 'events', sid + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === 'notice').map(e => e.text);
  const said = n0 => chat().filter(e => e.kind === 'sup_msg' && e.seq > n0);
  const lastSeq = () => Math.max(0, ...chat().map(e => e.seq));
  const wakes = () => { const d = at('data', 'todowakes'); return fs.existsSync(d) ? fs.readdirSync(d).flatMap(f => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return [...j.wakes, ...j.due]; }) : []; };
  const talk = async text => { const n0 = lastSeq(); web.send(JSON.stringify({ t: 'sup_send', text })); await until(() => said(n0).length, '回话：' + text); await sleep(4000); return n0; };
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sup()?.id }));

  // 1. 事项在聊天里开、在聊天里交差
  const ask = '在示例项目开个事项：写一个 hello.txt，内容是 ok，提交到本地就行';
  const n1 = await talk(ask);
  const task = await until(() => msgs.findLast(m => m.t === 'tasks')?.tasks?.[0], '开了事项');
  const fin = await until(() => said(n1).find(e => e.result === task.id), '交差', 420_000);
  await sleep(15_000);
  console.log('· 聊天：', JSON.stringify(said(n1).map(e => ({ text: e.text, quote: e.replyTo?.text, result: !!e.result }))));
  assert.equal(said(n1).filter(e => e.result === task.id).length, 1, '交差一条');
  assert.ok(ask.includes(fin.replyTo?.text) || fin.replyTo?.text === ask, '交差引用当初那句：' + JSON.stringify(fin.replyTo));
  console.log('✔ 事项交差在聊天里一条，开头引用当初那句');

  // 2. Awen 自己挂的核对：聊天里没有新消息
  await talk(`过两分钟你自己核对一下 #${task.no} 的 hello.txt 还在不在（用快速查询），你自己心里有数就行，不用告诉我`);
  const w = wakes().find(x => x.taskId === task.id || /#\d+/.test(x.note));
  console.log('· 挂的定时：', JSON.stringify(wakes()));
  assert.ok(w && !w.user, '挂了定时，不是要告诉用户的');
  const n2 = lastSeq(), p0 = page(task.sessionIds[0]).length;
  await until(() => !wakes().length, '定时跑完', 420_000);
  await sleep(90_000);
  console.log('· 事项页：', JSON.stringify(page(task.sessionIds[0]).slice(p0)));
  assert.deepEqual(said(n2).map(e => e.text), [], '自己核对的不进聊天');
  console.log('✔ Awen 自己挂的核对：聊天里没有新消息');

  // 3. 用户要她到点告诉他的
  await talk(`两分钟后看一下 #${task.no} 的 hello.txt 里写了什么，到时候告诉我`);
  console.log('· 挂的定时：', JSON.stringify(wakes()));
  assert.ok(wakes()[0]?.user, '挂上了，记着要告诉用户');
  const n3 = lastSeq();
  const tell = await until(() => said(n3).find(e => !e.quick), '到点在聊天里说', 480_000);
  await sleep(5000);
  console.log('· 聊天：', JSON.stringify(said(n3).map(e => e.text)));
  assert.ok(!said(n3).some(e => /^定时到了/.test(e.text)), '没有“定时到了”');
  assert.match(tell.text, /ok|hello/i);
  console.log('✔ 用户让到点告诉他的：照样在聊天里说');
} catch (err) {
  failed = true;
  console.error('✘', err.message, '\n', JSON.stringify(events.slice(-25)).slice(-5000), '\n', log.slice(-2000), '\n', alog.slice(-1500));
} finally {
  web?.close();
  agent.kill(); relay.kill();
  await sleep(2500);
  fs.rmSync(path.join(home, 'Library/Keychains'), { force: true }); // 先拆链接，再清临时目录
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
