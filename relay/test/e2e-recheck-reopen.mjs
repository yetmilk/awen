// node relay/test/e2e-recheck-reopen.mjs relay — 关了的事项到点复查出问题：Awen 自己重新打开它、让执行会话接着修，并能放进「待你处理」（12-24“在等”不再摊给用户）。
// 真 relay，模拟电脑和网页；Awen 的判断由测试代替模型回答。复查没问题的不动它、聊天里也不说。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-recheck-'));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: process.argv[2] ?? 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '200', SECRETARY_RELAY_DELAY_MS: '50' } });
let log = '', rq = 0, failed = false;
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
const until = async (fn, what, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(30); } throw Error(`等不到 ${what}\n${log.slice(-1500)}`); };
const base = `http://127.0.0.1:${port}`;
try {
  await until(() => fetch(base + '/api/version').catch(() => 0), '启动');
  const msgs = [], replies = new Map();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  const asend = (m) => ws.send(JSON.stringify(m));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    msgs.push(m);
    if (m.reqId && m.t !== 'sup_run') asend({ t: 'reply', reqId: m.reqId, ok: true, data: m.t === 'git' ? { dirty: 0, ahead: 0, remote: 'origin' } : {} });
  };
  await new Promise((r) => (ws.onopen = r));
  asend({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, bootAt: 1000, running: [], projects: [{ id: 'p1', name: '订单系统', path: '/tmp/proj', isGit: true }],
    features: ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'lead', 'secretary', 'manager', 'ruledoc', 'readonly_query', 'quick_back', 'sec_handled'] });
  const take = (pred, what, ms) => until(() => { const i = msgs.findIndex(pred); return i >= 0 && msgs.splice(i, 1)[0]; }, what, ms);
  const call = (round, tool, args) => new Promise((r) => { const reqId = 'c' + ++rq; replies.set(reqId, r); asend({ t: 'sup_call', reqId, roundId: round.roundId, tool, args }); });
  const done = (round, text = '') => asend({ t: 'sup_done', roundId: round.roundId, ok: true, text });
  const chatRound = (what, ms) => take((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', what, ms);
  const manager = (what) => take((m) => m.t === 'sup_run' && m.trigger === 'manager', what);

  const login = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const seen = [];
  web.onmessage = (e) => seen.push(JSON.parse(e.data));
  await new Promise((r) => (web.onopen = r));
  const request = async (m) => { const reqId = 'w' + ++rq; web.send(JSON.stringify({ ...m, reqId })); const r = await until(() => seen.find((x) => x.t === 'reply' && x.reqId === reqId), m.t); assert.ok(r.ok, JSON.stringify(r)); return r.data; };
  const state = (id) => seen.findLast((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
  const chat = () => seen.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg').length;
  const turn = (sid, text) => { for (const event of [{ kind: 'status', state: 'running' }, { kind: 'report', status: 'done', goalDone: true, text }, { kind: 'status', state: 'idle' }]) asend({ t: 'event', sessionId: sid, event }); };
  const info = await request({ t: 'mem_get' });
  await request({ t: 'mem_set', layer: 'autonomy_preset', id: 'delegate', version: info.version });
  await request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：订单系统\n- 默认终点：只在本地\n' });

  // 做完、关掉，挂着一分钟后的复查
  const make = async (title) => {
    const { task } = await request({ t: 'task_create', title, text: title, projectId: 'mac/p1', machineId: 'mac' });
    const sid = task.sessionIds[0];
    await take((m) => m.t === 'run' && m.sessionId === sid, '开跑');
    turn(sid, '改好了');
    done(await manager('验收'), JSON.stringify({ action: 'done', reason: '核对过', tell: title + '，改好了', watch: { reason: '看一轮真实请求', baseline: '错误率 0.2%', delay_min: 1, check: '查一下错误率有没有升高' } }));
    await until(() => state(task.id)?.status === 'closed', '关单');
    const w = await until(async () => (await request({ t: 'wakes', op: 'list' })).wakes.find((x) => x.taskId === task.id), '挂上复查');
    assert.equal(w.kind, 'watch');
    return { id: task.id, sid };
  };

  // 两件一起挂上、一起到点（到点按分钟算，分开等要两分多钟）
  const good = await make('订单导出加缓存');
  const badOne = await make('下单接口换新网关');
  const n = chat();
  let r, prompt = '';
  const need = [good.id, badOne.id];
  while (need.some((id) => !prompt.includes(id))) {
    if (r) done(r);
    r = await chatRound('复查到点', 80_000);
    prompt += r.prompt;
  }
  assert.match(prompt, /事项复查：没问题就不用跟用户说。有问题，用 relay_to_task 把那件重新打开/, '叫醒她时写着出了问题怎么办');
  const y = await call(r, 'relay_to_task', { taskId: badOne.id, text: '复查发现错误率升到 3%，先查原因再修', intent: '复查发现错误率升高，接着修' });
  console.log('relay_to_task →', JSON.stringify(y));
  assert.ok(y.ok && y.data.delivered, '能重新打开并转给执行会话');
  await until(() => state(badOne.id)?.status !== 'closed', '重新打开');
  const run = await take((m) => m.t === 'run' && m.sessionId === badOne.sid, '执行会话接着跑');
  assert.match(run.text, /错误率升到 3%/);
  const a = await call(r, 'ask_user', { taskId: badOne.id, title: '新网关错误率升到 3%，先退回旧网关吗？', why: '退回会影响线上，要你定', text: '复查时发现下单接口错误率从 0.2% 升到 3%，执行 AI 在查原因。', options: ['先退回', '边修边看'], effects: ['下单马上恢复，新网关晚点再上', '修好前约 3% 的下单会失败'], recommend: '先退回' });
  console.log('ask_user →', JSON.stringify(a));
  assert.ok(a.ok, '能放进待你处理');
  done(r);
  await until(() => seen.some((m) => JSON.stringify(m).includes('先退回旧网关吗')), '网页收到这张卡');
  console.log('✔ 复查出问题：重新打开、执行会话接着修、放进待你处理');
  assert.equal(state(good.id).status, 'closed', '没问题的还是已完成');
  assert.equal(chat(), n, '复查这一路聊天里都不说');
  console.log('✔ 复查没问题的那件：不动、聊天里不说');
} catch (err) { failed = true; console.error('✘', err); }
relay.kill();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(failed ? 1 : 0);
