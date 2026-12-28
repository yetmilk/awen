// node relay/test/e2e-manager-spawn.mjs relay — #301 暴露的两处断档：
// 1) Awen 判断事项时能另开事项（决定里的 create_tasks，relay/src/managertasks.ts）：建好、关联、告诉你，交来的那件算办了；同标题不重开；建不成原样转给你。
// 2) 待你处理不连坐（relay/src/askdedup.ts）：点一张只清那一张；关原事项时跨事项 / 后续跟进的卡解绑留着，账上写真实原因。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const port = await new Promise(resolve => {
  const s = net.createServer();
  s.listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mgr-spawn-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AASK_USER_RETRY_MS: '100', AASK_OWN_RETRY_MS: '100', AASK_TICK_MS: '100', AWEN_TODO_TICK_MS: '200', AWEN_TODO_AGAIN_MS: '300', ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AWEN_PATROL_MS: '400', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '3500', AWEN_FOLLOW_TICK_MS: '200', AASK_FALLBACK_MS: '1500', AASK_FALLBACK_MIN_MS: '500', AWEN_PATROL_MS: '600000',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' },
});
let log = '', n = 0;
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
// 模拟电脑上的 git：shipBlocked 有值时 info 报主目录用不了（旧版电脑端）
let shipped = false, live = false, ships = 0, shipBlocked = '', agentChanged = true;
const commit = 'a'.repeat(40);
async function until(fn, name, attempts = 300) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(20);
  }
  throw Error('等不到' + name + '\n' + log.slice(-2000));
}
const host = '127.0.0.1:' + port;
async function connect(role, token) {
  const ws = new WebSocket('ws://' + host + '/ws?role=' + role + '&token=' + token);
  const msgs = [];
  const send = msg => ws.send(JSON.stringify(msg));
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (role !== 'agent' || !m.reqId || m.t === 'sup_reply') return;
    if (m.t === 'git') {
      if (m.op === 'ship') { shipped = true; ships++; }
      send({ t: 'reply', reqId: m.reqId, ok: true, data: m.op === 'info'
        ? { dirty: shipped ? 0 : 1, ahead: 0, remote: 'origin', ...(shipBlocked ? { shipBlocked } : {}) } : { commit } });
    } else if (m.t === 'verify_commit') {
      send({ t: 'reply', reqId: m.reqId, ok: true, data: { commit, exists: true, onMain: shipped, upstream: 'origin/main', deployed: live,
        ...(m.running ? { agentChanged } : {}) } });
    } else send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise(resolve => ws.onopen = resolve);
  const take = (t, match = () => true) => until(() => {
    const i = msgs.findIndex(m => m.t === t && match(m));
    return i >= 0 && msgs.splice(i, 1)[0];
  }, t);
  return { ws, msgs, send, take, async request(msg) {
    const reqId = 'r' + ++n;
    send({ ...msg, reqId });
    const r = await take(role === 'agent' ? 'sup_reply' : 'reply', m => m.reqId === reqId);
    assert.ok(r.ok, JSON.stringify(r));
    return r.data;
  } };
}


try {
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
  const features = ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help',
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart', 'inject_now'];
  const agent = await connect('agent', 'agtok-123456');
  agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }], features,
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 } });
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const askRun = () => agent.take('sup_run', m => m.trigger === 'manager' && /跑到一半/.test(JSON.parse(m.prompt).why ?? ''));
  const uasks = () => web.msgs.findLast(m => m.t === 'uasks')?.asks ?? [];
  const taskList = () => web.msgs.findLast(m => m.t === 'tasks')?.tasks ?? [];
  const notices = sid => web.msgs.filter(m => m.t === 'event' && m.sessionId === sid && m.event?.kind === 'notice').map(m => m.event.text)
    .concat(web.msgs.filter(m => m.t === 'events' && m.sessionId === sid).flatMap(m => m.events ?? []).filter(e => e.kind === 'notice').map(e => e.text));
  const supMsgs = () => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events ?? []).filter(e => e.kind === 'sup_msg');
  const dataText = () => fs.readdirSync(data, { recursive: true }).filter(f => f.endsWith('.json')).map(f => { try { return fs.readFileSync(path.join(data, f), 'utf8'); } catch { return ''; } }).join('\n');
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });

  const { task } = await web.request({ t: 'task_create', title: '星岛篝火', text: '做篝火场景，做完上线', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'report', status: 'done', text: '场景做好了' });
  ev(sid, { kind: 'status', state: 'idle' });
  answer(await agent.take('sup_run', m => m.trigger === 'manager'), { action: 'none', reason: '等它接着做' });
  await sleep(300);

  // 1) 执行 AI 交来“用户要另开一个事项”：她的决定带 create_tasks，系统照现有建单建好、关联、告诉你，交来的这件算办了
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'awen_ask', id: 'new-1', ask: 'decision', title: '用户要另开一个事项：给篝火补音效', text: '用户在事项里说音效另开一个事项做' });
  answer(await askRun(), { action: 'none', reason: '用户说另开', create_tasks: [{ title: '给篝火补音效', text: '给星岛篝火场景补环境音效', start: true }] });
  const child = await until(() => taskList().find(t => t.title === '给篝火补音效'), '另开的事项');
  await agent.take('run', m => m.sessionId === child.sessionIds[0] && /给星岛篝火场景补环境音效[\s\S]*「星岛篝火」另开的/.test(JSON.stringify(m)));
  assert.deepEqual(child.related, [task.id]);
  assert.ok(taskList().find(t => t.id === task.id).related.includes(child.id), '原事项关联上新事项');
  await until(() => supMsgs().some(e => /另开了事项「给篝火补音效」/.test(e.text) && e.taskCards?.includes(child.id)), '聊天里告诉你（带事项卡片）');
  await until(() => agent.msgs.some(m => m.sessionId === sid && /已另开事项：#\d+「给篝火补音效」/.test(JSON.stringify(m))) || notices(sid).some(t => /已另开事项/.test(t)), '告诉执行 AI');
  await sleep(1800); // 超过兜底时间
  assert.ok(!uasks().some(a => a.id === 'new-1'), '办了的不兜底转进待你处理');
  assert.match(dataText(), /另开了事项 #\d+「给篝火补音效」/, '原事项记了账');
  console.log('✔ Awen 的决定带 create_tasks：建好新事项、关联原事项、聊天里告诉你、执行 AI 知道，交来的这件不再转给你');

  // 2) 同一件又交来一次：同标题已经开着，不重开，指回那个
  const before = taskList().length;
  ev(sid, { kind: 'awen_ask', id: 'new-2', ask: 'decision', title: '用户要另开一个事项：给篝火补音效' });
  answer(await askRun(), { action: 'none', create_tasks: [{ title: '给「篝火」补音效', text: '同一件' }] });
  await until(() => agent.msgs.some(m => m.sessionId === sid && /new-2|已另开事项：#\d+「给篝火补音效」/.test(JSON.stringify(m)) && /补音效/.test(JSON.stringify(m))), '指回已有的');
  await sleep(1800);
  assert.equal(taskList().length, before, '不重复建单');
  assert.ok(!uasks().some(a => a.id === 'new-2'));
  assert.match(dataText(), /已经有事项了/);
  console.log('✔ 同一件再交来：同标题开着的不重开，指回已有事项');

  // 3) 建不成（项目不存在）也没挂卡：原样转给你，不压着
  ev(sid, { kind: 'awen_ask', id: 'new-3', ask: 'decision', title: '用户要在别的项目另开' });
  answer(await askRun(), { action: 'none', create_tasks: [{ title: '在别处做', text: 'x', project: '不存在的项目' }] });
  for (let i = 0; i < 2; i++) answer(await askRun(), { action: 'none', create_tasks: [{ title: '在别处做', text: 'x', project: '不存在的项目' }] }); // 再叫了她两次
  assert.equal((await until(() => uasks().find(a => a.id === 'new-3'), '建不成转给你')).by, 'direct');
  console.log('✔ 要另开但没建成、她也没挂卡：原样转给你');

  // 4) 同一会话两张 Awen 挂的卡 + 一张授权码：点其中一张只清那一张
  ev(sid, { kind: 'awen_ask', id: 'p-1', ask: 'decision', title: '要不要先灰度', options: ['要', '不要'] });
  answer(await askRun(), { action: 'none', user_ask: { from: 'p-1', kind: 'decision', title: '#1 要不要先灰度', options: ['要', '不要'] } });
  ev(sid, { kind: 'awen_ask', id: 'p-2', ask: 'act', title: '上线后看一眼篝火', options: ['看过了'] });
  answer(await askRun(), { action: 'none', user_ask: { from: 'p-2', kind: 'act', title: '#1 上线后看一眼篝火', options: ['看过了'] } });
  ev(sid, { kind: 'user_ask', id: 'code-1', ask: 'auth', title: '打开授权页', url: 'https://b.example/auth', code: 'AB12', expiresInSec: 420 });
  await until(() => ['p-1', 'p-2', 'code-1'].every(id => uasks().some(a => a.id === id)), '三张都挂上');
  await web.request({ t: 'uask', id: 'p-1', act: 'choice', choice: '不要', sid });
  await until(() => !uasks().some(a => a.id === 'p-1'), '点的那张清掉');
  await sleep(300);
  assert.ok(uasks().some(a => a.id === 'p-2'), '同一会话别的卡留着');
  assert.ok(uasks().some(a => a.id === 'new-3'), '原样转的那张也留着');
  assert.doesNotMatch(dataText(), /用户在事项里回了，撤掉待你处理/);
  console.log('✔ 点待你处理里的一张：只清那一张，同一会话别的卡不连坐');

  // 5) 关掉原事项：Awen 挂的 / 原样转的没时效的留着、解绑成交给 Awen；授权码跟着撤；账上不写“用户在事项里回了”
  await web.request({ t: 'task_status', taskId: task.id, status: 'closed' });
  await until(() => !uasks().some(a => a.id === 'code-1'), '授权码撤掉');
  await sleep(1200); // 过几次到点检查，解绑的不被拿掉
  const kept = uasks().filter(a => a.taskId === task.id);
  assert.deepEqual(kept.map(a => a.id).sort(), ['new-3@' + task.id, 'p-2@' + task.id].sort());
  assert.ok(kept.every(a => a.sessionId === '' && /原事项「星岛篝火」已关闭/.test(a.text)));
  const text = dataText();
  assert.doesNotMatch(text, /用户在事项里回了/);
  assert.match(text, /事项关了，待你处理留着（改成交给 Awen）：#1 上线后看一眼篝火/);
  assert.match(text, /事项关了，撤掉待你处理：打开授权页/);
  // 点留下的那张：交给 Awen（聊天），带上来历
  await web.request({ t: 'uask', id: 'p-2@' + task.id, act: 'choice', choice: '看过了', sid: '' });
  await until(() => agent.msgs.some(m => m.t === 'sup_run' && m.role === 'secretary' && /上线后看一眼篝火.*看过了.*已关闭的事项.*星岛篝火/.test(m.prompt)), '点了交给 Awen');
  assert.ok(taskList().find(t => t.id === child.id).status !== 'closed', '另开的事项不受影响');
  console.log('✔ 关原事项：跨事项 / 后续跟进的卡解绑留着（点了交给 Awen），有时效的撤掉，账上写清真实原因');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // relay 退出前还在写，多试几次，不然会盖住真正的结果
}
