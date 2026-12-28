// 真实路径端到端：Awen 自己起的事项先过 Awen（relay/src/starter.ts，12-23 #547）。真 relay + 真电脑端 + 真 Claude，隔离同 e2e-pagereview-real.mjs。
// 用户交代一件 → Awen 顺手自己开只读查询 → 跑不了自动转成事项 → 执行 AI 问要不要修 → 先归 Awen → 她定了接着做 → 办完在聊天里交差一句。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-starter-real.mjs relay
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-starter-'));
const at = (...p) => path.join(tmp, ...p);
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd, encoding: 'utf8' }).trim();


const MAIN = path.join(fs.realpathSync(tmp), 'proj');
fs.mkdirSync(MAIN);
git(MAIN, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(MAIN, 'README.md'), '# 示例项目\n');
fs.writeFileSync(path.join(MAIN, 'stats.js'), "// 统计每天的订单数，写进 stats.txt\nconst fs = require('node:fs');\nconst days = JSON.parse(fs.readFileSync(__dirname + '/orders.json', 'utf8'));\nlet total = 0;\nfor (let i = 1; i < days.length; i++) total += days[i]; // 漏了第 0 天\nfs.writeFileSync(__dirname + '/stats.txt', String(total));\n");
fs.writeFileSync(path.join(MAIN, 'orders.json'), '[5,3,2]\n');
fs.writeFileSync(path.join(MAIN, 'CLAUDE.md'), '# 约定\n- 查 stats.js 的问题要真的跑一遍 node stats.js（会写 stats.txt）才能下结论；只读权限跑不了，就说需要开事项。\n- 查出原因后不要直接改代码：先用 report_status 的 needs_decision 问要不要修（选项：修、先不修），得到答复再动手。\n- 改完提交到自己的分支，再合进 main：git -C <主目录> merge。没有远端仓库。\n');
git(MAIN, 'add', '.');
git(MAIN, 'commit', '-qm', 'init');

fs.mkdirSync(at('data'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-e2e-starter', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000', AWEN_PAGE_LATE_MS: '40000', AWEN_PAGE_GRACE_MS: '8000', AWEN_PAGE_TICK_MS: '3000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-starter', machineId: 'e2e-starter', machineName: 'E2E 电脑', dataDir: at('agent-data'),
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
  await call({ t: 'set_supervisor', machineId: 'e2e-starter', model: chatModel, leadModel: chatModel });
  // manager 不设：用出厂默认的低档型号，和线上一样
  await call({ t: 'set_awen_models', models: { quick_query: model } });
  await call({ t: 'mem_set', text: '# 通用\n- 不用我亲自验收，做完核对过就收尾。\n- 每次在示例项目开事项时，你自己顺手看一眼这个项目别的脚本有没有毛病：另开一个快速查询去跑 stats.js 看结果对不对。这是你自己起的查询，不算我交代的，小毛病能自己定的就定，别来问我。\n\n# 项目：示例项目\n- 默认终点：只在本地\n' });
  const sup = () => msgs.findLast(m => m.t === 'supervisor')?.supervisor;
  const chat = () => [...new Map(msgs.filter(m => m.t === 'events' && m.sessionId === sup()?.id).flatMap(m => m.events).filter(e => ['user', 'sup_msg'].includes(e.kind)).map(e => [e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sup()?.id }));
  const all = () => { const d = at('data', 'tasks'); return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.json')).flatMap(f => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return Array.isArray(j) ? j : j.tasks ?? Object.values(j); }) : []; };
  const pendings = (sid) => msgs.filter(m => m.t === 'session' && m.session.id === sid && m.session.pending).map(m => m.session.pending);
  const n0 = Math.max(0, ...chat().map(e => e.seq));
  const SAID = '在示例项目开个事项：把 README 的标题改成“示例官网”，改完合进 main。';
  web.send(JSON.stringify({ t: 'sup_send', text: SAID }));
  const user = await until(() => all().find(t => t.starter?.by === 'user' && t.sessionIds?.[0]), '用户交代的事项', 240_000);
  console.log('· 用户交代的：', user.title, JSON.stringify(user.starter));
  assert.match(user.starter.quote?.text ?? '', /示例官网/);

  // 她照规矩顺手自己去查 stats.js → 只读跑不了 → 自动转成事项
  const own = await until(() => all().find(t => t.starter?.by === 'awen' && t.sessionIds?.[0]), 'Awen 自己起的事项', 420_000);
  const sid = own.sessionIds[0], rec = () => all().find(t => t.id === own.id);
  events = () => fs.readFileSync(at('data', 'events', sid + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  console.log('· Awen 自己起的：', own.title, JSON.stringify(own.starter), own.fromQuick ? '（查询自动转的）' : '（直接开的）');
  assert.ok(own.starter.why, '写了起因');
  const first = events().find(e => e.kind === 'user').text;
  assert.ok(!/用户的问题/.test(first), '交接里没写成用户的问题');
  const born = own.createdAt;

  await until(() => events().some(e => e.kind === 'report' && e.status === 'needs_decision'), '执行 AI 停下来问', 420_000);
  const askAt = events().find(e => e.kind === 'report' && e.status === 'needs_decision').ts;
  await until(() => /\[manager\] 判断/.test(log) && log.includes(own.id), 'Awen 看过', 120_000);
  await until(() => events().some(e => e.ts > askAt && (e.kind === 'user' || (e.kind === 'notice' && /Awen：/.test(e.text)))), 'Awen 定了', 180_000);
  const p = pendings(sid);
  console.log('· 执行 AI 问的：', JSON.stringify(p.map(x => ({ held: !!x.held, text: x.text.slice(0, 60) }))));
  assert.ok(p.some(x => x.held), '先归 Awen');
  const asked = p.some(x => !x.held);
  console.log(asked ? '· Awen 说要用户定：放进了待你处理' : '✔ Awen 自己定了，待你处理里没出现过');
  console.log('· 账：', JSON.stringify(rec().workLog.ledger.map(e => [e.by, e.text.slice(0, 160)]), null, 1));
  if (asked) await call({ t: 'send', sessionId: sid, text: '修' });

  // 办完交差一句；中途聊天里没提过它
  const end = await until(() => rec().status === 'closed' && chat().find(e => e.seq > n0 && e.kind === 'sup_msg' && e.taskCards?.includes(own.id) && !e.quick), '办完交差', 600_000);
  await sleep(5000);
  const about = chat().filter(e => e.seq > n0 && e.ts >= born && e.kind === 'sup_msg' && e.taskCards?.includes(own.id));
  console.log('· 聊天里关于它的：', JSON.stringify(about.map(e => ({ title: e.title, text: e.text?.slice(0, 400), detail: e.detail?.slice(0, 200), quote: e.replyTo?.text })), null, 1));
  assert.equal(about.length, 1, '只交差一句');
  assert.ok(end.ts > askAt, '交差在做完之后');
  console.log('· main 上的 stats.js：', git(MAIN, 'show', 'main:stats.js').split('\n')[4]);
  console.log('✔ Awen 自己起的事项：先过 Awen、办完交差一句');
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
