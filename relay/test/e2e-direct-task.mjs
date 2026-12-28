// node relay/test/e2e-direct-task.mjs relay — 真 relay，模拟电脑和网页，不连接项目或模型。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const start = () => spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AWEN_CLOSE_TRIES: '1', AWEN_RETRY_MS: '100', AWEN_PATROL_MS: '300', ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '500', AUTO_RESUME_TICK_MS: '50', AUTO_RESUME_BACKOFF_MS: '50', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', LEAD_BATCH_MS: '40', LEAD_BATCH_MAX_MS: '80' },
});
let log = '', n = 0, holdGit = false;
let release = false, shipped = false, live = false, ships = 0;
const commit = 'a'.repeat(40);
let relay = start();
async function stop() {
  if (relay.exitCode != null || relay.signalCode) return;
  const exited = new Promise(resolve => relay.once('exit', resolve));
  relay.kill();
  await exited;
}
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
async function until(fn, name, attempts = 250) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(20);
  }
  throw Error('等不到' + name + '\n' + log.slice(-1600));
}
const host = '127.0.0.1:' + port;
async function connect(role, token) {
  const ws = new WebSocket('ws://' + host + '/ws?role=' + role + '&token=' + token);
  const msgs = [];
  const send = msg => ws.send(JSON.stringify(msg));
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (holdGit && m.t === 'git' && m.op === 'info') return;
    if (role === 'agent' && m.reqId && m.t !== 'sup_reply') {
      if (release && m.t === 'git') {
        if (m.op === 'ship') { shipped = true; ships++; }
        send({ t: 'reply', reqId: m.reqId, ok: true, data: m.op === 'info'
          ? { dirty: shipped ? 0 : 1, ahead: 0, remote: 'origin' } : { commit } });
      } else if (release && m.t === 'verify_commit') {
        send({ t: 'reply', reqId: m.reqId, ok: true, data: { commit, exists: true, onMain: shipped, upstream: 'origin/main', deployed: live } });
      } else send({ t: 'reply', reqId: m.reqId, ok: m.t !== 'git', error: '主目录有没提交的改动', data: {} });
    }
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
  let agent = await connect('agent', 'agtok-123456');
  const hello = () => agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [],
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }],
    features: ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'work_progress'] });
  hello();
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  let web = await connect('client', login.token);
  async function restart() {
    web.ws.close();
    agent.ws.close();
    await stop();
    relay = start();
    for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
    await until(() => fetch('http://' + host + '/api/version').catch(() => false), '重启');
    web = await connect('client', login.token);
    const snapshot = await web.take('state');
    agent = await connect('agent', 'agtok-123456');
    hello();
    await web.take('state', m => m.machines.some(x => x.online));
    return snapshot;
  }
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const done = r => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true });
  const state = id => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const status = (sid, state) => ev(sid, { kind: 'status', state });
  const taskRequest = { t: 'task_create', title: '修改按钮', text: '改成绿色', projectId: 'mac/p', machineId: 'mac', model: 'opus', effort: 'high' };
  await web.take('state');
  await assert.rejects(web.request({ ...taskRequest, projectId: 'mac/unknown' }), /未创建事项/);
  await web.request({ t: 'set_supervisor', leadModel: 'sonnet', leadEffort: 'high' });
  const draft = await web.request({ t: 'task_create', title: '留作草稿', projectId: 'mac/p' });
  assert.equal(draft.task.sessionIds.length, 1);
  const { task } = await web.request(taskRequest);
  const [sid] = task.sessionIds;
  const id = task.id;
  assert.ok(task.direct && !task.leadId && sid && task.sessionIds.length === 1);
  const first = await agent.take('run');
  assert.equal(first.sessionId, sid);
  assert.equal(first.projectId, 'p');
  assert.equal(first.text, taskRequest.text);
  assert.equal(first.model, 'opus');
  assert.equal(first.effort, 'high');
  assert.equal(first.workspace.mode, 'worktree');
  status(sid, 'running');
  ev(sid, { kind: 'init', claudeSessionId: 'thread-1' });
  ev(sid, { kind: 'report', status: 'needs_decision', text: '哪个绿色？', options: ['深绿', '浅绿'] });
  status(sid, 'idle');
  await until(() => state(id)?.board?.on === 'user', '直接交给用户');
  assert.equal((await web.take('session', m => m.session.pending?.kind === 'decision')).session.pending.text, '哪个绿色？');
  await web.request({ t: 'set_supervisor', leadModel: 'sonnet', leadEffort: 'low' });
  web.send({ t: 'send', sessionId: sid, text: '深绿' });
  const answer = await agent.take('run');
  assert.equal(answer.sessionId, sid);
  assert.equal(answer.claudeSessionId, 'thread-1');
  assert.equal(answer.text.split('\n\n（终点：')[0], '深绿', '你的原话原样发（后面带一句终点）');
  assert.equal(answer.model, 'opus');
  assert.equal(answer.effort, 'high');
  status(sid, 'running');
  holdGit = true;
  ev(sid, { kind: 'text', text: '颜色已更新' });
  ev(sid, { kind: 'report', status: 'done', goalDone: true, text: '已改成深绿' });
  status(sid, 'idle');
  // #217：会话在前台时 mark_read 比分支核对先到。已读只清会话提醒，不应丢失事项结果。
  const git = await agent.take('git', m => m.sessionId === sid && m.op === 'info');
  await web.take('session', m => m.session.id === sid && m.session.done?.summary === '已改成深绿');
  web.send({ t: 'mark_read', sessionId: sid });
  await web.take('session', m => m.session.id === sid && m.session.readAt >= m.session.finishedAt && !m.session.done);
  holdGit = false;
  agent.send({ t: 'reply', reqId: git.reqId, ok: false, error: '暂时查不了' });
  // 分支核对不了：不关，挂进“待你处理”请你看一眼（没有“待关闭”了）
  const confirm1 = await web.take('session', m => m.session.id === sid && m.session.pending?.kind === 'decision' && /收尾前请你看一眼/.test(m.session.pending.text));
  console.log('✔ 打开会话触发已读，分支核对稍后返回，仍保留本次完成后的收尾确认');
  assert.deepEqual(confirm1.session.pending.options, ['验收通过', '要改，我来说']);
  assert.match(confirm1.session.pending.text, /未能核对分支/);
  assert.match(confirm1.session.pending.text, /已改成深绿/);
  assert.equal(state(id).status, 'in_progress');
  assert.ok(!state(id).done, '不再有待关闭标记');
  await assert.rejects(web.request({ t: 'task_link', sessionId: sid, taskId: null }), /唯一会话/);
  await assert.rejects(web.request({ t: 'create_session', taskId: id, projectId: 'mac/p', text: '重复' }), /已绑定/);
  console.log('✔ 一事一会话，选项目、型号、思考强度、决定直达、续聊和交付核查');

  // 新一轮已进入等待，上一轮迟到的核对不能再弹卡。旧电脑端没有 goalDone 时也不能推断目标已完成。
  web.send({ t: 'send', sessionId: sid, text: '再检查灰度环境' });
  await agent.take('run', m => m.sessionId === sid);
  holdGit = true;
  status(sid, 'running');
  ev(sid, { kind: 'report', status: 'done', goalDone: true, text: '已完成检查' });
  status(sid, 'idle');
  const delayed = await agent.take('git', m => m.sessionId === sid && m.op === 'info');
  status(sid, 'running');
  ev(sid, { kind: 'report', status: 'waiting', waitingFor: '等部署验证完成', text: '等部署验证完成' });
  status(sid, 'idle');
  await until(() => state(id)?.statusText === '等部署验证完成', '后台转为等待');
  holdGit = false;
  agent.send({ t: 'reply', reqId: delayed.reqId, ok: true, data: {} });
  await sleep(100);
  assert.ok(!state(id).done);
  assert.ok(!web.msgs.findLast(m => m.t === 'session' && m.session.id === sid)?.session.pending, '迟到的核对不再挂收尾确认');
  // 升级前打开的网页上“先不关”：什么都不做，回 stale
  assert.equal((await web.request({ t: 'task_keep_open', taskId: id, doneId: 'old' })).stale, true);
  assert.equal(state(id).status, 'in_progress');
  status(sid, 'running');
  ev(sid, { kind: 'report', status: 'done', text: '事项已结束' });
  status(sid, 'idle');
  await until(() => state(id)?.statusText === '事项已结束', '旧版电脑端交回本轮结果');
  await agent.take('git', m => m.sessionId === sid && m.op === 'info');
  await sleep(100);
  assert.ok(!state(id).done);
  assert.equal(state(id).status, 'in_progress', '只报本轮完成不关');
  console.log('✔ 后台等待时不采用迟到结果，旧按钮失效，旧版电脑端只报本轮完成时不收尾');

  release = true;
  const { task: rollout } = await web.request({ ...taskRequest, text: '先讨论方案，最后需要上线' });
  const [rs] = rollout.sessionIds;
  const finish = (text, extra = {}) => {
    status(rs, 'running');
    ev(rs, { kind: 'report', status: 'done', goalDone: text.startsWith('已部署'), text, ...extra });
    status(rs, 'idle');
  };
  await agent.take('run');
  finish('方案已出');
  await until(() => state(rollout.id)?.statusText === '方案已出', '方案');
  assert.ok(!state(rollout.id).done);
  assert.equal(state(rollout.id).handoff?.endpoint, 'deploy', '开事项就由 Awen 看管、终点按项目默认（讨论中也记着）');
  web.send({ t: 'send', sessionId: rs, text: '按这个方案做吧' });
  await agent.take('run');
  // 旧版电脑端还会报 handoff：照旧兼容（终点开事项时就定了）；合并、部署由执行 AI 照项目规矩自己做，系统不替做
  finish('已部署并核对线上 abc123', { handoff: true });
  await until(() => state(rollout.id)?.handoff?.endpoint === 'deploy', '终点');
  // 这台电脑没有 Awen 核对终点：不自己关，挂进“待你处理”请你看一眼
  await web.take('session', m => m.session.id === rs && m.session.pending?.kind === 'decision' && /收尾前请你看一眼/.test(m.session.pending.text));
  assert.equal(state(rollout.id).status, 'in_progress');
  assert.ok(!state(rollout.id).done);
  assert.equal(ships, 0, '系统不替它合并推送');
  assert.ok(!agent.msgs.some(m => m.t === 'run' && /deploy\/deploy.sh/.test(m.text)), '系统不发部署指令');
  release = false;
  await web.request({ t: 'task_status', taskId: rollout.id, status: 'closed' });
  console.log('✔ 开事项就有项目默认终点；合并部署由执行 AI 照规矩做，系统不替做');
  // 升级前打开的网页上“做完了”卡片的【关闭】：事项开着就关
  await web.request({ t: 'task_close_done', taskId: id, doneId: 'old' });
  await until(() => state(id)?.status === 'closed', '旧网页的关闭按钮');
  const beforeResume = web.msgs.findLast(m => m.t === 'session' && m.session.id === sid)?.session.lastSeq ?? 0;
  web.send({ t: 'lead_send', taskId: id, text: '再加圆角' });
  assert.equal((await agent.take('run')).sessionId, sid);
  status(sid, 'running');
  await web.take('session', m => m.session.id === sid && m.session.state === 'running' && m.session.lastSeq > beforeResume);
  await web.request({ t: 'task_pause', taskId: id, pause: true });
  await agent.take('stop', m => m.sessionId === sid);
  status(sid, 'stopped');
  web.send({ t: 'send', sessionId: sid, text: '不要执行' });
  await sleep(200);
  const noLead = () => assert.ok(!agent.msgs.some(m => m.t === 'sup_run' && m.role === 'lead'));
  noLead();
  assert.ok(!agent.msgs.some(m => m.t === 'run'));
  const saved = (await restart()).tasks.find(x => x.id === id);
  assert.ok(saved.direct && saved.pauseState && !saved.leadId);
  assert.deepEqual(saved.sessionIds, [sid]);
  await web.request({ t: 'task_pause', taskId: id, pause: false });
  assert.equal((await agent.take('run')).sessionId, sid);
  status(sid, 'running');
  ev(sid, { kind: 'report', status: 'done', goalDone: true, text: '完成圆角' });
  status(sid, 'idle');
  await web.take('session', m => m.session.id === sid && m.session.pending?.kind === 'decision' && /完成圆角/.test(m.session.pending.text));
  console.log('✔ 关闭后发话重开、暂停阻止派发、重启不补负责 AI、恢复原会话');

  const cited = String(state(rollout.id).no);
  web.send({ t: 'sup_send', text: cited + '证明' + state(id).no + '没做好' });
  const feedback = await agent.take('sup_run', m => m.role === 'secretary');
  const ignored = await call(feedback, 'relay_to_task', { taskId: rollout.id, text: cited, intent: cited, relation: 'continue' });
  assert.equal(ignored.delivered, false);
  assert.match(ignored.note, /例证/);
  assert.equal(state(rollout.id).status, 'closed', '被引用的事项没被重开');
  done(feedback);
  console.log('✔ Awen 误拆例证编号时不重开被引用事项');

  web.send({ t: 'sup_send', text: '查日志' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary');
  const open = () => call(sec, 'create_task', { title: '日志', project: 'proj', text: '查日志' });
  const t = await open();
  assert.equal((await open()).taskId, t.taskId);
  const work = await agent.take('run');
  assert.equal(work.source, 'secretary');
  assert.equal(work.model, 'sonnet');
  assert.equal(work.effort, 'low');
  assert.equal(work.text, '查日志');
  assert.deepEqual(state(t.taskId).sessionIds, [work.sessionId]);
  done(sec);
  status(work.sessionId, 'running');
  ev(work.sessionId, { kind: 'text', text: '具体结果在这里\n\n建议下一步：检查上周的日志' });
  ev(work.sessionId, { kind: 'report', status: 'done', goalDone: true, text: '日志正常' });
  status(work.sessionId, 'idle');
  // 分支核对不了：先挂收尾确认，你回“验收通过”才关、在聊天里交差（带建议下一步）
  await web.take('session', m => m.session.id === work.sessionId && m.session.pending?.kind === 'decision' && /日志正常/.test(m.session.pending.text));
  assert.ok(!web.msgs.some(m => m.t === 'events' && m.events.some(e => e.result === t.taskId)), '还没关，不先交差');
  web.send({ t: 'send', sessionId: work.sessionId, text: '验收通过' });
  await until(() => state(t.taskId)?.status === 'closed', 'Awen 收到结果后收尾关闭');
  const msg = await until(() => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events)
    .find(e => e.options?.some(o => o.next?.goal === '检查上周的日志')), '建议下一步');
  const next = await web.request({ t: 'sup_option', seq: msg.seq, index: msg.options.findIndex(o => o.next?.goal === '检查上周的日志') });
  const follow = await agent.take('run');
  assert.notEqual(follow.sessionId, work.sessionId);
  assert.deepEqual(state(next.taskId).sessionIds, [follow.sessionId]);
  assert.equal(follow.projectId, 'p');
  assert.match(follow.text, /检查上周的日志/);
  assert.match(follow.text, /具体结果在这里/);
  console.log('✔ 选择建议后在同一项目另开会话，带入原始结果');
  await web.request({ t: 'set_supervisor', leadModel: 'opus', leadEffort: 'high' });
  web.send({ t: 'sup_send', text: '检查周一的日志' });
  const sec2 = await agent.take('sup_run', m => m.role === 'secretary');
  const read = await call(sec2, 'read_task', { taskId: t.taskId });
  assert.ok(read.recentChat.some(e => e.text?.includes('具体结果在这里')));
  const reply = await call(sec2, 'relay_to_task', { taskId: t.taskId, text: '看周一', relation: 'supplement' });
  assert.ok(reply.delivered);
  const resumed = await agent.take('run');
  assert.equal(resumed.sessionId, work.sessionId);
  assert.equal(resumed.model, 'opus');
  assert.equal(resumed.effort, 'high');
  done(sec2);
  status(work.sessionId, 'running');
  await web.take('session', m => m.session.id === work.sessionId && m.session.state === 'running');
  await web.request({ t: 'task_status', taskId: t.taskId, status: 'closed' });
  await agent.take('stop', m => m.sessionId === work.sessionId);
  ev(work.sessionId, { kind: 'report', status: 'done', goalDone: true, text: '关闭后迟到的结果' });
  status(work.sessionId, 'idle');
  await sleep(200);
  assert.equal(state(t.taskId).status, 'closed');
  assert.ok(!state(t.taskId).done);
  assert.ok(!web.msgs.some(m => m.t === 'events' && m.events.some(e => e.result === t.taskId && e.text.includes('关闭后迟到的结果'))));
  console.log('✔ 关闭会停止执行，迟到结果不会重开事项或重复通知');
  noLead();
  assert.ok(!agent.msgs.some(m => m.t === 'run'));
  console.log('✔ Awen 创建、去重、回读和转话，未触发任何负责 AI 轮次');

} finally {
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
