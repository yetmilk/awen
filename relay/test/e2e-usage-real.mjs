import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 独立账号、真实中转与电脑端。会调用本机已登录模型。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';

const RELAY = process.argv[2] ?? 'relay';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(process.cwd(), 'e2e-inbox-'));
const agentData = fs.mkdtempSync(path.join(process.cwd(), 'e2e-inbox-agent-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-inbox', AUTO_UPDATE_AGENTS: '0',
  INBOX_SELF_QUIET_MS: '6000', INBOX_EXT_QUIET_MS: '8000', INBOX_TICK_MS: '1000' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

const project = fs.mkdtempSync(path.join(agentData, 'sample-'));
const code = 'AW' + Date.now();
fs.writeFileSync(path.join(project, 'VERSION'), code);
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-inbox', machineName: 'E2E 收件箱', dataDir: path.join(agentData, 'data'), projects: [{ id: 'awen', name: 'Awen', path: project }] }, null, 2));
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: { ...testAgentEnv(path.join(agentData, 'home'), cfg, { gemini: true }), GIT_CEILING_DIRECTORIES: agentData }, stdio: ['ignore', 'pipe', 'pipe'] });
let alog = '';
agent.stdout.on('data', (d) => (alog += d));
agent.stderr.on('data', (d) => (alog += d));

const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const auth = { authorization: `Bearer ${login.token}` };
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
let rq = 0;
const call = (m) => new Promise((res, rej) => {
  const reqId = `r${++rq}`;
  const t0 = wmsgs.length, deadline = Date.now() + 15000;
  web.send(JSON.stringify({ ...m, reqId }));
  const iv = setInterval(() => {
    if (Date.now() > deadline) { clearInterval(iv); return rej(new Error('请求超时 ' + m.t)); }
    const r = wmsgs.slice(t0).find((x) => x.t === 'reply' && x.reqId === reqId);
    if (r) { clearInterval(iv); r.ok ? res(r.data) : rej(new Error(r.error)); }
  }, 100);
});
const timings = () => {
  const file = path.join(data, 'timing', 'awen.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(x => JSON.parse(x)) : [];
};
const events = () => wmsgs.filter(m => m.t === 'events').flatMap(m => m.events);
const until = async (pred, ms = 180000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return; await sleep(500); }
  throw Error('超时');
};
const low = process.env.TEST_BG_MODEL || 'gemini-4-carbon-low';
try {
  await until(() => /电脑已连接/.test(log), 45000);
  await sleep(6500);
  await call({ t: 'set_awen_models', models: { background: low } });
  const share = await (await fetch(base + '/api/inbox', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '备忘录：Awen 额度回放的统计口径是输入、缓存、输出分列。', via: 'share' }) })).json();
  assert.ok(share.id);
  await call({ t: 'inbox', op: 'now', id: share.id });
  await until(() => timings().some(r => r.context?.mode === 'background'));
  const bg = timings().find(r => r.context?.mode === 'background');
  console.log('收件箱', bg.model, bg.ok, bg.context, bg.error);
  assert.equal(bg.model, low);
  assert.ok(bg.ok && bg.context.sources.some(x => x.includes('收件箱')));
  const item = (await call({ t: 'inbox', op: 'list' })).items.find(x => x.id === share.id);
  assert.ok(item && item.status !== 'wait' && item.outcomes.some(o => o.by === 'awen'), '收件箱已处理且记下去向');
  web.send(JSON.stringify({ t: 'sup_send', text: '请用 quick_query 在 Awen 项目里只读查询 VERSION 文件的完整内容，查到后在聊天里告诉我原文。不要开事项。' }));
  await until(() => events().some(e => e.kind === 'sup_msg' && String(e.text).includes(code)));
  await until(() => timings().some(r => r.context?.sources.includes('快查结果')));
  const rows = timings();
  const back = rows.find(r => r.context?.sources.includes('快查结果'));
  assert.ok(rows.some(r => r.context?.mode === 'chat' && r.ok && r.model !== low));
  assert.ok(back.ok && back.model === low && !back.agent?.continued);
  console.log('真实查询回传成功', rows.map(r => [r.model, r.context?.mode, r.agent?.inputChars, r.usage]));
} catch (e) {
  console.error(e.message, timings().map(r => [r.model, r.error, r.context?.mode]), log.slice(-900), alog.slice(-700));
  process.exitCode = 1;
} finally {
  web.close(); agent.kill(); relay.kill(); await sleep(1000);
  for (const d of [agentData, data]) fs.rmSync(d, { recursive: true, force: true });
}
