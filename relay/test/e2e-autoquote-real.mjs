// 真实路径端到端：自动引用原话（relay/src/autoquote.ts）。真 relay + 真电脑端 + 真模型，隔离同 e2e-chatquiet-real.mjs。
// 紧挨着的回答不引；回之前又说了一句，隔开的回答引；事项中途结果引当初交代的那句。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-autoquote-real.mjs relay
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-autoquote-'));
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
    RELAY_AGENT_TOKEN: 'agtok-e2e-autoquote', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-autoquote', machineId: 'e2e-autoquote', machineName: 'E2E 电脑', dataDir: at('agent-data'),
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
  await call({ t: 'set_supervisor', machineId: 'e2e-autoquote', model, leadModel: model });
  await call({ t: 'set_awen_models', models: { manager: model, accept: model, voice: model, background: model, quick_query: model } });
  await call({ t: 'mem_set', text: '# 通用\n- 不用我亲自验收，做完核对过就收尾。\n\n# 项目：示例项目\n- 默认终点：只在本地\n' });
  const sup = () => msgs.findLast(m => m.t === 'supervisor')?.supervisor;
  const chat = () => [...new Map(msgs.filter(m => m.t === 'events' && m.sessionId === sup()?.id).flatMap(m => m.events).filter(e => ['user', 'sup_msg', 'uask_done'].includes(e.kind)).map(e => [e.kind + e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  const said = n0 => chat().filter(e => e.kind === 'sup_msg' && e.seq > n0 && e.quick?.state !== 'running');
  const tasks = () => msgs.findLast(m => m.t === 'tasks')?.tasks ?? [];
  const say = async text => { web.send(JSON.stringify({ t: 'sup_send', text })); return (await until(() => chat().findLast(e => e.kind === 'user' && e.text === text), text, 20_000)).seq; };
  const show = e => (console.log('·', JSON.stringify({ seq: e.seq, say: e.text, quote: e.replyTo?.text })), e);

  // 1. 紧挨着
  const a = await say('17 加 25 等于几？直接说');
  let m = show(await until(() => said(a).find(e => /42/.test(e.text)), '第一句的回答'));
  assert.equal(m.replyTo, undefined, '紧挨着的不引');
  console.log('✔ 紧挨着的回答不引用');

  // 2. 她还在回，又说了一句
  await sleep(1500);
  const b = await say('中国的首都是哪？直接说');
  const c = await say('法国的首都是哪？直接说');
  await until(() => said(b).some(e => /北京/.test(e.text)) && said(b).some(e => /巴黎/.test(e.text)), '两句都回了');
  for (const e of said(b)) show(e);
  const one = said(b).find(e => /北京/.test(e.text)), two = said(b).find(e => /巴黎/.test(e.text));
  if (one === two) assert.equal(one.replyTo, undefined, '一条回两句、紧挨着：不引');
  else { assert.equal(one.replyTo?.seq, b, '隔着后一句：引先问的'); assert.equal(two.replyTo?.seq, c, '隔着上一条回答：引后问的'); }
  console.log(`✔ 连着问两句（${one === two ? '她合成一条回了' : '她分开回的'}），引用对得上`);

  // 3. 事项中途结果
  await sleep(1500);
  const d = await say('开个事项：示例项目的 README 分两步改。这一轮只做第一步：加一行“第一步”，做完停下来汇报，第二步我看过再说。结果交回给你，你在聊天里告诉我第一步做得怎样，事项先别关。');
  const t = await until(() => tasks()[0], '开了事项');
  await say('顺便问下，1 公里是多少米？直接说');
  await until(() => /\[taskback\] 交回 Awen/.test(log), '第一步做完、结果交回', 120_000);
  const backAt = Date.now() - 1000;
  m = await until(() => said(d).find(e => e.ts >= backAt && /第一步|README/.test(e.text) && !e.result && !e.uask), '第一步的结果进聊天', 40_000).catch(e => { said(d).forEach(show); throw e; });
  for (const e of said(d)) show(e);
  assert.equal(m.replyTo?.seq, d, '中途结果引当初交代的那句');
  console.log('✔ 事项中途结果引用当初交代的那句', t.id);
  assert.ok(said(d).every(e => !e.replyTo || e.replyTo.role === 'user'), '引的都是用户的话');
} catch (e) { failed = true; console.error(e); console.error(log.slice(-3000)); console.error(alog.slice(-1500)); } finally { web?.close(); agent.kill(); relay.kill(); }
await sleep(500);
process.exit(failed ? 1 : 0);
