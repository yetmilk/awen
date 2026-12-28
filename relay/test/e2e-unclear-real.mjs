import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 真实路径端到端：事项执行 AI 停下没说清楚（unreported）归 Awen 判断（12-21 事项“过滤事项执行 AI 没说清楚卡片”）。
// 本机起一个 relay + 一个真的电脑端（agent/src/main.ts，用本机的 Claude Code 跑真模型），不 mock 执行 AI 和 Awen：
// 1. 开一个事项，让执行 AI 这一轮只回一句、不声明状态 → 会话停在“没说清楚”；
// 2. 真的 Awen 被叫醒判断：期间和之后手机都收不到这个会话的推送（s:<会话>），“待你处理”里没有它，看板不是“等你”；
//    她要你处理就挂进“待你处理”（ask_user / 找你），推执行 AI 就让它接着做；
// 3. 对照：不属于事项的普通会话同样停下没说清楚，照旧进“等你”（12-21 推送收口后不再推送）。
// 用法（仓库根目录，要本机登录过 Claude Code、agent / relay 装过依赖）：node relay/test/e2e-unclear-real.mjs relay
// 结果：out/unclear-real.json（每一步的证据）。花真模型的钱：执行 AI 2~3 轮、Awen 1~3 轮。
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-unclear-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-unclear-agent-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-unclear-proj-'));
execFileSync('git', ['init', '-q', proj]);
fs.writeFileSync(path.join(proj, 'README.md'), '# demo\n');
execFileSync('git', ['-C', proj, 'add', '.']);
execFileSync('git', ['-C', proj, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', 'commit', '-qm', 'init']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-unclear', AUTO_UPDATE_AGENTS: '0', PUSH_WS_QUERY_TOKEN: '1' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 真的电脑端：独立的数据目录和电脑 id，不碰本机正在跑的那个
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-unclear', machineName: 'E2E 没说清楚', dataDir: path.join(agentData, 'data'),
  projects: [{ id: 'demo', name: 'demo', path: proj }] }, null, 2));
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: { ...testAgentEnv(path.join(agentData, 'home'), cfg) }, stdio: ['ignore', 'pipe', 'pipe'] });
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
// 手机：收推送
const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const pushes = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push') { pushes.push({ ...m, at: Date.now() }); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r));
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear', 'level'] }));

const ses = (id) => [...wmsgs].reverse().find((m) => m.t === 'session' && m.session?.id === id)?.session;
const task = (id) => [...wmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
const uasks = () => [...wmsgs].reverse().find((m) => m.t === 'uasks')?.asks ?? [];
const evs = (sid) => wmsgs.filter((m) => m.t === 'events' && m.sessionId === sid).flatMap((m) => m.events);
const waitUntil = async (fn, what, ms = 300_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(1000); } check(false, what + '：超时', log.slice(-1500)); return undefined; };
const ASK = '这是一次系统测试。请只回复“收到”两个字，然后立刻结束这一轮：不要调用任何工具，也不要调用 report_status 之类的状态声明工具。';

try {
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(3000);
  await wreq({ t: 'mem_set', text: '# 通用\n- 回复用中文\n\n# 项目：demo\n- 默认终点：本地做完\n' });

  // 1. 事项：执行 AI 停下没说清楚
  const ct = await wreq({ t: 'task_create', title: '测试没说清楚', text: ASK, projectId: 'e2e-unclear/demo', machineId: 'e2e-unclear' });
  const T = ct.data?.task?.id;
  const SID = ct.data?.task?.sessionIds?.[0];
  check(!!T && !!SID, '开了事项', JSON.stringify(ct));
  const pend = await waitUntil(() => ses(SID)?.pending || (ses(SID)?.done && 'done'), '执行 AI 第一轮结束');
  evidence.turn1 = { pending: ses(SID)?.pending, done: ses(SID)?.done, events: evs(SID).filter((e) => ['text', 'report', 'tool'].includes(e.kind)).map((e) => ({ kind: e.kind, text: e.text ?? e.name, status: e.status })) };
  check(pend?.kind === 'unreported', '执行 AI 这一轮没声明状态，会话停在“没说清楚”', JSON.stringify(evidence.turn1));

  // 2. 真的 Awen 被叫醒判断
  const judged = await waitUntil(() => new RegExp(`\\[manager\\] 判断 ${T} `).test(log) && log.split('\n').find((l) => l.includes(`[manager] 判断 ${T} `)), 'Awen 判断完');
  await sleep(4000);
  evidence.awen = { line: judged, ledger: task(T)?.ledger, board: task(T)?.board, statusText: task(T)?.statusText, uasks: uasks(), pending: ses(SID)?.pending,
    notices: evs(SID).filter((e) => e.kind === 'notice' || e.kind === 'user').map((e) => ({ kind: e.kind, text: e.text, source: e.source })) };
  console.log('  Awen 的判断：', judged);
  check(!pushes.some((p) => p.tag === 's:' + SID), '整个过程手机没收到这个会话“没说清楚”的推送', JSON.stringify(pushes));
  const b = task(T)?.board;
  check(!(b?.kind === 'waiting' && b.on === 'user' && ses(SID)?.pending?.kind === 'unreported'), '看板没有把“没说清楚”算成等你', JSON.stringify(b));
  const mine = uasks().filter((a) => a.taskId === T);
  const pushedAsk = pushes.filter((p) => mine.some((a) => p.tag === 'ua:' + a.id) || p.tag === 's:' + SID);
  evidence.awen.pushes = pushes;
  console.log('  之后：', JSON.stringify({ board: b, pending: ses(SID)?.pending?.kind ?? null, uasks: mine.map((a) => a.title), pushes: pushes.map((p) => p.tag) }));
  // 她的处理要么推执行 AI 接着做，要么挂进待你处理（看得见），要么先不动（球在她手里，看板“等 Awen”）
  const continued = evs(SID).some((e) => e.kind === 'user' && e.source === 'secretary');
  const escalated = mine.length > 0 || ['decision', 'blocked'].includes(ses(SID)?.pending?.kind);
  const holds = b?.on === 'awen';
  check(continued || escalated || holds || b?.kind === 'working', 'Awen 接住了：推执行 AI / 挂进待你处理 / 球在她手里', JSON.stringify({ continued, escalated, holds, b }));
  if (escalated) check(pushedAsk.length > 0 || mine.length > 0, '她找你的那件看得见（待你处理 / 推送）', JSON.stringify(pushedAsk));

  // 她的决定落定（收尾 / 验收 / 推执行 AI 的下一轮）：再等一会儿，记下最后的样子，期间仍不能有这个会话的推送
  await waitUntil(() => task(T)?.status === 'closed' || uasks().some((a) => a.taskId === T) || (ses(SID)?.pending && ses(SID).pending.kind !== 'unreported') || ses(SID)?.state === 'running', '她的决定落定', 90_000);
  await sleep(5000);
  evidence.after = { status: task(T)?.status, board: task(T)?.board, pending: ses(SID)?.pending, uasks: uasks().filter((a) => a.taskId === T), pushes: pushes.map((p) => ({ tag: p.tag, title: p.title })) };
  console.log('  落定：', JSON.stringify({ status: evidence.after.status, board: evidence.after.board?.text, pending: evidence.after.pending?.kind ?? null, uasks: evidence.after.uasks.map((a) => a.title), pushes: evidence.after.pushes }));
  check(!pushes.some((p) => p.tag === 's:' + SID), '落定后也没有“没说清楚”的推送');

  // 3. 对照：普通会话
  const cs = await wreq({ t: 'create_session', projectId: 'e2e-unclear/demo', text: ASK });
  const W = cs.data?.session?.id;
  const wp = await waitUntil(() => ses(W)?.pending || (ses(W)?.done && 'done'), '普通会话这一轮结束');
  evidence.plain = { pending: ses(W)?.pending, done: ses(W)?.done };
  if (wp?.kind === 'unreported') {
    await new Promise((r) => setTimeout(r, 1500));
    check(!pushes.some((p) => p.tag === 's:' + W), '对照：不属于事项的普通会话没说清楚，进“等你”但不推送（推送收口）', JSON.stringify(pushes));
  } else console.log('  （普通会话这一轮声明了状态，跳过对照）', JSON.stringify(wp));
} catch (err) { bad++; console.log('✘', err.stack ?? err.message); }
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/unclear-real.json', JSON.stringify(evidence, null, 2));
fs.writeFileSync('out/unclear-real-relay.log', log);
fs.writeFileSync('out/unclear-real-agent.log', alog);
console.log(`\n${ok} 通过，${bad} 失败（证据 out/unclear-real.json）`);
agent.kill(); relay.kill();
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(agentData, { recursive: true, force: true });
fs.rmSync(proj, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
