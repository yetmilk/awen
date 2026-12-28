// 端到端：电脑断线 / 重启打断和“你亲手停的”分得清（relay/src/restartcut.ts）的边角情况。
// - 断线期间其实做完了、连上才补发结果：按做完算，不再跑一遍；
// - 断线时点了停止，连回来电脑说它还在跑：让它停下，不恢复成运行中；
// - 被打断后你又说了话：连上就发，不暂停成“等你决定”；
// - Awen 一轮里能把被打断的全部接着启动（超过每轮转话上限也行）；你停的她启动不了；
// - Awen 挂带 resume_tasks 的卡片，点第一个按钮系统逐件启动；点别的按钮不启动。
// 真 relay + 假电脑端 / 假网页，不跑模型（真电脑端进程的在 e2e-restart-resume-real.mjs）。用法：node relay/test/e2e-restart-cut.mjs relay
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
const RELAY = path.resolve(process.argv[2] || 'relay');
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-cut-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_RESUME_RESTART_MS: '100', AUTO_RESUME_TICK_MS: '100', MACHINE_DROP_GRACE_MS: '200' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; relay.stdout.on('data', (d) => (log += d)); relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const until = async (f, what, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-2000)}`); };

const FEATURES = ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'ship', 'restart', 'self_update', 'restart_now', 'auto_resume', 'stage_transfer', 'inject_now'];
let rq = 0, boot = 1000;
async function machine({ running = [], replay = [], reboot = true } = {}) {
  const a = { msgs: [], runs: [], stops: [], replies: new Map() };
  a.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.send = (m) => a.ws.send(JSON.stringify(m));
  a.ev = (sessionId, event) => a.send({ t: 'event', sessionId, event });
  a.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return a.replies.get(m.reqId)?.(m);
    if (m.t === 'run') { a.runs.push(m); a.ev(m.sessionId, { kind: 'status', state: 'running' }); a.ev(m.sessionId, { kind: 'init', claudeSessionId: 'c-' + m.sessionId }); return; }
    if (m.t === 'stop') { a.stops.push(m.sessionId); a.ev(m.sessionId, { kind: 'status', state: 'stopped' }); return; }
    a.msgs.push(m);
    if (m.reqId && m.t !== 'sup_run') a.send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise((r) => (a.ws.onopen = r));
  if (reboot) boot++;
  a.send({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running, features: FEATURES, bootAt: boot });
  await sleep(300); // 补发前隔一会儿：没补发完不能先接着跑
  a.early = a.runs.length;
  for (const [sid, event] of replay) a.ev(sid, event);
  a.send({ t: 'synced' });
  a.call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; a.replies.set(reqId, r); a.send({ t: 'sup_call', reqId, roundId, tool, args }); });
  a.of = (sid) => a.runs.filter((m) => m.sessionId === sid);
  a.close = () => new Promise((r) => { a.ws.addEventListener('close', r); a.ws.close(); });
  return a;
}
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cm = []; client.onmessage = (e) => cm.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const ask = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); return until(() => cm.find((y) => y.t === 'reply' && y.reqId === reqId), '网页请求 ' + m.t); };
const sess = (sid) => cm.findLast((m) => m.t === 'session' && m.session?.id === sid)?.session;
const ok = (s) => console.log('✔', s);
let mac = await machine();
const start = async (title) => { const c = await ask({ t: 'task_create', title, text: title, projectId: 'mac/p1', machineId: 'mac' }); assert.ok(c.ok, c.error); const sid = c.data.task.sessionIds[0]; await until(() => sess(sid)?.state === 'running', title + ' 在跑'); return { sid, id: c.data.task.id }; };
const round = async (text) => { client.send(JSON.stringify({ t: 'sup_send', text })); return until(() => { const i = mac.msgs.findIndex((m) => m.t === 'sup_run' && m.trigger === 'user' && m.role === 'secretary'); return i >= 0 && mac.msgs.splice(i, 1)[0]; }, 'Awen 开一轮'); };
const drop = async (...ts) => { await mac.close(); await until(() => ts.every((t) => sess(t.sid)?.state !== 'running'), '标成被打断'); };

let bad = false;
try {
  const [a, b, c] = [await start('甲'), await start('乙'), await start('丙')];
  await drop(a, b, c);
  assert.deepEqual([a, b, c].map((t) => sess(t.sid).state), ['error', 'error', 'error']);
  mac = await machine({ replay: [[a.sid, { kind: 'report', status: 'done', text: '甲做完了' }], [a.sid, { kind: 'result', ok: true, summary: '甲做完了', durationMs: 1, turns: 1 }], [a.sid, { kind: 'status', state: 'idle' }]] });
  await until(() => mac.of(b.sid).length && mac.of(c.sid).length, '乙、丙接着做'); await sleep(500);
  assert.equal(mac.early, 0, '没补发完就先接着跑了'); assert.equal(mac.of(a.sid).length, 0); assert.equal(mac.of(b.sid).length, 1);
  assert.ok(!sess(a.sid).pending && !sess(a.sid).autoResume, JSON.stringify(sess(a.sid)));
  ok('断线期间其实做完了的：按做完算，不再跑一遍；其余的补发完才接着做，各一次');

  // 网断了，电脑那边一直在跑；这时点停止（乙）、丙不动
  await mac.close(); client.send(JSON.stringify({ t: 'stop', sessionId: b.sid }));
  await until(() => sess(b.sid).state === 'stopped' && sess(c.sid).state === 'error', '乙算你停的，丙算打断');
  mac = await machine({ running: [b.sid, c.sid], reboot: false });
  await until(() => sess(c.sid).state === 'running', '丙恢复成运行中'); await sleep(500);
  assert.deepEqual(mac.stops, [b.sid]); assert.equal(sess(b.sid).state, 'stopped'); assert.equal(mac.runs.length, 0);
  ok('断线时点了停止、连回来还在跑：让它停下，不恢复；没停的照常显示运行中，不重发');

  // 标成打断、等电脑回来时点停止
  await drop(c); client.send(JSON.stringify({ t: 'stop', sessionId: c.sid }));
  await until(() => sess(c.sid).state === 'stopped' && !sess(c.sid).pending, '丙停下');
  mac = await machine(); await sleep(700); assert.equal(mac.runs.length, 0);
  ok('等电脑回来时点了停止：电脑重启连上也不接着做');

  // 断线标成打断后暂停 / 关闭，电脑那边其实还在跑：连回来让它停；恢复事项能接着做
  const [p, q] = [await start('暂停的'), await start('关掉的')];
  await drop(p, q);
  assert.ok((await ask({ t: 'task_pause', taskId: p.id, pause: true })).ok); assert.ok((await ask({ t: 'task_status', taskId: q.id, status: 'closed' })).ok);
  mac = await machine({ running: [p.sid, q.sid], reboot: false }); await sleep(700);
  assert.deepEqual([...mac.stops].sort(), [p.sid, q.sid].sort()); assert.equal(mac.runs.length, 0); assert.notEqual(sess(p.sid).state, 'running');
  assert.ok((await ask({ t: 'task_pause', taskId: p.id, pause: false })).ok);
  await until(() => mac.of(p.sid).length === 1, '恢复事项后接着做'); assert.equal(mac.of(q.sid).length, 0);
  ok('等电脑回来时暂停 / 关闭：连回来还在跑就让它停；点恢复能接着做');

  // 打断时排着你说的话
  const d = await start('丁');
  client.send(JSON.stringify({ t: 'send', sessionId: d.sid, text: '顺便把标题改了' }));
  await until(() => sess(d.sid).queued?.length, '排上'); await drop(d);
  assert.ok(!sess(d.sid).queuePaused, '没暂停'); mac = await machine();
  await until(() => mac.of(d.sid).length, '连上就发'); await sleep(400);
  assert.equal(mac.of(d.sid).length, 1); assert.match(mac.of(d.sid)[0].text, /顺便把标题改了/);
  ok('打断时排着你说的话：连上就发，不暂停');

  // Awen 逐件启动：6 件（每轮转话上限是 4）。自动继续先取消掉其中一件
  const six = []; for (const n of [1, 2, 3, 4, 5, 6]) six.push(await start('事' + n));
  await drop(p, d, ...six);
  // 次数用完、没自动接上的样子：直接连着打断
  for (let i = 0; i < 2; i++) { mac = await machine(); await until(() => six.every((t) => mac.of(t.sid).length), '自动接上'); await drop(...six); }
  mac = await machine(); await sleep(600);
  assert.ok(six.every((t) => sess(t.sid).autoResume?.off === 'exhausted' && !mac.of(t.sid).length), '连着打断太多次，不再自动接');
  let r = await round('被打断的都接着做');
  for (const t of [...six, c]) {
    const seen = await mac.call(r.roundId, 'read_task', { taskId: t.id });
    const x = await mac.call(r.roundId, 'transfer_task', { taskId: t.id, action: 'start', request: 'go-' + t.id, seq: seen.data.execution.seq, text: '接着做', routing: 'continue' });
    assert.equal(x.data?.started, t !== c, JSON.stringify(x));
  }
  assert.ok(six.every((t) => mac.of(t.sid).length === 1)); assert.equal(mac.of(c.sid).length, 0);
  mac.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' });
  ok('自动接上的次数用完了：Awen 一轮里 6 件全部启动；你停的那件她启动不了');

  // 卡片
  for (let i = 0; i < 3; i++) { await drop(...six); mac = await machine(); await sleep(400); }
  assert.ok(six.every((t) => sess(t.sid).state === 'error'), '又停着');
  r = await round('挂个卡片');
  const card = { kind: 'act', title: '6 件被打断了，接着做吗', options: ['都接着做', '先停着'], resume_tasks: [...six, c].map((t) => t.id) };
  assert.equal((await mac.call(r.roundId, 'ask_user', { ...card, taskId: six[0].id })).ok, false, '挂在事项上的不收 resume_tasks');
  const k1 = await mac.call(r.roundId, 'ask_user', { ...card, id: 'k1' }); assert.ok(k1.ok, k1.error);
  const k2 = await mac.call(r.roundId, 'ask_user', { ...card, id: 'k2' }); assert.ok(k2.ok, k2.error);
  mac.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' });
  assert.ok((await ask({ t: 'uask', id: 'k1', act: 'choice', choice: '先停着' })).ok); await sleep(400); assert.equal(mac.runs.length, 0);
  assert.ok((await ask({ t: 'uask', id: 'k2', act: 'choice', choice: '都接着做' })).ok);
  await until(() => six.every((t) => mac.of(t.sid).length === 1), '6 件都启动'); await sleep(400);
  assert.equal(mac.runs.length, 6);
  const said = cm.filter((m) => m.t === 'events').flatMap((m) => m.events).find((e) => e.ask === 'k2').text;
  assert.match(said, /已处理 6 件/); assert.match(said, /没启动的 1 件：.*「丙」：是你亲手停的/);
  ok('Awen 挂的卡片：点“先停着”不动；点“都接着做”6 件全部启动，你停的那件写明没动');
} catch (err) { bad = true; console.log('✘', err.stack ?? err); }
client.close(); try { mac.ws.close(); } catch {}
relay.kill(); await new Promise((r) => (relay.exitCode !== null || relay.signalCode ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
