// 真实路径端到端（12-23 #510“回告反馈人”）：真 relay + 真电脑端 + 真 Claude。执行 AI 做完 → Awen 判断收尾、要用户点头 →
// 事项的确认统一在“待你处理”，在聊天里聊过的也一样，卡片引用用户当时说的那句（relay/src/chatasks.ts）。界面上的样子见 ui-chatplace.mjs。
// 隔离：项目、数据目录、HOME、端口、令牌、电脑 id 都是临时的，不碰真实数据目录和运行中的电脑端。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-chatplace-real.mjs relay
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-chatplace-'));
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
    RELAY_AGENT_TOKEN: 'agtok-e2e-chatplace', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-chatplace', machineId: 'e2e-chatplace', machineName: 'E2E 电脑', dataDir: at('agent-data'),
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
  await call({ t: 'set_supervisor', machineId: 'e2e-chatplace', model, leadModel: model });
  await call({ t: 'set_awen_models', models: { manager: model, accept: model, voice: model, background: model, quick_query: model } });
  await call({ t: 'mem_set', text: '# 通用\n- 回告反馈人（对外发消息）之前要我点头：做完了备好一句话术，给我「发出去」「先不发」两个按钮，我点了再发。其他的你自己定。\n- 不用我亲自验收，做完核对过就收尾。\n\n# 项目：示例项目\n- 默认终点：只在本地\n' });
  const sup = () => msgs.findLast(m => m.t === 'supervisor')?.supervisor;
  const chat = () => [...new Map(msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => ['user', 'sup_msg', 'uask_done'].includes(e.kind)).map(e => [e.kind + e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  const sess = id => msgs.findLast(m => m.t === 'session' && m.session?.id === id)?.session;
  const asks = t => (msgs.findLast(m => m.t === 'uasks')?.asks ?? []).filter(a => a.taskId === t.id);
  const open = async (no, waitFile) => {
    const { task } = await call({ t: 'task_create', title: `修复反馈 FB-${no}`, projectId: 'e2e-chatplace/demo', machineId: 'e2e-chatplace', model,
      text: `这是系统测试，严格照做，不要多做。\n1. 前台执行一次：for i in $(seq 1 100); do [ -e ${waitFile} ] && break; sleep 1; done\n2. 在工作目录写 fix-${no}.txt，内容 ok，git add 后 commit。\n3. 用 report_status 报 done，goal_done 写 true，message 写“FB-${no} 修好了，fix-${no}.txt 已提交，检查过内容是 ok。还没回告反馈人，话术备好了：已修好，刷新就能看到”。不要问问题，不要调用 ask_awen。` });
    return { ...task, sid: task.sessionIds[0] };
  };
  /** 这件事要用户点头的卡片：Awen 挂的，或事项自己在等 */
  const cardOf = t => { const a = asks(t)[0]; if (a) return { title: a.title, options: a.options, chatKey: a.chatKey, quote: a.quote, uask: a }; const p = sess(t.sid)?.pending; return p && p.kind !== 'unreported' && !p.sys ? { title: p.text, options: p.options, chatKey: p.chatKey, quote: p.quote } : undefined; };

  // 1. 在聊天里聊过的：也在待你处理，带引用
  const go = at('go');
  const a = await open('1001', go);
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sup()?.id }));
  web.send(JSON.stringify({ t: 'sup_send', text: `#${a.no} 做到哪了？做完以后回告反馈人那句先给我点头` }));
  await until(() => { const l = chat(); const u = l.findIndex(e => e.kind === 'user' && e.text.includes('先给我点头')); return u >= 0 && l.slice(u).some(e => e.kind === 'sup_msg'); }, 'Awen 在聊天里回了');
  await sleep(3000);
  fs.writeFileSync(go, '1');
  const ca = await until(() => { const c = cardOf(a); return c; }, '要点头的卡片（聊过的）', 420_000);
  console.log('· 聊过的：', JSON.stringify({ title: ca.title, options: ca.options, chatKey: ca.chatKey }));
  assert.ok(!ca.chatKey && !chat().some(e => e.uask), '聊过的也不进聊天');
  assert.match(ca.quote?.text ?? '', /先给我点头/, '卡片引用用户当时说的那句');
  assert.ok(chat().some(e => e.kind === 'user' && e.seq === ca.quote.seq), '引用能对上聊天里那条');
  console.log('✔ 聊过的：真 Awen 收尾时挂的卡片在待你处理，引用你当时说的那句');

  // 2. 没聊过的：待你处理
  const b = await open('1002', go);
  const cb = await until(() => cardOf(b), '要点头的卡片（没聊过的）', 420_000);
  console.log('· 没聊过的：', JSON.stringify({ title: cb.title, options: cb.options, chatKey: cb.chatKey }));
  assert.ok(!cb.chatKey && !cb.quote && !chat().some(e => e.uask), '没聊过的在待你处理，没有引用');
  console.log('✔ 没聊过的：在待你处理，没有引用');

  // 3. 点待你处理那张：Awen / 执行 AI 收到，卡片消掉
  const pick = ca.options?.find(o => /发/.test(o)) ?? ca.options?.[0];
  if (ca.uask) await call({ t: 'uask', id: asks(a)[0].id, sid: asks(a)[0].sessionId, act: 'choice', choice: pick });
  else web.send(JSON.stringify({ t: 'send', sessionId: a.sid, text: pick }));
  await until(() => !cardOf(a) || cardOf(a).title !== ca.title, '卡片消掉', 30_000);
  console.log('✔ 点了“' + pick + '”，卡片消掉');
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
