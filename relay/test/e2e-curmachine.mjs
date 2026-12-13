// 端到端：当前电脑 + 资源（由系统自动管理）（真 relay + 两台假电脑端 / 假网页，不跑模型）。
// - 网页切当前电脑 → 新事项记在这台电脑上；负责 AI 开工人按名字对应到这台电脑上的项目，没有就报错（不偷偷换电脑），用户明确指定 machine 才换
// - 秘书 switch_machine 切换；create_task 在当前电脑离线 / 没有项目时拒绝
// - 不限工人 / Unity 个数；只有内存真的快耗尽（低于兜底线）才排队，内存回来自动开始
// 用法（在仓库根目录）：node relay/test/e2e-curmachine.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const GB = 1024 ** 3;
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'done_mark', 'mem'];

// 假电脑端：收到的消息记在一起（带上是哪台），sup_call 要从收到 sup_run 的那台发
const msgs = [];
const replies = new Map();
const agents = {};
async function connect(id, name, projects) {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push({ ...m, _on: id });
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects, running: [], features: FEATURES }));
  agents[id] = a;
  await sleep(150);
  return a;
}
await connect('mac', '家里Mac', [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }, { id: 'p2', name: 'game', path: '/tmp/game', isGit: true }]);
await connect('pc', '台式机', [{ id: 'q1', name: 'proj', path: 'D:/proj', isGit: true }]);
await connect('old', '旧笔记本', [{ id: 'r1', name: 'proj', path: '/tmp/x', isGit: true }]);
agents.old.close(); // 离线的电脑
await sleep(150);

let rq = 0;
const call = (run, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agents[run._on].send(JSON.stringify({ t: 'sup_call', reqId, roundId: run.roundId, tool, args })); });
const done = (run) => agents[run._on].send(JSON.stringify({ t: 'sup_done', roundId: run.roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const none = async (pred, ms = 600) => { await sleep(ms); return !msgs.some(pred); };
const idle = (on, sid) => {
  agents[on].send(JSON.stringify({ t: 'event', sessionId: sid, event: { kind: 'status', state: 'running' } }));
  agents[on].send(JSON.stringify({ t: 'event', sessionId: sid, event: { kind: 'status', state: 'idle' } }));
};

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const lastSup = () => [...cmsgs].reverse().find((m) => m.t === 'supervisor' || (m.t === 'state' && m.supervisor))?.supervisor;

try {
  // ---------- 1. 网页切当前电脑 ----------
  check(!!lastSup()?.currentMachineId, '默认有当前电脑', JSON.stringify(lastSup()));
  csend({ t: 'set_current_machine', machineId: 'pc' });
  await sleep(200);
  check(lastSup()?.currentMachineId === 'pc', '网页切到台式机', JSON.stringify(lastSup()));

  // ---------- 2. 新事项记在当前电脑，负责 AI 开工人按名字对应到这台电脑 ----------
  const ca = await creply({ t: 'task_create', title: '修登录', text: '把登录修好' });
  const A = ca.data?.task?.id;
  check(ca.data?.task?.machineId === 'pc', '事项记在台式机上', JSON.stringify(ca).slice(0, 300));
  let run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '负责 AI 第一轮');
  check(/本事项所在的电脑：「.*台式机.*」/.test(run.prompt), '负责 AI 输入里有所在电脑', run.prompt.slice(0, 1500));
  const w1 = await call(run, 'create_worker', { project: 'proj', text: '修登录' });
  check(w1.ok && w1.data.machine === '台式机', 'proj 对应到台式机上的那份', JSON.stringify(w1));
  await waitFor((m) => m.t === 'run' && m.sessionId === w1.data.sessionId && m._on === 'pc', '工人在台式机上开始');
  const w2 = await call(run, 'create_worker', { project: 'game', text: '改游戏' });
  check(!w2.ok && /台式机.*没有项目“game”/.test(w2.error) && /家里Mac/.test(w2.error) && /不要自己换到别的电脑/.test(w2.error), '台式机上没有 game：报错、不偷偷换电脑', w2.error);
  const w3 = await call(run, 'create_worker', { project: 'mac/p1', text: '别的电脑的 id' });
  check(w3.ok && w3.data.machine === '台式机', '写了别的电脑的项目 id：按项目名对应到本事项电脑上的那一份', JSON.stringify(w3));
  done(run);
  idle('pc', w1.data.sessionId);
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'worker', '工人结果轮');
  const w4 = await call(run, 'create_worker', { project: 'game', text: '改游戏', machine: '家里Mac' });
  check(w4.ok && w4.data.machine === '家里Mac', '用户明确指定电脑时可以临时换', JSON.stringify(w4));
  await waitFor((m) => m.t === 'run' && m.sessionId === w4.data.sessionId && m._on === 'mac', '工人在家里Mac上开始');
  done(run);

  // ---------- 3. 秘书切换电脑、开事项 ----------
  agents.mac.send(JSON.stringify({ t: 'mem', mem: { total: 16 * GB, avail: 0.3 * GB, at: Date.now() } }));
  csend({ t: 'sup_send', text: '现在用家里那台' });
  let sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮');
  check(/## 当前电脑：「.*台式机.*」/.test(sec.prompt), '秘书输入里有当前电脑', sec.prompt.slice(0, 800));
  const sw = await call(sec, 'switch_machine', { machine: '家里' });
  check(sw.ok && sw.data.machine === '家里Mac', 'switch_machine 按名字找到家里Mac', JSON.stringify(sw));
  await sleep(150);
  check(lastSup()?.currentMachineId === 'mac', '网页看到当前电脑变了');
  const t2 = await call(sec, 'create_task', { title: '改游戏', text: '改游戏', project: 'game' });
  check(t2.ok && t2.data.machine === '家里Mac', '在当前电脑开事项', JSON.stringify(t2));
  const B = t2.data.taskId;
  const t3 = await call(sec, 'create_task', { title: '旧电脑上的事', text: 'x', machine: '旧笔记本' });
  check(!t3.ok && /不在线/.test(t3.error) && /等「旧笔记本」上线，还是切换/.test(t3.error), '电脑离线：不开事项，让秘书问用户', t3.error);
  done(sec);
  csend({ t: 'sup_send', text: '在台式机上改游戏' });
  sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书第二轮');
  await call(sec, 'switch_machine', { machine: '台式机' });
  const t4 = await call(sec, 'create_task', { title: '台式机改游戏', text: 'x', project: 'game' });
  check(!t4.ok && /没有项目“game”/.test(t4.error) && /不要派到别的电脑/.test(t4.error), '当前电脑没有项目：不开事项、直接告诉用户', t4.error);
  const ap = await call(sec, 'add_project', { machine: '家里Mac', path: '/tmp/newproj' });
  check(!/已切到/.test(JSON.stringify(ap)) && lastSup()?.currentMachineId === 'pc', 'add_project 照旧（不会误切当前电脑）', JSON.stringify(ap));
  await call(sec, 'switch_machine', { machine: '家里Mac' });
  done(sec);

  // ---------- 4. 内存真的快耗尽：先排队，内存够了自动开始 ----------
  const mm = [...cmsgs].reverse().find((m) => m.t === 'machine' && m.machine.id === 'mac');
  check(mm?.machine.mem?.avail === 0.3 * GB, '网页看到内存', JSON.stringify(mm?.machine.mem));
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === B, '事项 B 负责 AI 第一轮');
  check(/可用内存 0\.3GB/.test(run.prompt) && /资源由系统自动管理/.test(run.prompt), '负责 AI 看到内存情况');
  const q1 = await call(run, 'create_worker', { project: 'game', text: '跑测试' });
  check(q1.ok && q1.data.queued === true && /可用内存只剩 0\.3GB（快耗尽了/.test(q1.data.note) && !/找用户|关掉别的/.test(q1.data.note.replace('也不用为这个找用户', '')), '内存快耗尽：工人排队', JSON.stringify(q1));
  await sleep(150);
  const mq = [...cmsgs].reverse().find((m) => m.t === 'machine' && m.machine.id === 'mac');
  check(mq?.machine.resQueued === 1, '网页看到 1 个工人排队等资源', JSON.stringify(mq?.machine));
  check(await none((m) => m.t === 'run' && m.sessionId === q1.data.sessionId), '排队时没发给电脑');
  const qs = [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === q1.data.sessionId)?.session;
  check(!!qs?.resWait && qs.queued?.length === 1, '网页看到在等资源', JSON.stringify(qs));
  agents.mac.send(JSON.stringify({ t: 'mem', mem: { total: 16 * GB, avail: 8 * GB, at: Date.now() } }));
  await waitFor((m) => m.t === 'run' && m.sessionId === q1.data.sessionId, '内存够了自动开始');
  done(run);

  // ---------- 5. 不限个数：以前 1GB 就排队、重活最多 2 个；现在剩 1.5GB、连开 3 个 Unity 工人都马上开始 ----------
  agents.mac.send(JSON.stringify({ t: 'mem', mem: { total: 16 * GB, avail: 1.5 * GB, at: Date.now() } }));
  await sleep(100);
  idle('mac', q1.data.sessionId);
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === B && m.trigger === 'worker', '事项 B 工人结果轮');
  const hs = [];
  for (const i of [1, 2]) {
    const h = await call(run, 'create_worker', { project: 'game', text: `打开 Unity 构建 ${i}`, heavy: true }); // heavy 是旧参数：忽略
    check(h.ok && !h.data.queued, `第 ${i} 个 Unity 工人马上开始`, JSON.stringify(h));
    await waitFor((m) => m.t === 'run' && m.sessionId === h.data.sessionId, `Unity 工人 ${i} 开始`);
    agents.mac.send(JSON.stringify({ t: 'event', sessionId: h.data.sessionId, event: { kind: 'status', state: 'running' } }));
    hs.push(h);
  }
  done(run);
  // 一轮最多开 2 个工人（和资源无关）：等第 1 个交结果的那一轮再开第 3 个，这时还有 2 个 Unity 工人在跑（以前上限 2 个就排队）
  idle('mac', q1.data.sessionId);
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === B, '事项 B 下一轮');
  const h3 = await call(run, 'create_worker', { project: 'game', text: '第三个 Unity', heavy: true });
  check(h3.ok && !h3.data.queued, '第 3 个也马上开始（没有个数上限）', JSON.stringify(h3));
  await waitFor((m) => m.t === 'run' && m.sessionId === h3.data.sessionId, 'Unity 工人 3 开始');
  done(run);
  const chat = cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
  check(chat.some((e) => e.kind === 'lead_msg' && e.system && /先排队/.test(e.text)), '事项聊天里记了“先排队”');
  const last = [...cmsgs].reverse().find((m) => m.t === 'machine' && m.machine.id === 'mac');
  check(last && last.machine.heavyRunning === undefined && last.machine.limits === undefined, '网页不再收到重活个数 / 上限', JSON.stringify(last?.machine));

  // ---------- 6. 没有可设的资源上限 ----------
  const ms = JSON.parse(fs.readFileSync(path.join(data, 'machines.json'), 'utf8'));
  check(ms.find((m) => m.id === 'mac')?.limits === undefined, '不再存资源上限');
} catch (err) {
  bad++;
  console.log('✘', err.message);
} finally {
  relay.kill();
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
