// 用量记录按真实路径核对：独立账号、临时中转和电脑端，会调用本机已登录的 Gemini 和 Claude。
// 每个型号在 Awen 聊天里连发几轮，看中转和电脑端两份 awen.jsonl：Gemini 每轮用量 = 本轮各步相加（续聊不带前几轮）；Claude 有缓存读取和写入。
// 用法：node relay/test/e2e-usage-cache-real.mjs relay [--print]（--print 只打印不核对，拿来看旧代码）
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';

const RELAY = path.resolve(process.argv[2] ?? 'relay');
const AGENT = path.resolve(RELAY, '..', 'agent');
const PRINT = process.argv.includes('--print');
const ROUNDS = 3;
const MODELS = [process.env.TEST_GEMINI_MODEL || 'gemini-4-carbon-low', process.env.TEST_CLAUDE_MODEL || 'claude-haiku-5-5'];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const base = `http://127.0.0.1:${port}`;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-usage-cache-'));
const data = path.join(root, 'relay');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-usage', AUTO_UPDATE_AGENTS: '0' };
let log = '';
const keep = (c) => { c.stdout.on('data', (d) => (log += d)); c.stderr.on('data', (d) => (log += d)); return c; };
const relay = keep(spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] }));
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

const project = path.join(root, 'sample');
fs.mkdirSync(project);
const cfg = path.join(root, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-usage', machineName: 'E2E 用量', dataDir: path.join(root, 'agent'), projects: [{ id: 'sample', name: '示例', path: project }] }));
// 临时 HOME 里只链接登录要用的东西，别的（配置、会话、~/.errand）都不碰真的
const home = path.join(root, 'home');
const aenv = testAgentEnv(home, cfg, { gemini: true });
for (const f of ['Library/Keychains', '.claude/.credentials.json', ...['antigravity-cli/antigravity-oauth-token-unified', 'antigravity-unified-session', 'oauth_creds.json', 'google_accounts.json'].map((x) => `.gemini/${x}`)]) {
  const from = path.join(os.homedir(), f), to = path.join(home, f);
  if (!fs.existsSync(from)) continue;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.symlinkSync(from, to);
}
const agentLog = path.join(AGENT, '.local', 'timing', 'awen.jsonl');
const agent = keep(spawn(process.execPath, ['--import', 'tsx', 'src/index.ts', cfg], { cwd: AGENT, env: aenv, stdio: ['ignore', 'pipe', 'pipe'] }));
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((x) => JSON.parse(x)) : []);
const until = async (pred, what, ms = 150_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) { const v = pred(); if (v) return v; }
  throw new Error(`超时：${what}`);
};
let web;
try {
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const msgs = [];
  web.onmessage = (e) => msgs.push(JSON.parse(e.data));
  await new Promise((r) => (web.onopen = r));
  let rq = 0;
  const call = async (m) => {
    const reqId = `r${++rq}`;
    web.send(JSON.stringify({ ...m, reqId }));
    const r = await until(() => msgs.find((x) => x.t === 'reply' && x.reqId === reqId), m.t, 15_000);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  };
  await until(() => /电脑已连接/.test(log), '电脑端连上', 45_000);
  await sleep(6500);
  for (const model of MODELS) {
    await call({ t: 'set_supervisor', model });
    const mine = () => read(path.join(data, 'timing', 'awen.jsonl')).filter((r) => r.kind === 'user' && r.model === model);
    for (let n = 1; n <= ROUNDS; n++) {
      web.send(JSON.stringify({ t: 'sup_send', text: `第 ${n} 句，随便聊聊：只回我一句“收到${n}”，不用查东西也不用开事项。` }));
      await until(() => mine().length >= n, `${model} 第 ${n} 轮`);
      await sleep(1500);
    }
    const local = new Map(read(agentLog).map((r) => [r.roundId, r]));
    let cached = 0;
    for (const r of mine()) {
      const s = r.agent?.steps;
      const sum = s && { input: s.reduce((a, x) => a + x.input, 0), cached: s.reduce((a, x) => a + x.cached, 0), output: s.reduce((a, x) => a + x.output + x.thinking, 0) };
      console.log(JSON.stringify({ model, ok: r.ok, continued: r.agent?.continued, cut: r.agent?.cut, relay: r.usage, agent: local.get(r.roundId)?.usage, steps: sum }));
      if (PRINT) continue;
      assert.ok(r.ok && r.usage, r.error);
      assert.deepEqual(local.get(r.roundId)?.usage, r.usage, '两份记录一致');
      if (model.startsWith('gemini')) assert.deepEqual(r.usage, sum, '只记本轮新增');
      else assert.equal(typeof r.usage.cacheWrite, 'number', '记了缓存写入');
      cached += r.usage.cached;
    }
    if (!PRINT) {
      if (model.startsWith('gemini')) assert.ok(mine().some((r) => r.agent?.continued), '至少有一轮是续聊');
      assert.ok(cached > 0, '几轮下来有缓存读取');
    }
  }
  console.log('通过');
} catch (e) {
  console.error(e.message, log.slice(-2500));
  process.exitCode = 1;
} finally {
  web?.close(); agent.kill(); relay.kill(); await sleep(1500);
  fs.rmSync(root, { recursive: true, force: true });
}
process.exit();
