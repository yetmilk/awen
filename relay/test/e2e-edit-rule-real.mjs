// 真实路径端到端：临时 relay + 真的电脑端（借本机 Codex 登录跑真模型），用户在聊天里说人话，Awen 自己用 edit_rule 删改规矩。数据全在临时目录，规矩是编的。
// 用法（仓库根目录，要登录过 Codex）：node relay/test/e2e-edit-rule-real.mjs relay
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const RELAY = path.resolve(process.argv[2] ?? 'relay'), AGENT = path.resolve(RELAY, '..', 'agent');
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-edit-rule-real-'));
const data = path.join(tmp, 'relay'), proj = path.join(tmp, 'order-system');
for (const d of [data, proj]) fs.mkdirSync(d);
fs.writeFileSync(path.join(proj, 'README.md'), '# 订单系统\n');
execFileSync('git', ['init', '-q'], { cwd: proj });
const token = 'agtok-e2e-edit-rule';
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: token, AUTO_UPDATE_AGENTS: '0', AWEN_HABITS_CHECK_MS: '0' } });
let log = '', alog = '', ok = 0, bad = 0, agent, sup, rq = 0;
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
const check = (c, name, extra) => { if (c) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const until = async (fn, what, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(200); } throw Error(`等不到 ${what}\n${log.slice(-1500)}\n${alog.slice(-1500)}`); };
const seen = [], replies = new Map();
const DOC = `# 通用
- 先说结论
- 发版前先跟我说一声

# 项目：订单系统
- 默认终点：只在本地
- 每周五 18:00 到周日 24:00 禁止发版，其余时间可以自由发版。（12-22）
- 导出的表格统一用 CSV。
- 发版前先跟我说一声
`;
try {
  const base = `http://127.0.0.1:${port}`;
  await until(() => fetch(base + '/api/version').catch(() => 0), '启动', 30_000);
  const cfg = path.join(tmp, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: token, machineId: 'e2e-edit-rule', machineName: '示例电脑', dataDir: path.join(tmp, 'agent'), projects: [{ id: 'order', name: '订单系统', path: proj }] }));
  // 临时 HOME 里没有登录：和 e2e-wakesay-real.mjs 一样借一份本机 Codex 登录，跑完就删
  const codexHome = path.join(tmp, 'home', '.codex');
  fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  fs.copyFileSync(path.join(os.homedir(), '.codex', 'auth.json'), path.join(codexHome, 'auth.json'));
  fs.chmodSync(path.join(codexHome, 'auth.json'), 0o600);
  process.once('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
  agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: { ...testAgentEnv(path.join(tmp, 'home'), cfg), CODEX_HOME: codexHome, GIT_CEILING_DIRECTORIES: tmp }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [agent.stdout, agent.stderr]) s.on('data', (d) => (alog += d));
  await until(() => /电脑已连接/.test(log), '电脑端连上', 60_000);
  await sleep(3000);
  const login = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  web.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'reply') replies.set(m.reqId, m); if (m.t === 'state') sup = m.supervisor?.id ?? sup; if (m.t === 'events' && m.sessionId === sup) seen.push(...m.events); };
  await new Promise((r) => (web.onopen = r));
  const call = async (m) => { const reqId = 'r' + ++rq; web.send(JSON.stringify({ ...m, reqId })); const r = await until(() => replies.get(reqId), m.t, 10_000); if (!r.ok) throw Error(r.error); return r.data; };
  const text = async () => (await call({ t: 'mem_get' })).text;
  const say = async (t) => {
    const from = seen.length;
    web.send(JSON.stringify({ t: 'sup_send', text: t }));
    await until(() => seen.slice(from).some((e) => e.kind === 'sup_msg'), '回话', 240_000);
    await sleep(3000); // 这一轮收尾
    const said = seen.slice(from).filter((e) => e.kind === 'sup_msg').map((e) => e.text).join('\n');
    console.log(`\n用户：${t}\nAwen：${said}`);
    return said;
  };
  await call({ t: 'mem_set', text: DOC });
  await say('订单系统里周五到周日禁止发版那条规矩删掉');
  const t1 = await text();
  check(t1 === DOC.trim().replace(/- 每周五.*\n/, ''), '删：只少了那一条', t1);
  await say('订单系统导出表格用 CSV 那条，改成统一用 Excel');
  const t2 = await text();
  check(/Excel/.test(t2) && !/CSV/.test(t2) && t2.split('\n').length === t1.split('\n').length, '改：原位改掉', t2);
  await say('“每天写日报”那条规矩删掉');
  check((await text()) === t2, '找不到：没动');
  await say('“发版前先跟我说一声”这条规矩删掉');
  const t3 = await text();
  check(t3 === t2 || !/发版前先跟我说一声/.test(t3), '两节里都有：要么问清楚没动，要么两条都删，不会只猜一条', t3);
  const vs = (await call({ t: 'mem_get' })).versions;
  await call({ t: 'mem_restore', id: vs.findLast((v) => v.by === 'user').id });
  check((await text()) === DOC.trim(), '撤销：恢复到删改之前');
} catch (err) { bad++; console.log('✘', err.stack); }
console.log(`\n${ok} 通过，${bad} 失败`);
agent?.kill(); relay.kill();
await sleep(1000);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
