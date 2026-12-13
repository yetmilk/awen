// 端到端：真 relay + 假 agent / 假网页（不跑模型）。自动推进不设轮数上限（见 relay/src/autocontinue.ts）：
// 1. 工人结果触发的自动轮连跑 15 轮：不暂停、不出“回我一句就继续”
// 2. 负责 AI 说“这一轮系统没给我派活的工具，回我一句继续”：被拦下（不发给用户），这一轮结束后系统自动再开一轮；派了活就不再开
// 3. 一轮派活到每轮上限：这一轮结束后自动再开一轮接着派
// 4. 一直说“回我一句继续”不干活：自动再开到上限后告诉用户原因，不再开
// 5. 原地打转（现状、工人、成品都没变）：先在下一轮输入里让负责 AI 换办法，再不行在事项聊天里告诉用户原因
// 6. 旧数据里因轮数上限暂停的事项：relay 重启时解除，负责 AI 接着做
// 用法（在仓库根目录）：node relay/test/e2e-autocontinue.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', LEAD_SPIN_ROUNDS: '3', LEAD_MORE_MAX: '2',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

let relay, log = '';
async function startRelay() {
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
  throw new Error('relay 没起来\n' + log.slice(-2000));
}
async function stopRelay() {
  const p = relay;
  if (process.platform === 'win32' && p.pid) await new Promise((r) => spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' }).on('exit', r));
  else p.kill();
  await sleep(500);
}

let agent, client;
const opened = (ws, what) => new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error(what + ' 连不上\n' + log.slice(-2000))); setTimeout(() => j(new Error(what + ' 连接超时\n' + log.slice(-2000))), 10000); });
const agentMsgs = [];
const replies = new Map();
const cmsgs = [];
async function connect() {
  agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  agent.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await opened(agent, 'agent');
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help'] }));
  agent.send(JSON.stringify({ t: 'synced' })); // 补发完了（新版 agent 会发）：relay 马上接着开排着的轮次
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
  await opened(client, 'client');
  await sleep(200);
}
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const none = async (pred, ms = 800) => { await sleep(ms); return !agentMsgs.some(pred); };
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const taskNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
const chatOf = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'lead_msg' || e.kind === 'notice').map((e) => e.text);
const leadRun = (T, what, trigger) => waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T && (!trigger || m.trigger === trigger), what);

/** 开一个事项，负责 AI 第一轮开一个工人 */
async function openTask(title) {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const T = c.data?.task?.id ?? c.task?.id;
  const run = await leadRun(T, `${title} 第一轮`);
  const cw = await call(run.roundId, 'create_worker', { project: 'proj', text: '干活' });
  const W = cw.data.sessionId;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  done(run.roundId);
  return { T, W };
}
const workerTurn = (W) => {
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } }));
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } }));
};
const REAL = '均衡内容已合并推送 origin/main。剩下合并后全量测试和改前/改后录屏，这一轮系统没给我派活的工具，回我一句“继续”我再派工人去做。';

try {
  await startRelay();
  await connect();

  // ---------- 1. 自动轮没有上限 ----------
  const { T: A, W: WA } = await openTask('做新敌人');
  let ran = 0;
  for (let i = 0; i < 15; i++) {
    workerTurn(WA);
    const run = await leadRun(A, `自动第 ${i + 1} 轮`, 'worker');
    if (i === 0) check(!/还剩 \d+ 轮/.test(run.prompt) && /没有轮数上限/.test(run.prompt) && /不要说“这一轮没有派活的工具”/.test(run.prompt), '自动轮输入里不再写“还剩几轮”，写明工具齐全、没有上限');
    await call(run.roundId, 'update_status', { text: `第 ${i + 1} 步做完了` }); // 有进展，不算打转
    done(run.roundId);
    ran++;
  }
  await sleep(300);
  const ta = taskNow(A);
  check(ran === 15 && !ta?.leadHold, '工人结果触发的自动轮连跑 15 轮：没有暂停', JSON.stringify(ta?.leadHold));
  check(!chatOf().some((t) => /回我一句就继续|自动推进先暂停/.test(t)), '事项里没有“暂停了，回一句就继续”');
  check(ta?.board?.on !== 'user', '看板不是“等你”', JSON.stringify(ta?.board));

  // ---------- 2. “这一轮没派活工具，回我一句继续”：拦下 + 自动再开一轮 ----------
  workerTurn(WA);
  let run = await leadRun(A, '自动轮（要说没工具）', 'worker');
  const s1 = await call(run.roundId, 'say', { text: REAL });
  check(!s1.ok && /每一轮都有/.test(s1.error ?? ''), '说“没派活工具，回我一句继续”：被拦下，告诉它工具都在', s1.error);
  done(run.roundId);
  await sleep(200);
  check(!chatOf().some((t) => t.includes('系统没给我派活的工具')), '这句话没有发到事项聊天里');
  check(!taskNow(A)?.awaiting, '也没有挂成“等你回答”');
  run = await leadRun(A, '系统自动再开的一轮', 'stall');
  check(/系统自动接着开的一轮（第 1 次）/.test(run.prompt) && /工具每一轮都齐/.test(run.prompt), '系统自动再开一轮，输入里说明了原因', run.prompt.slice(-600));
  const sw = await call(run.roundId, 'send_to_worker', { sessionId: WA, text: '跑全量测试并录屏' });
  check(sw.ok, '这一轮派了活', sw.error);
  done(run.roundId);
  check(await none((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'stall'), '派了活：不再自动开');
  // 同一轮里被拦下后接着派了活：也不用再开
  workerTurn(WA);
  run = await leadRun(A, '自动轮（拦下后接着派活）', 'worker');
  await call(run.roundId, 'say', { text: '这一轮没有派活的工具' });
  await call(run.roundId, 'send_to_worker', { sessionId: WA, text: '接着做' });
  done(run.roundId);
  check(await none((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'stall'), '被拦下后这一轮就派了活：不再自动开');

  // 真要用户亲自动手的“弄好了回我一句继续”不拦
  workerTurn(WA);
  run = await leadRun(A, '自动轮（要用户登录）', 'worker');
  const s2 = await call(run.roundId, 'say', { text: '需要你在手机上登录 App Store 账号，登录好了回我一句继续', awaitUser: true });
  check(s2.ok, '要用户登录的“回我一句继续”照常发', s2.error);
  done(run.roundId);
  await sleep(300);
  check(!!taskNow(A)?.awaiting, '挂成等你回答（真要用户动手）');

  // ---------- 3. 派活到每轮上限：自动再开一轮 ----------
  const { T: B, W: WB } = await openTask('做新地图');
  workerTurn(WB);
  run = await leadRun(B, 'B 自动轮', 'worker');
  for (let i = 0; i < 4; i++) await call(run.roundId, 'send_to_worker', { sessionId: WB, text: `第 ${i + 1} 件` });
  const cap = await call(run.roundId, 'send_to_worker', { sessionId: WB, text: '第 5 件' });
  check(!cap.ok && /自动再开一轮/.test(cap.error ?? ''), '第 5 条被拒，告诉它系统会自动再开一轮', cap.error);
  done(run.roundId);
  run = await leadRun(B, '到上限后自动再开的一轮', 'stall');
  check(/每轮的上限/.test(run.prompt), '自动再开一轮，输入里说明是上一轮派活到了上限');
  done(run.roundId);

  // ---------- 4. 一直“回我一句继续”不干活：再开到上限后告诉用户 ----------
  const { T: C, W: WC } = await openTask('修登录');
  workerTurn(WC);
  run = await leadRun(C, 'C 自动轮', 'worker');
  for (let i = 0; i <= 2; i++) {
    await call(run.roundId, 'say', { text: '回我一句继续我再派工人' });
    done(run.roundId);
    if (i < 2) run = await leadRun(C, `C 自动再开第 ${i + 1} 轮`, 'stall');
  }
  check(await none((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === C), `自动再开 2 轮后不再开`);
  check(chatOf().some((t) => /连续 2 轮说没有派活的工具/.test(t) && /不是要你确认的事/.test(t)), '事项聊天里告诉用户原因（不要用户回“继续”）');

  // ---------- 5. 原地打转 ----------
  const { T: D, W: WD } = await openTask('修存档');
  const spinRound = async (i) => {
    workerTurn(WD);
    const r = await leadRun(D, `D 第 ${i} 轮`, 'worker');
    await call(r.roundId, 'update_status', { text: '还在查存档为什么丢' });
    done(r.roundId);
    return r;
  };
  for (let i = 1; i <= 3; i++) await spinRound(i);
  const r4 = await spinRound(4);
  check(/系统发现你在原地打转：最近 3 轮/.test(r4.prompt) && /换个办法/.test(r4.prompt), '连续 3 轮没进展：下一轮输入里让负责 AI 换办法', r4.prompt.slice(-800));
  check(!chatOf().some((t) => /像在原地打转/.test(t)), '这时还没打扰用户');
  for (let i = 5; i <= 6; i++) await spinRound(i);
  await sleep(300);
  check(chatOf().some((t) => /连续 6 轮自动推进，现状、工人、成品都没变，像在原地打转/.test(t) && /不用回“继续”/.test(t)), '连续 6 轮：事项聊天里告诉用户原因');
  check(!taskNow(D)?.leadHold && taskNow(D)?.board?.on !== 'user', '打转也不暂停、不变成“等你”');

  // ---------- 6. 旧数据里因轮数上限暂停的事项：重启时解除 ----------
  client.close();
  agent.close();
  await stopRelay();
  const tdir = path.join(data, 'tasks');
  for (const f of fs.readdirSync(tdir).filter((x) => x.endsWith('.json'))) {
    const l = JSON.parse(fs.readFileSync(path.join(tdir, f), 'utf8'));
    for (const t of l) if (t.id === B) Object.assign(t, { leadHold: { since: Date.now(), reason: '这一小时自动跑了 12 轮', kind: 'rounds' }, holdContinues: [{ at: Date.now(), fp: 'x' }] });
    fs.writeFileSync(path.join(tdir, f), JSON.stringify(l));
  }
  agentMsgs.length = 0;
  cmsgs.length = 0;
  await startRelay();
  await connect();
  run = await leadRun(B, '重启后解除暂停、接着做', 'stall');
  check(/已经取消“每小时自动推进轮数上限”/.test(run.prompt), '负责 AI 输入里说明上限已取消、接着做');
  done(run.roundId);
  await sleep(300);
  const tb = fs.readdirSync(tdir).filter((x) => x.endsWith('.json')).flatMap((x) => JSON.parse(fs.readFileSync(path.join(tdir, x), 'utf8'))).find((t) => t.id === B); // 存盘的数据
  check(!!tb && !tb.leadHold && !tb.holdContinues, '旧的 leadHold / holdContinues 清掉了', JSON.stringify(tb?.leadHold));
} catch (err) {
  bad++;
  console.log('✘ 出错', err.message);
} finally {
  client?.close();
  agent?.close();
  await stopRelay();
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
