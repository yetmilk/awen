import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 真实路径端到端：待办智能排期（12-21 电脑 C + 手机 C）。本机起一个 relay + 一个真的电脑端（agent/src/main.ts，用本机的 Claude Code 跑真模型），
// 不 mock Awen：
// 1. 用户在聊天里丢一段会议纪要 → 真的 Awen 记成待办、排期（谁来干 / 日子 / 理由），聊天里出待办卡片；
// 2. 用户让她过一会儿叫醒自己 → 她用 set_wake 挂上，到点系统真的叫醒她跑一轮（不是用户的话）；
// 3. 网页上勾掉一条前置 → 攒一会儿叫醒她（有变化），她看要不要重排；
// 4. 待办上点“和 Awen 聊这条” → 她的回复跟着这条待办，待办上记下聊过。
// 用法（仓库根目录，要本机登录过 Claude Code、agent / relay 装过依赖）：node relay/test/e2e-todoplan-real.mjs relay
// 结果：out/todoplan-real.json（每一步的证据）。花真模型的钱，一次大约 4~6 轮 Awen。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-todoplan-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-todoplan-agent-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-todoplan', AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '1000', TODO_EVENT_DELAY_MS: '3000' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 真的电脑端：独立的数据目录和电脑 id，不碰本机正在跑的那个
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-todoplan', machineName: 'E2E 待办', dataDir: path.join(agentData, 'data'), projects: [] }, null, 2));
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
const todos = () => [...wmsgs].reverse().find((m) => m.t === 'todos' || (m.t === 'state' && m.todos))?.todos ?? [];
const meta = () => { const m = [...wmsgs].reverse().find((x) => (x.t === 'todos' && x.meta) || (x.t === 'state' && x.todoMeta)); return m?.meta ?? m?.todoMeta ?? {}; };
const supMsgs = () => wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
// Awen 一轮结束：聊天里多一条 sup_round
const allEv = () => wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const rounds = () => allEv().filter((e) => e.kind === 'sup_round').length;
const waitRound = async (n0, what, ms = 300_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (rounds() > n0) return true; await sleep(1000); }
  check(false, what + '：等不到 Awen 这一轮跑完', log.slice(-1500));
  return false;
};
const tzNow = () => new Date(Date.now() + 8 * 3600_000);
const ymd = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

try {
  // 电脑连上
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(3000);

  // 1. 丢一段会议纪要
  let n0 = rounds();
  wsend({ t: 'sup_send', text: '周一例会记一下待办，帮我排一下：小林明天中午前交 App 3.2 的测试报告；发版范围我周三前定，要等小林的报告；官网首页文案可以让 AI 先出一版；季度复盘提纲我今天自己弄。' });
  await waitRound(n0, '会议纪要');
  await sleep(1500);
  const t1 = todos();
  evidence.step1 = { todos: t1.map((x) => ({ id: x.id, title: x.title, lane: x.lane, who: x.who, after: x.after, plan: x.plan, chatSeq: x.chatSeq, at: x.at })), meta: meta(), cards: supMsgs().filter((e) => e.todoCards?.length).map((e) => ({ title: e.title, todoCards: e.todoCards })) };
  check(t1.length >= 3, `Awen 记下了待办（${t1.length} 条）`, JSON.stringify(evidence.step1.todos));
  check(t1.some((x) => x.lane), 'Awen 标了谁来干', JSON.stringify(t1.map((x) => x.lane)));
  check(t1.filter((x) => x.plan?.day).length >= 2, 'Awen 排了日子（plan_todos / add_todo 的 day）', JSON.stringify(t1.map((x) => x.plan)));
  check(t1.some((x) => x.plan?.why), '排期带理由');
  check(t1.every((x) => x.chatSeq > 0), '每条都记着来源那条聊天');
  check(evidence.step1.cards.length > 0, '聊天里出了待办卡片（post_message 的 todos）', JSON.stringify(supMsgs().slice(-2)));
  const pre = t1.find((x) => /测试报告/.test(x.title));
  const dep = t1.find((x) => /发版范围/.test(x.title));
  check(!!pre && !!dep && (dep.after ?? []).includes(pre.id), '“定发版范围”的前置是“小林交测试报告”', JSON.stringify([pre, dep]));

  // 2. 让她过一会儿叫醒自己
  const at = new Date(tzNow().getTime() + 3 * 60_000);
  const hhmm = `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
  n0 = rounds();
  wsend({ t: 'sup_send', text: `${hhmm} 叫醒你自己一次，看看待办里有没有要调的（就今天这一次，不用回复我）` });
  await waitRound(n0, '挂定时');
  await sleep(1500);
  const wk = meta().wakes ?? [];
  evidence.step2 = { wakes: wk };
  check(wk.some((w) => w.at && Math.abs(w.at - (Date.parse(`${ymd(at)}T${hhmm}:00+08:00`))) < 60_000), `Awen 用 set_wake 挂了 ${hhmm} 的叫醒`, JSON.stringify(wk));
  const wakeAt = Date.parse(`${ymd(at)}T${hhmm}:00+08:00`);
  n0 = rounds();
  const u0 = wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'user').length;
  while (Date.now() < wakeAt + 1500) await sleep(1000);
  await waitRound(n0, '到点叫醒');
  const wakeLine = log.split('\n').filter((l) => /开始一轮（user）/.test(l)).at(-1);
  evidence.step2.round = wakeLine;
  check(rounds() > n0, '到点：系统叫醒 Awen 跑了一轮');
  check(wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'user').length === u0, '这一轮不是用户发消息叫起来的（聊天里没有新的用户消息）');
  const wf = JSON.parse(fs.readFileSync(path.join(data, 'todowakes', fs.readdirSync(path.join(data, 'todowakes'))[0]), 'utf8'));
  evidence.step2.after = wf;
  check(!wf.due.length, '这次叫醒处理掉了（没有挂着没看的）', JSON.stringify(wf));

  // 3. 勾掉前置 → 有变化 → 叫醒
  if (pre) {
    const last0 = meta().last?.at ?? 0;
    n0 = rounds();
    wsend({ t: 'todo', op: 'done', id: pre.id, done: true, reqId: 'd1' });
    await waitRound(n0, '前置做完');
    await sleep(1500);
    evidence.step3 = { meta: meta(), dep: todos().find((x) => x.id === dep?.id) };
    check(rounds() > n0, '勾掉“小林交测试报告”：系统叫醒 Awen（有变化）');
    console.log('  （她这次', (meta().last?.at ?? 0) > last0 ? `重排了：${JSON.stringify(meta().last?.changes)}` : '看过了，没调排期', '）');
  }

  // 4. 和 Awen 聊这条
  if (dep) {
    n0 = rounds();
    const m0 = supMsgs().length;
    wsend({ t: 'sup_send', text: '这条你觉得怎么推进比较好？', todo: dep.id });
    await waitRound(n0, '聊这条');
    await sleep(1500);
    const reply = supMsgs().slice(m0);
    evidence.step4 = { reply: reply.map((e) => ({ title: e.title, detail: e.detail, todoCards: e.todoCards })), todo: todos().find((x) => x.id === dep.id) };
    check(reply.length > 0, 'Awen 回了这条待办怎么推进', JSON.stringify(evidence.step4));
    check((evidence.step4.todo?.talkSeqs ?? []).length > 0, '待办上记下聊过（能跳回去）');
  }
} catch (err) { bad++; console.log('✘', err.stack ?? err.message); }
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/todoplan-real.json', JSON.stringify(evidence, null, 2));
fs.writeFileSync('out/todoplan-real-relay.log', log);
console.log(`\n${ok} 通过，${bad} 失败（证据 out/todoplan-real.json）`);
agent.kill(); relay.kill();
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(agentData, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
