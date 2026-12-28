// 决策日志真实路径端到端：真 relay + 真电脑端（agent/src，本机登录的 Codex 跑真模型，登录文件拷进临时目录、退出就删），执行 AI 和 Awen 都不 mock。数据目录、端口、电脑 id 全隔离。
// 1. 执行 AI 真的用 report_status 问一个规矩里写了答案的问题 → 真的 Awen 替用户定 → 用户改选另一个 → 标成被推翻；
// 2. 执行 AI 问一个规矩里写了必须问用户的 → 挂给用户 → 用户没选推荐的那个；
// 3. 用户在聊天里问“要我拍板几件、你替我定的被推翻几件”→ 真的 Awen 调 read_decisions 答出来。
// 用法（仓库根目录）：node relay/test/e2e-decisions-real.mjs relay。结果：out/decisions-real.json。花真模型的钱：约 8 轮。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-decisions-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-decisions-agent-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-decisions-proj-'));
execFileSync('git', ['init', '-q', proj]);
fs.writeFileSync(path.join(proj, 'README.md'), '# demo\n');
execFileSync('git', ['-C', proj, 'add', '.']);
execFileSync('git', ['-C', proj, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', 'commit', '-qm', 'init']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-decisions', AUTO_UPDATE_AGENTS: '0', PUSH_WS_QUERY_TOKEN: '1' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 真的电脑端：独立的数据目录和电脑 id，不碰本机正在跑的那个
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-decisions', machineName: 'E2E 决策日志', dataDir: path.join(agentData, 'data'),
  projects: [{ id: 'demo', name: 'demo', path: proj }] }, null, 2));
const profile = path.join(agentData, 'home', '.codex');
fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
const auth = path.join(profile, 'auth.json');
fs.copyFileSync(path.join(os.homedir(), '.codex', 'auth.json'), auth, fs.constants.COPYFILE_EXCL);
fs.chmodSync(auth, 0o600);
const MODEL = 'gpt-6.2-sol';
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: { ...testAgentEnv(path.join(agentData, 'home'), cfg), CODEX_HOME: profile }, stdio: ['ignore', 'pipe', 'pipe'] });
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
const open = async (title, text) => { const r = await wreq({ t: 'task_create', title, text, projectId: 'e2e-decisions/demo', machineId: 'e2e-decisions', model: MODEL, effort: 'low' }); return { T: r.data.task.id, S: r.data.task.sessionIds[0] }; };

try {
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(3000);
  await wreq({ t: 'set_supervisor', machineId: 'e2e-decisions', model: MODEL, leadModel: MODEL });
  await wreq({ t: 'set_awen_models', models: { manager: MODEL, accept: MODEL, background: MODEL, voice: MODEL, habits: MODEL } });
  await wreq({ t: 'mem_set', text: '# 通用\n- 回复用中文\n- 执行 AI 问的，规矩里写了答案的你直接替我定\n\n# 项目：demo\n- 默认终点：本地做完\n- 图表库统一用 ECharts\n- 要不要录验收视频，每次都必须由我本人拍板，不能替我定\n' });

  const a = await open('报表图表选型', askText('图表用哪个库？', ['ECharts', 'Chart.js'], 'ECharts'));
  const d = await waitUntil(() => rows().find((r) => r.who === 'awen' && r.taskId === a.T && /图表/.test(r.question)), 'Awen 替用户定了');
  console.log('  Awen 定的：', JSON.stringify(d));
  check(d?.pick === 'ECharts' && !!d?.basis, '真的 Awen 照规矩替用户定了，记下定了什么和依据');
  await waitUntil(() => evs(a.S).some((e) => e.kind === 'user' && e.source === 'secretary') && ses(a.S)?.state !== 'running', '执行 AI 收到');
  wsend({ t: 'send', sessionId: a.S, text: '改成 Chart.js' });
  const o = await waitUntil(() => rows().find((r) => r.id === d?.id && r.outcome), '有定论');
  console.log('  后来：', o?.outcome, o?.outcomeWhy);
  check(o?.outcome === 'overturned', '用户改选后标成被推翻');

  const b = await open('验收方式', askText('这次要不要录验收视频？', ['要录', '不录'], '要录'));
  const q = await waitUntil(() => rows().find((r) => r.who === 'user' && r.taskId === b.T), '挂给用户');
  console.log('  要用户定的：', JSON.stringify(q));
  check(q?.options?.includes('不录'), '规矩说必须问的，真的挂给了用户');
  const cardOf = uasks().find((x) => x.taskId === b.T);
  if (q?.via === 'card' && cardOf) await wreq({ t: 'uask', id: cardOf.id, sid: cardOf.sessionId, act: 'choice', choice: '不录' });
  else wsend({ t: 'send', sessionId: b.S, text: '不录' });
  const p = await waitUntil(() => rows().find((r) => r.id === q?.id && r.result), '用户的选择');
  check(p?.result === 'picked' && p.choice === '不录', '用户没选推荐项，记下了', JSON.stringify(p));

  await sleep(15000);
  const n0 = wmsgs.length;
  wsend({ t: 'sup_send', text: '查一下决策日志：今天要我拍板的有几件？你替我定的有几件，被推翻几件？' });
  const say = await waitUntil(() => wmsgs.slice(n0).filter((x) => x.t === 'events').flatMap((x) => x.events).filter((e) => e.kind === 'sup_msg' && /推翻/.test(e.text)).at(-1), 'Awen 回答');
  console.log('  Awen 答：', say?.text);
  evidence.answer = say?.text;
  evidence.rows = rows();
  const mine = rows().filter((r) => r.result !== 'merged');
  evidence.truth = { user: mine.filter((r) => r.who === 'user').length, awen: mine.filter((r) => r.who === 'awen').length, overturned: mine.filter((r) => r.outcome === 'overturned').length };
  console.log('  日志里：', JSON.stringify(evidence.truth));
} catch (err) { bad++; console.log('✘', err.stack ?? err.message); }
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/decisions-real.json', JSON.stringify(evidence, null, 2));
fs.writeFileSync('out/decisions-real-relay.log', log);
fs.writeFileSync('out/decisions-real-agent.log', alog);
console.log(`\n${ok} 通过，${bad} 失败（证据 out/decisions-real.json）`);
agent.kill(); relay.kill(); fs.rmSync(auth, { force: true });
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(agentData, { recursive: true, force: true });
fs.rmSync(proj, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
