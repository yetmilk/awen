// 真实路径端到端：后台轮的兜底话不进聊天（relay/src/roundtext.ts，12-23）。真 relay + 真电脑端 + 真 Claude。
// 1. 快速查询回来、Awen 不调 post_message 只写一段话：聊天里没有新消息，后台日志有记录；2. 用户发消息那一轮的回复照常；
// 3. 后台轮主动 post_message：进聊天，不自动引用用户的话。隔离同 e2e-chatprocess-real.mjs。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-bgtail-real.mjs relay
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-bgtail-'));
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
    RELAY_AGENT_TOKEN: 'agtok-e2e-bgtail', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-bgtail', machineId: 'e2e-bgtail', machineName: 'E2E 电脑', dataDir: at('agent-data'),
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
  await call({ t: 'set_supervisor', machineId: 'e2e-bgtail', model, leadModel: model });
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

  const backs = () => [...new Map(msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'quick_back').map(e => [e.seq, e])).values()];
  const rounds = () => [...new Map(msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_round' && e.trigger === 'user').map(e => [e.seq, e])).values()];
  /** 查询结果交回、消化它的那一轮跑完；返回交回之后聊天里新出的 Awen 消息 */
  const digested = async (k, name) => {
    const back = (await until(() => backs().length > k && backs(), name + '：结果交回'))[k];
    await until(() => rounds().some(e => e.seq > back.seq), name + '：消化那一轮跑完');
    await sleep(6000);
    return said(back.seq).filter(e => !e.quick);
  };

  // 1. 查完没话说：她只写一段话、不调 post_message
  await talk('用 quick_query 查一下示例项目 README.md 的第一行写了什么。先回我一句在查。查完的结果你自己知道就行，不用告诉我：到时候不要调用 post_message，也不要再查别的，只写一句“看过了，没有要说的”就结束。');
  const s1 = await digested(0, '第 1 次');
  console.log('· 交回后的聊天：', JSON.stringify(s1.map(e => e.text)));
  const line = log.split('\n').find(l => l.includes('后台轮没发消息'));
  console.log('· 后台日志：', line);
  assert.deepEqual(s1.map(e => e.text), [], '聊天里不出现任何消息');
  assert.match(line ?? '', /没有要说的/, '后台有记录');
  console.log('✔ 快速查询回来、只写了一段话：聊天里没有消息，后台有记录');

  // 2. 用户发消息的那一轮照常有回复
  const n2 = await talk('你好，回我一句“收到”就行，别的都不用做');
  assert.match(said(n2)[0].text, /收到/);
  console.log('✔ 用户发消息那一轮的回复照常：', said(n2)[0].text);

  // 3. 后台轮主动 post_message：进聊天，不挂用户的话
  await talk('再用 quick_query 查一下示例项目 README.md 有几行，查完用 post_message 告诉我几行');
  const s3 = await digested(1, '第 2 次');
  console.log('· 交回后的聊天：', JSON.stringify(s3.map(e => ({ text: e.text, replyTo: e.replyTo?.text }))));
  assert.ok(s3.length > 0, '结果说了');
  assert.ok(s3.every(e => !e.replyTo), '没有挂到用户的话下面');
  console.log('✔ 后台轮主动发的：进聊天，没有引用用户最近那句');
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
