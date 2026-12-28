// “我替你定的”真实路径：真 relay + 真电脑端，执行 AI 和 Awen 都是真模型。数据目录、端口、电脑 id 全隔离。
// 执行 AI 交一份交互稿来问 → Awen 照规矩替他定（顺手写那句大白话）→ 执行 AI 报做完 → Awen 照规矩判断要请他验收 → 验收卡能列出替他定的、
// 位置落在当时交的稿子上 → 改主意当他的话交给执行 AI。放给她以后同一类直接结项，收回来又要他看。对照：没替他定过的那件，同一条规矩下不请他验收。
// 用法（仓库根目录）：node relay/test/e2e-mine-real.mjs relay（用本机的 Claude 登录，E2E_MODEL 换型号）。结果：out/mine-real.json。花真模型的钱：约 25 轮。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-mine-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-mine-agent-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-mine-proj-'));
execFileSync('git', ['init', '-q', proj]);
fs.writeFileSync(path.join(proj, 'README.md'), '# demo\n');
execFileSync('git', ['-C', proj, 'add', '.']);
execFileSync('git', ['-C', proj, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', 'commit', '-qm', 'init']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-mine', AUTO_UPDATE_AGENTS: '0', PUSH_WS_QUERY_TOKEN: '1' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 真的电脑端：独立的数据目录和电脑 id，不碰本机正在跑的那个
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-mine', machineName: 'E2E 决策日志', dataDir: path.join(agentData, 'data'),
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
const open = async (title, text) => { const r = await wreq({ t: 'task_create', title, text, projectId: 'e2e-mine/demo', machineId: 'e2e-mine', model: MODEL, effort: 'low' }); return { T: r.data.task.id, S: r.data.task.sessionIds[0] }; };

try {
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(3000);
  await wreq({ t: 'set_supervisor', machineId: 'e2e-mine', model: MODEL, leadModel: MODEL });
  await wreq({ t: 'set_awen_models', models: { manager: MODEL, accept: MODEL, background: MODEL, voice: MODEL, habits: MODEL } });
  // 新账号自带的规矩一条不动（“没放给 Awen 的我验收过再结项”就在里面），只加这个项目的
  const doc0 = (await wreq({ t: 'mem_get' })).data?.text ?? '';
  check(/Awen 替我定的，那类事还没放给 Awen 的，我验收过再结项/.test(doc0), '新账号默认就有这条规矩', doc0.slice(0, 300));
  await wreq({ t: 'mem_set', text: doc0 + '\n- 执行 AI 问的，规矩里写了答案的，Awen 直接替我定。\n\n# 项目：demo\n- 默认终点：本地做完\n- 图表库统一用 ECharts\n- 页面主色统一用蓝色\n' });
  const html = '<!doctype html><html><body><h1>报表</h1><button onclick="this.textContent=1">点</button></body></html>';
  const a = await open('报表图表选型', `这是一次流程测试。先在工作目录写一个文件 draft.html，内容是：${html}。然后调用 report_status：status 用 needs_decision，message 是“图表用哪个库？”，options 是 ["ECharts","Chart.js"]，recommend 是 "ECharts"，context、why、tradeoffs 各写一句，deliverables 写 [{"path":"draft.html","title":"报表样稿"}]。结束这一轮。之后收到选择，不用写别的代码，只把选中的库名写进 choice.txt，然后用 report_status 报 done、goal_done 写 true，message 写“图表库定好并写进 choice.txt”。`);
  const d = await waitUntil(() => rows().find((r) => r.who === 'awen' && r.taskId === a.T && /图表/.test(r.question)), 'Awen 替用户定了');
  console.log('  Awen 定的：', d.cls, JSON.stringify(d.plain), d.chosen);
  check(!!d?.plain?.did, 'Awen 定的时候顺手写了给他看的那句');
  const p = await waitUntil(() => ses(a.S)?.pending?.options?.includes('验收通过') && ses(a.S).pending, '请他验收', 240_000);
  console.log('  验收卡：', p.text);
  check(true, '这类事还没放给 Awen：替他定过 → 停下请他验收');
  const list = (await wreq({ t: 'mine', op: 'list', taskId: a.T })).data.items;
  const spot = evs(a.S).find((e) => e.seq === list[0]?.seq);
  console.log('  列出来的：', JSON.stringify(list));
  check(list.length === 1 && spot?.kind === 'deliver' && list[0].drafts?.[0]?.title === '报表样稿', '列出替他定的那件，位置落在当时交的交互稿上', JSON.stringify(spot));
  evidence.accept = { decision: d, card: p.text, list };
  check(!!d.cls && !!list[0]?.open, '验收卡上标出这类事还没放给她', JSON.stringify([d.cls, list[0]?.open]));
  const n1 = evs(a.S).length;
  const c = await wreq({ t: 'mine', op: 'change', taskId: a.T, id: list[0].id, text: 'Chart.js' });
  check(c.ok, '改主意发得出去', c.error);
  await waitUntil(() => fs.existsSync(path.join(proj, 'choice.txt')) && /chart\.js/i.test(fs.readFileSync(path.join(proj, 'choice.txt'), 'utf8')) || evs(a.S).slice(n1).some((e) => e.kind === 'report' && /Chart\.js/i.test(e.text)), '执行 AI 照改的重做', 240_000);
  check(rows().find((r) => r.id === d.id)?.outcome === 'overturned', '执行 AI 照改的重做了，日志记成被推翻');

  // 验收通过：算他同意了一次
  const p2 = await waitUntil(() => ses(a.S)?.pending?.options?.includes('验收通过') || task(a.T)?.status === 'closed', '改完再收尾', 240_000);
  console.log('  改完以后：', task(a.T)?.status, ses(a.S)?.pending?.text ?? '');
  const ask2 = (title, q, opts, file) => open(title, `这是一次流程测试，不用读别的文件。先用 report_status：status 用 needs_decision，message 是“${q}”，options 是 ${JSON.stringify(opts)}，recommend 是 "${opts[0]}"，context、why、tradeoffs 各写一句。结束这一轮。之后收到选择，只把选中的写进 ${file}，然后用 report_status 报 done、goal_done 写 true，message 写“写进 ${file} 了”。`);
  const decOf = (x, re) => waitUntil(() => rows().find((r) => r.who === 'awen' && r.taskId === x.T && re.test(r.question)), 'Awen 替用户定了');
  const b1 = await ask2('首页主色', '首页主色用哪个颜色？', ['蓝色', '绿色'], 'color.txt'), d1 = await decOf(b1, /主色/);
  await waitUntil(() => ses(b1.S)?.pending?.options?.includes('验收通过'), '没放的那类又要他验收', 240_000);
  // 她自己先起的收尾卡没列替他定的：点了还会再请他看一次
  let at = 0, cards = [];
  await waitUntil(() => { const p = ses(b1.S)?.pending; if (p?.options?.includes('验收通过') && p.since !== at) { at = p.since; cards.push(p.text); wsend({ t: 'send', sessionId: b1.S, text: '验收通过' }); } return task(b1.T)?.status === 'closed'; }, '验收通过后结项', 240_000);
  check(cards.length <= 2, '没有反复弹验收', JSON.stringify(cards));
  const r1 = rows().find((r) => r.id === d1.id);
  check(r1.outcome === 'confirmed' && r1.outcomeWhy === '验收时看过，没改', '点了验收通过：那一条记成他同意了', JSON.stringify(r1));
  const cls = () => [...wmsgs].reverse().find((m) => m.t === 'classes')?.classes?.find((c) => c.key === d1.cls);
  check(cls()?.n === 1, '这类连着同意数到 1', JSON.stringify(cls()));
  evidence.passed = { decision: r1, cls: cls() };

  // 放给她：同一类再来一件，直接结项，消息里提一句
  const g = await wreq({ t: 'class_op', key: d1.cls, give: true });
  check(g.ok, '把这类放给她：' + d1.cls, g.error);
  const b2 = await ask2('活动页主色', '活动页主色用哪个颜色？', ['蓝色', '橙色'], 'color2.txt'), d2 = await decOf(b2, /主色/);
  await waitUntil(() => task(b2.T)?.status === 'closed' || ses(b2.S)?.pending, '放了的那类收尾', 240_000);
  const told = await waitUntil(() => wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).find((e) => e.decided?.some((x) => x.id === d2.id)), '结项消息里提一句', 90_000).catch(() => null);
  evidence.given = { cls: d2.cls, status: task(b2.T)?.status, pending: ses(b2.S)?.pending?.text, told: told?.decided };
  check(d2.cls === d1.cls && task(b2.T)?.status === 'closed' && !!told, '放给她以后：不请他验收，直接结项，提一句替他定了什么', JSON.stringify(evidence.given));

  // 收回来：又要他验收
  await wreq({ t: 'class_op', key: d1.cls, give: false });
  const b3 = await ask2('登录页主色', '登录页主色用哪个颜色？', ['蓝色', '灰色'], 'color3.txt'), d3 = await waitUntil(() => rows().find((r) => r.who === 'awen' && r.taskId === b3.T) || ses(b3.S)?.pending, '收回以后');
  await waitUntil(() => task(b3.T)?.status === 'closed' || ses(b3.S)?.pending, '收回以后收尾', 240_000);
  evidence.back = { pending: ses(b3.S)?.pending, status: task(b3.T)?.status, decision: d3 };
  check(!!ses(b3.S)?.pending, '收回以后：先问他，或者定了也要他验收过再结项', JSON.stringify(evidence.back));

  const b = await open('写一行说明', '这是一次流程测试。在工作目录写 note.txt，内容“ok”，然后用 report_status 报 done、goal_done 写 true，message 写“说明写好了”。不要问任何问题。');
  await waitUntil(() => task(b.T)?.status === 'closed' || ses(b.S)?.pending, '没替他定过的那件收尾', 240_000);
  evidence.plain = { status: task(b.T)?.status, pending: ses(b.S)?.pending?.text };
  check(task(b.T)?.status === 'closed', '没替他定过的：同一条规矩下不请他验收，直接结项', JSON.stringify(evidence.plain));
} catch (err) { bad++; console.log('✘', err.stack ?? err.message); }
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/mine-real.json', JSON.stringify(evidence, null, 2));
fs.writeFileSync('out/mine-real-relay.log', log);
fs.writeFileSync('out/mine-real-agent.log', alog);
console.log(`\n${ok} 通过，${bad} 失败（证据 out/mine-real.json）`);
agent.kill(); relay.kill(); fs.rmSync(kc, { force: true });
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(agentData, { recursive: true, force: true });
fs.rmSync(proj, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
