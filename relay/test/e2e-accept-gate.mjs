// node relay/test/e2e-accept-gate.mjs relay — 等你验收（2026-12-17，#247 修剑技那次）：
// 你的规矩写了验收要看视频：到终点不自己收尾，在“待你处理”里挂一件（附视频和【验收通过】，12-19 起不再往 Awen 聊天里同步发）；你点了 / 回了才关，说要改就接着改。
// 真 relay，模拟电脑和网页；Awen 的判断由测试代替模型回答。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-accept-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '500',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' },
});
let log = '', n = 0;
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
// 模拟电脑上的 git：shipBlocked 有值时 info 报主目录用不了（旧版电脑端）
let shipped = false, live = false, ships = 0, shipBlocked = '', agentChanged = false;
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
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart'];
  let agent = await connect('agent', 'agtok-123456');
  const hello = (bootAt, c) => agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }], features,
    version: { commit: c, originMain: c, fetchedAt: Date.now(), behind: 0, ahead: 0 } });
  hello(1000, 'd'.repeat(40));
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  const state = id => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const turn = (sid, event) => { ev(sid, { kind: 'status', state: 'running' }); ev(sid, event); ev(sid, { kind: 'status', state: 'idle' }); };
  const sup = () => agent.take('sup_run', m => m.trigger === 'manager');
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const notices = async sid => ((await web.request({ t: 'history', sessionId: sid })).events ?? []).filter(e => e.kind === 'notice').map(e => e.text);
  const pendingOf = sid => web.msgs.filter(m => m.t === 'session' && m.session.id === sid).at(-1)?.session.pending;
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n- 这个项目以后所有修复和功能的验收，都要录实机视频给用户看效果（12-17）\n' });
  const VIDEO = '.uloop/outputs/Videos/剑技尸体修复_前后对比.mp4';

  // 1. 上线核验通过，但执行 AI 没交视频：不收尾，先让它补交
  const { task: t1 } = await web.request({ t: 'task_create', title: '修剑技杀死敌人后还继续释放', text: '修一下剑技杀死敌人后还继续释放，修完上线', projectId: 'mac/p', machineId: 'mac' });
  const s1 = t1.sessionIds[0];
  await agent.take('run', m => m.sessionId === s1);
  shipped = live = true;
  turn(s1, { kind: 'report', status: 'done', goalDone: true, text: '已部署', tests:'测试通过', commit });
  const reviews1 = await sup();
  assert.deepEqual(JSON.parse(reviews1.prompt).evidence.commits,[commit]);
  answer(reviews1, {action:'done',reason:'已核对上线'});
  const ask = await agent.take('run', m => m.sessionId === s1 && /实机视频/.test(m.text));
  assert.equal(ask.source, 'secretary');
  await sleep(200);
  assert.notEqual(state(t1.id).status, 'closed', '没交视频就不收尾');
  assert.match(state(t1.id).statusText, /补交验收视频/);
  console.log('✔ 要看视频验收、执行 AI 没交：先让它补交，不收尾');

  // 2. 交了视频：停下等你验收——事项里挂问题、Awen 聊天里提醒并附视频和【验收通过】
  turn(s1, { kind: 'report', status: 'done', goalDone: true, text: '前后对比视频已交付：`' + VIDEO + '`' });
  answer(await sup(), {action:"done", reason:"已补交视频"});
  const p1 = await until(() => pendingOf(s1)?.options?.includes('验收通过') && pendingOf(s1), '等你验收的问题');
  assert.equal(p1.kind, 'decision');
  assert.match(p1.text, /等你验收/);
  await sleep(300);
  assert.notEqual(state(t1.id).status, 'closed', 'Awen 没有自己关');
  assert.match(state(t1.id).statusText, /^等你验收/);
  const supMsgs = () => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_msg');
  assert.ok(!supMsgs().some(e => e.options?.some(o => o.accept) || /等你看/.test(e.title ?? '')), 'Awen 聊天里不再同步发验收提醒');
  assert.deepEqual(p1.mediaFiles, [{ projectId: 'mac/p', sessionId: s1, path: VIDEO }], '待你处理的验收卡片上带视频');
  assert.ok((await notices(s1)).some(x => /等你看完验收视频/.test(x)));
  console.log('✔ 交了视频：事项停在“等你验收”，待你处理里的卡片附上视频，聊天里不双发');

  // 3. 在待你处理的卡片上点【验收通过】（作为你的回答发给这个会话）：收尾关掉
  web.send({ t: 'send', sessionId: s1, text: '验收通过' });
  await until(() => state(t1.id)?.status === 'closed', '验收通过后关闭');
  assert.ok((await notices(s1)).some(x => x.startsWith('Awen 收尾')));
  console.log('✔ 点了验收通过才收尾关掉');

  // 4. 没人接手的事项也一样；你说“要改”：等你说改什么；说了具体的就交给执行 AI，改完再请你验收；回“验收通过”才关
  shipped = live = false;
  const { task: t2 } = await web.request({ t: 'task_create', title: '调剑技特效', text: '把剑技特效调亮一点', projectId: 'mac/p', machineId: 'mac' });
  const s2 = t2.sessionIds[0];
  await agent.take('run', m => m.sessionId === s2);
  turn(s2, { kind: 'report', status: 'done', goalDone: true, text: '调好了，录屏 `out/glow.mp4`' });
  answer(await sup(), { action: 'none', reason: '还在讨论' });
  await until(() => pendingOf(s2)?.options?.includes('验收通过'), '等你验收');
  web.send({ t: 'send', sessionId: s2, text: '要改，我来说' });
  await until(() => !pendingOf(s2) && /等你说改什么/.test(state(t2.id)?.statusText ?? ''), '等你说改什么');
  assert.notEqual(state(t2.id).status, 'closed');
  web.send({ t: 'send', sessionId: s2, text: '再亮一点，第二段也加上' });
  await agent.take('run', m => m.sessionId === s2 && /再亮一点/.test(m.text));
  turn(s2, { kind: 'report', status: 'done', goalDone: true, text: '又调亮了，录屏 `out/glow2.mp4`' });
  answer(await sup(), { action: 'none', reason: '只改效果' });
  await until(() => pendingOf(s2)?.options?.includes('验收通过'), '再次等你验收');
  assert.equal(pendingOf(s2).mediaFiles[0].path, 'out/glow2.mp4', '附的是最新的录屏');
  shipped = true; // 改动都合进去了（有没合并的改动时，验收通过后照旧问你要不要关）
  web.send({ t: 'send', sessionId: s2, text: '看过了，没问题' });
  await until(() => state(t2.id)?.status === 'closed', '回了验收通过就关');
  console.log('✔ 要改就接着改，改完再请你验收；回“没问题”才关');

  // 5. 视频验收只写在别的项目（MyGame）那一节：这个项目的事项不等验收，标题 / 讨论里提到“看视频验收”也不算（2026-12-17 你指出的误判）
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n\n# 项目：MyGame\n- 这个项目以后所有修复和功能的验收，都要录实机视频给用户看效果（12-17）\n' });
  shipped = live = false;
  const { task: t3 } = await web.request({ t: 'task_create', title: '要我看视频验收时先提醒我、等我确认再结束',
    text: '我是想要看那个最后的视频，我要看验收视频，这是 MyGame 那个项目的验收标准', projectId: 'mac/p', machineId: 'mac' });
  const s3 = t3.sessionIds[0];
  await agent.take('run', m => m.sessionId === s3);
  shipped = live = true;
  turn(s3, { kind: 'report', status: 'done', goalDone: true, text: '已部署', tests:'测试通过', commit });
  const reviews3 = await sup();
  assert.deepEqual(JSON.parse(reviews3.prompt).evidence.commits,[commit]);
  answer(reviews3, {action:'done',reason:'已核对上线'});
  await until(() => state(t3.id)?.status === 'closed', '别的项目的规矩不管这个事项：照常收尾');
  assert.ok(!agent.msgs.some(m => m.t === 'run' && m.sessionId === s3 && /实机视频/.test(m.text)), '没让执行 AI 补交视频');
  console.log('✔ 视频验收只在 MyGame 那一节：别的项目的事项照常收尾，标题里提到也不算');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // relay 退出前还在写，多试几次，不然会盖住真正的结果
}
