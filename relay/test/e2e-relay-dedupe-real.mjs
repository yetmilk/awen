import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 真实路径端到端：临时 relay + 真的电脑端 + 真模型。一句话说到两个事项，Awen 自己转，两边都要收到；同一事项重复转要拦下并写明没有发送。
// 用法（仓库根目录，本机登录过 Claude Code）：node relay/test/e2e-relay-dedupe-real.mjs relay
// 数据都在临时目录，不碰本机正在跑的电脑端。结果：out/relay-dedupe-real.json
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-rdd-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-rdd-agent-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-rdd', AUTO_UPDATE_AGENTS: '0' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

const proj = path.join(agentData, 'shop');
fs.mkdirSync(proj, { recursive: true });
fs.writeFileSync(path.join(proj, 'README.md'), '# 订单系统\n');
execFileSync('sh', ['-c', 'git init -q && git add -A && git -c user.name=demo -c user.email=demo@example.com commit -qm init'], { cwd: proj });
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-rdd', machineName: 'E2E 转话', dataDir: path.join(agentData, 'data'), projects: [{ id: 'demo', name: '订单系统', path: proj }] }, null, 2));
// 临时用户目录里只链接模型登录要用的（和 e2e-peer-refs-real 一样），清理时只删链接
for (const f of ['Library/Keychains', '.claude/.credentials.json']) {
  const from = path.join(os.homedir(), f), to = path.join(agentData, 'home', f);
  if (fs.existsSync(from)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.symlinkSync(from, to); }
}
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: { ...testAgentEnv(path.join(agentData, 'home'), cfg) }, stdio: ['ignore', 'pipe', 'pipe'] });
let alog = '';
agent.stdout.on('data', (d) => (alog += d));
agent.stderr.on('data', (d) => (alog += d));

const evidence = {};
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const auth = { authorization: `Bearer ${login.token}` };
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
let rq = 0;
const call = (m) => new Promise((res, rej) => {
  const reqId = `r${++rq}`;
  const t0 = wmsgs.length;
  web.send(JSON.stringify({ ...m, reqId }));
  const iv = setInterval(() => {
    const r = wmsgs.slice(t0).find((x) => x.t === 'reply' && x.reqId === reqId);
    if (r) { clearInterval(iv); r.ok ? res(r.data) : rej(new Error(r.error)); }
  }, 100);
});
const allEv = () => wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const rounds = () => allEv().filter((e) => e.kind === 'sup_round').length;
const lastOf = (t, k) => [...wmsgs].reverse().find((m) => m.t === t || (m.t === 'state' && m[k]));
const waitFor = async (fn, what, ms = 300_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(1000); }
  check(false, what + '：等超时了', log.slice(-1500));
  return false;
};
try {
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(4000);

  const tasksNow = () => lastOf('tasks', 'tasks')?.tasks ?? [];
  const say = (text) => web.send(JSON.stringify({ t: 'sup_send', text }));
  web.send(JSON.stringify({ t: 'sup_presence', present: true }));
  // 直接读 relay 存的数据核对：转话路由在 tasks/，执行会话真收到的话在 events/
  const saved = (id) => {
    const walk = (o) => { if (!o || typeof o !== 'object') return; if (o.id === id && o.title) return o; for (const v of Object.values(o)) { const r = walk(v); if (r) return r; } };
    for (const f of fs.readdirSync(path.join(data, 'tasks')).filter((f) => f.endsWith('.json'))) { const r = walk(JSON.parse(fs.readFileSync(path.join(data, 'tasks', f), 'utf8'))); if (r) return r; }
  };
  const got = (sid, words) => fs.readFileSync(path.join(data, 'events', `${sid}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.kind === 'user' && e.source === 'secretary' && e.text.includes(words));
  const open = async (title, text) => {
    const r = await call({ t: 'task_create', title, text, projectId: 'e2e-rdd/demo', machineId: 'e2e-rdd' });
    return (r.task ?? r);
  };
  const A = await open('订单导出接口', '只写一份 export.md 草稿：订单导出接口的字段名列表（三五行）。写完停下等我补充，不要提交');
  const B = await open('订单导入接口', '只写一份 import.md 草稿：订单导入接口的字段名列表（三五行）。写完停下等我补充，不要提交');
  await sleep(1000);
  const [na, nb] = [saved(A.id).no, saved(B.id).no];
  const wait = (id) => waitFor(() => saved(id).sessionIds.every((sid) => /"kind":"result"/.test(fs.readFileSync(path.join(data, 'events', `${sid}.jsonl`), 'utf8'))), '第一轮写完');
  await wait(A.id); await wait(B.id);

  // 1. 一句话说到两个事项
  const said = `${na} 和 ${nb} 的字段名都统一改成 order_ 开头，两边分别转过去`;
  let n = rounds(); say(said);
  await waitFor(() => rounds() > n, 'Awen 处理完那句话');
  await sleep(2000);
  const ga = got(A.sessionIds[0], 'order_'), gb = got(B.sessionIds[0], 'order_');
  evidence.both = { said, a: { no: na, got: ga.map((e) => e.text), routes: saved(A.id).workLog?.routes }, b: { no: nb, got: gb.map((e) => e.text), routes: saved(B.id).workLog?.routes } };
  check(ga.length >= 1, `#${na} 收到了`, JSON.stringify(evidence.both));
  check(gb.length >= 1, `#${nb} 收到了`, JSON.stringify(evidence.both));
  console.log('  转话时用的原话：', JSON.stringify([evidence.both.a.routes, evidence.both.b.routes]));

  // 2. 同一事项重复转
  const again = `测试转话去重：请对 ${na} 连续调两次 relay_to_task，两次都带我这整句原话，然后把第二次工具返回的 note 原样告诉我`;
  const msgsOf = () => allEv().filter((e) => e.kind === 'sup_msg').length;
  n = msgsOf(); say(again);
  await waitFor(() => msgsOf() > n && allEv().filter((e) => e.kind === 'sup_msg').some((e) => /note|没有发送|第二次/.test(e.text)), 'Awen 处理完重复转');
  await sleep(2000);
  const twice = got(A.sessionIds[0], '测试转话去重');
  const reply = allEv().filter((e) => e.kind === 'sup_msg').map((e) => e.text).pop();
  evidence.dup = { got: twice.length, reply };
  check(twice.length === 1, '重复转的只收到一次', JSON.stringify(evidence.dup));
  check(/没有发送/.test(reply ?? ''), '返回写明没有发送', reply);
  console.log('  Awen 的回复：', reply);
} catch (err) { bad++; console.log('✘', err.stack ?? err.message); }
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/relay-dedupe-real.json', JSON.stringify(evidence, null, 2));
fs.writeFileSync('out/relay-dedupe-real-relay.log', log);
fs.writeFileSync('out/relay-dedupe-real-agent.log', alog);
console.log(`\n${ok} 通过，${bad} 失败（证据 out/relay-dedupe-real.json）`);
agent.kill(); relay.kill();
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(agentData, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
