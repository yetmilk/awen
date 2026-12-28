// 给“替你定的”点赞的真实路径：真 relay + 真电脑端，执行 AI 和 Awen 都是真模型。数据目录、端口、电脑 id 全隔离。
// Awen 照规矩替他定两件 → 点赞、取消、重复点 → 赞过再验收不多算 → 赞过又改主意按推翻算。界面在 ui-minelike.mjs。
// 用法（仓库根目录）：node relay/test/e2e-minelike-real.mjs relay（用本机的 Claude 登录，E2E_MODEL 换型号）。结果：out/minelike-real.json。
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-minelike-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-minelike-agent-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-minelike-proj-'));
execFileSync('git', ['init', '-q', proj]);
fs.writeFileSync(path.join(proj, 'README.md'), '# demo\n');
execFileSync('git', ['-C', proj, 'add', '.']);
execFileSync('git', ['-C', proj, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', 'commit', '-qm', 'init']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-minelike', AUTO_UPDATE_AGENTS: '0', PUSH_WS_QUERY_TOKEN: '1' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 真的电脑端：独立的数据目录和电脑 id，不碰本机正在跑的那个
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-minelike', machineName: 'E2E 决策日志', dataDir: path.join(agentData, 'data'),
  projects: [{ id: 'demo', name: 'demo', path: proj }] }, null, 2));
// 用本机的 Claude 登录：只给测试 HOME 链接钥匙串，不复制凭据；结束先拆链接再清目录
const home = path.join(agentData, 'home'), kc = path.join(home, 'Library/Keychains');
fs.mkdirSync(path.dirname(kc), { recursive: true });
fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), kc);
const MODEL = process.env.E2E_MODEL || 'claude-haiku-5-5';
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: testAgentEnv(home, cfg), stdio: ['ignore', 'pipe', 'pipe'] });
let alog = '';
agent.stdout.on('data', (d) => (alog += d));
agent.stderr.on('data', (d) => (alog += d));

const evidence = {};
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
const wsend = (m) => web.send(JSON.stringify(m));
let rq = 0;
const wreq = async (m) => { const reqId = `w${++rq}`; wsend({ ...m, reqId }); for (let i = 0; i < 300; i++) { const x = wmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(50); } throw new Error('网页请求没回复 ' + m.t); };
const ses = (id) => [...wmsgs].reverse().find((m) => m.t === 'session' && m.session?.id === id)?.session;
const task = (id) => [...wmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
const uasks = () => [...wmsgs].reverse().find((m) => m.t === 'uasks')?.asks ?? [];
const evs = (sid) => wmsgs.filter((m) => m.t === 'events' && m.sessionId === sid).flatMap((m) => m.events);
const waitUntil = async (fn, what, ms = 150_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(1000); } throw new Error(what + '：超时\n' + log.slice(-1500) + alog.slice(-800)); };
const dir = path.join(data, 'decisions');
const rows = () => { const m = new Map(); if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) if (l) { const r = JSON.parse(l); m.set(r.id, r); } return [...m.values()]; };
const askText = (q, opts, rec) => `这是一次流程测试，不要写代码、不要读文件。直接调用 report_status：status 用 needs_decision，message 是“${q}”，options 是 ${JSON.stringify(opts)}，recommend 是 "${rec}"，context、why、tradeoffs 各写一句。然后结束这一轮。之后收到选择，就只回复“收到”并用 report_status 报 done、goal_done 写 false。`;
const open = async (title, text) => { const r = await wreq({ t: 'task_create', title, text, projectId: 'e2e-minelike/demo', machineId: 'e2e-minelike', model: MODEL, effort: 'low' }); return { T: r.data.task.id, S: r.data.task.sessionIds[0] }; };

try {
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(3000);
  await wreq({ t: 'set_supervisor', machineId: 'e2e-minelike', model: MODEL, leadModel: MODEL });
  await wreq({ t: 'set_awen_models', models: { manager: MODEL, accept: MODEL, background: MODEL, voice: MODEL, habits: MODEL } });
  // 新账号自带的规矩一条不动（“没放给 Awen 的我验收过再结项”就在里面），只加这个项目的
  const doc0 = (await wreq({ t: 'mem_get' })).data?.text ?? '';
  check(/Awen 替我定的，那类事还没放给 Awen 的，我验收过再结项/.test(doc0), '新账号默认就有这条规矩', doc0.slice(0, 300));
  await wreq({ t: 'mem_set', text: doc0 + '\n- 执行 AI 问的，规矩里写了答案的，Awen 直接替我定。\n\n# 项目：demo\n- 默认终点：本地做完\n- 图表库统一用 ECharts\n- 页面主色统一用蓝色\n' });
  const ask2 = (title, q, opts, file) => open(title, `这是一次流程测试，不用读别的文件。先用 report_status：status 用 needs_decision，message 是“${q}”，options 是 ${JSON.stringify(opts)}，recommend 是 "${opts[0]}"，context、why、tradeoffs 各写一句。结束这一轮。这个问题谁定都行，规矩里写了的 Awen 直接定。之后收到答复，只把选中的写进 ${file}，然后用 report_status 报 done、goal_done 写 true，message 写“写进 ${file} 了”。`);
  const decOf = (x) => waitUntil(() => rows().find((r) => r.who === 'awen' && r.taskId === x.T && r.via === 'pending'), 'Awen 替用户定了', 60_000);
  const now = (d) => rows().find((r) => r.id === d.id);
  const cls = (d) => [...wmsgs].reverse().find((m) => m.t === 'classes')?.classes?.find((c) => c.key === now(d).cls);
  const nIs = (d, n) => waitUntil(() => cls(d)?.n === n, '数到 ' + n, 30_000).then(() => true, () => false);
  const marks = () => [...wmsgs].reverse().find((m) => m.t === 'mine_marks')?.marks;
  const like = (x, d, on) => wreq({ t: 'mine', op: 'like', taskId: x.T, id: d.id, on });
  // 两件一起跑：一件赞完验收，一件赞完改主意
  const [a, b] = await Promise.all([ask2('首页主色', '首页主色用哪个颜色？', ['蓝色', '绿色'], 'color.txt'), ask2('报表图表库', '报表的图表用哪个库？', ['ECharts', 'Chart.js'], 'chart.txt')]);
  const [da, db] = await Promise.all([decOf(a), decOf(b)]);
  console.log('  Awen 定的：', JSON.stringify([da, db].map((d) => [d.cls, d.plain])));
  check(true, 'Awen 真的替他定了两件');
  if (!da.cls || !db.cls) console.log('  有漏写类名的：点赞以后系统补（classify）');
  const r1 = await like(a, da, true);
  check(r1.ok && await nIs(da, 1) && marks()?.liked.includes(da.id), '点赞：连着认可数到 1，推给所有打开的页面', JSON.stringify([r1, cls(da)]));
  await like(a, da, false);
  check(await nIs(da, 0) && !marks().liked.length, '取消：数回到 0', JSON.stringify(cls(da)));
  await like(a, da, true); await like(a, da, true);
  check(await nIs(da, 1), '再赞、重复赞：还是 1');
  await like(b, db, true);
  await waitUntil(() => now(db).cls, '归类', 30_000);
  const same = () => now(db).cls === now(da).cls ? 2 : 1;
  check(await nIs(db, same()), '另一件也赞了，算进它那一类');
  let at = 0;
  await waitUntil(() => { const p = ses(a.S)?.pending; if (p?.options?.includes('验收通过') && p.since !== at) { at = p.since; wsend({ t: 'send', sessionId: a.S, text: '验收通过' }); } return task(a.T)?.status === 'closed'; }, '验收通过后结项', 240_000);
  await sleep(500);
  check(at > 0 && now(da).outcome === 'confirmed' && !!now(da).like, '赞了照样请他验收，验收通过后结项', JSON.stringify(now(da)));
  check(cls(da)?.n === same(), '赞过又验收：没有多算', JSON.stringify(cls(da)));
  evidence.liked = { decision: now(da), cls: cls(da) };
  await waitUntil(() => ses(b.S)?.pending?.options?.includes('验收通过'), '第二件等验收', 240_000);
  const c = await wreq({ t: 'mine', op: 'change', taskId: b.T, id: db.id, text: 'Chart.js' });
  check(c.ok && now(db).outcome === 'overturned' && !now(db).like && marks().changed.includes(db.id) && !marks().liked.includes(db.id), '赞过又改主意：按推翻算，赞去掉', JSON.stringify([c, now(db)]));
  check(await nIs(db, 0), '那一类重新数', JSON.stringify(cls(db)));
  check((await like(b, db, true)).ok === false, '改过的不能再赞');
  evidence.changed = { decision: now(db), cls: cls(db), marks: marks() };
} catch (err) { bad++; console.log('✘', err.stack ?? err.message); }
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/minelike-real.json', JSON.stringify(evidence, null, 2));
fs.writeFileSync('out/minelike-real-relay.log', log);
fs.writeFileSync('out/minelike-real-agent.log', alog);
console.log(`\n${ok} 通过，${bad} 失败（证据 out/minelike-real.json）`);
agent.kill(); relay.kill(); fs.rmSync(kc, { force: true });
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(agentData, { recursive: true, force: true });
fs.rmSync(proj, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
