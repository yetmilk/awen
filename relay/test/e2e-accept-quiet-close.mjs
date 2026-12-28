// node relay/test/e2e-accept-quiet-close.mjs relay
// 验收通过直接关单默认静默收尾（2026-12-27）：
// 1) 用户点【验收通过】直接关单（无额外交代）→ 事项关闭、事项页留收尾记录、主聊天不发复述消息、不调 voice 模型；
// 2) 带额外交代 tell 的验收通过关单 → 正常发 Awen 的 tell 到主聊天，且不调 voice 模型；
// 3) 带 back_to_awen（且有 handoff）的验收通过关单 → 事项关闭并照常 taskBack 交回 Awen 主聊天轮，不调 voice；
// 4) 来自收件箱（fromInbox）的无额外交代验收通过关单 → 静默收尾（不发主聊天、不调 voice），且收件箱条目同步更新为办结；
// 5) 带 watch（无 tell）的验收通过关单 → 正常生成复查卡片，不调 voice；
// 6) 未经用户验收卡、Awen 自行结项 → 主聊天仍正常发交差消息（照常走 voice）。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const port = await new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-quiet-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));

const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay',
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    ERRAND_VERSION_FILE: versionFile,
    AWEN_DIRECT_TASKS: 'on',
    AUTO_UPDATE_AGENTS: '0',
    WAIT_WAKE_TICK_MS: '100',
    WAIT_WAKE_MS: '600000',
    AWEN_PATROL_MS: '600000',
    PORT: String(port),
    DATA_DIR: data,
    RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-123456',
  },
});
let log = '';
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', (chunk) => (log += chunk));

const host = '127.0.0.1:' + port;
const base = 'http://' + host;
let reqNo = 0;

async function until(fn, name, attempts = 350) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(20);
  }
  throw Error('等不到' + name + '\n' + log.slice(-2500));
}

const voiceCalls = [];
async function connect(role, token) {
  const ws = new WebSocket(`ws://${host}/ws?role=${role}&token=${token}`);
  const msgs = [];
  const send = (msg) => ws.send(JSON.stringify(msg));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (role !== 'agent') return;
    if (m.t === 'sup_run' && m.trigger === 'voice') {
      voiceCalls.push(m);
      send({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify({ title: '已处理完成', text: 'voice 转述结果' }) });
      return;
    }
    if (m.reqId && m.t !== 'sup_reply') {
      if (m.t === 'git' && m.op === 'info') {
        send({ t: 'reply', reqId: m.reqId, ok: true, data: { dirty: 0, ahead: 0, remote: 'origin' } });
      } else {
        send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
      }
    }
  };
  await new Promise((resolve) => (ws.onopen = resolve));
  const take = (t, match = () => true) =>
    until(() => {
      const i = msgs.findIndex((m) => m.t === t && match(m));
      return i >= 0 && msgs.splice(i, 1)[0];
    }, t);
  return {
    ws,
    msgs,
    send,
    take,
    async request(msg) {
      const reqId = 'r' + ++reqNo;
      send({ ...msg, reqId });
      const r = await take(role === 'agent' ? 'sup_reply' : 'reply', (m) => m.reqId === reqId);
      assert.ok(r.ok, JSON.stringify(r));
      return r.data;
    },
  };
}

try {
  await until(() => fetch(`${base}/api/version`).catch(() => false), '启动');
  const agent = await connect('agent', 'agtok-123456');
  agent.send({
    t: 'hello',
    machine: { id: 'mac', name: 'Mac' },
    running: [],
    bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true }],
    features: [
      'providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status',
      'worktree', 'help', 'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'quick_back',
      'inbox', 'inbox_done', 'inbox_suggest', 'accept_judge', 'awen_voice',
    ],
  });
  const login = await (await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
  })).json();
  const web = await connect('client', login.token);
  await web.take('state');

  const state = (id) => web.msgs.findLast((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
  const pendingOf = (sid) => web.msgs.filter((m) => m.t === 'session' && m.session.id === sid).at(-1)?.session.pending;
  const supMsgs = () => web.msgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
  const notices = async (sid) => ((await web.request({ t: 'history', sessionId: sid })).events ?? []).filter((e) => e.kind === 'notice').map((e) => e.text);
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const finish = (sid, text) => {
    ev(sid, { kind: 'status', state: 'running' });
    ev(sid, { kind: 'text', text });
    ev(sid, { kind: 'report', status: 'done', goalDone: true, text });
    ev(sid, { kind: 'status', state: 'idle' });
  };
  const takeManager = () => agent.take('sup_run', (m) => m.trigger === 'manager');
  const takeAcceptJudge = () => agent.take('sup_run', (m) => m.trigger === 'accept');
  const takeSecretary = (re) => agent.take('sup_run', (m) => m.role === 'secretary' && m.trigger === 'user' && (!re || re.test(m.prompt)));
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const supCall = (roundId, tool, args) => agent.request({ t: 'sup_call', roundId, tool, args });
  const supDone = (roundId) => agent.send({ t: 'sup_done', roundId, ok: true, text: '' });

  const ACCEPT_RULE = '# 通用\n- 做完要等我确认再结束\n\n# 项目：proj\n- 默认终点：合进主分支\n';
  const NO_ACCEPT_RULE = '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：合进主分支\n';

  // ---- 1. 用户点【验收通过】直接关单（无额外交代）：默认静默收尾，不发主聊天、不调 voice ----
  await web.request({ t: 'mem_set', text: ACCEPT_RULE });
  {
    const voicesBefore = voiceCalls.length;
    const { task } = await web.request({ t: 'task_create', title: '清理冗余按钮', text: '把冗余按钮删掉，改完合进去', projectId: 'mac/p', machineId: 'mac' });
    const sid = task.sessionIds[0];
    await agent.take('run', (m) => m.sessionId === sid);
    finish(sid, '已删掉冗余按钮并合进 main');
    answer(await takeManager(), { action: 'done', reason: '核对过已合进 main' });
    answer(await takeAcceptJudge(), { need: true, kind: 'check', basis: '做完要等我确认再结束' });
    const p = await until(() => pendingOf(sid)?.options?.includes('验收通过') && pendingOf(sid), '等你验收卡片');
    assert.match(p.text, /等你验收/);

    web.send({ t: 'send', sessionId: sid, text: '验收通过' });
    await until(() => state(task.id)?.status === 'closed', '验收通过后关闭');
    await sleep(400);

    assert.ok((await notices(sid)).some((x) => x.startsWith('Awen 收尾：') && x.includes('事项已关闭')), '事项页保留收尾关闭记录');
    assert.equal(supMsgs().filter((e) => e.result === task.id || e.taskCards?.includes(task.id)).length, 0, '主聊天无复述/交差消息');
    assert.equal(voiceCalls.length, voicesBefore, '不调用 voice 模型');
    console.log('✔ 1) 验收通过无额外交代：事项关闭、事项页留记录、主聊天静默、不调 voice');
  }

  // ---- 2. 带额外交代 tell 的验收通过关单：正常发 tell 到主聊天，且不调 voice ----
  {
    const voicesBefore = voiceCalls.length;
    const { task } = await web.request({ t: 'task_create', title: '调整缓存配置', text: '把缓存改大并合进 main', projectId: 'mac/p', machineId: 'mac' });
    const sid = task.sessionIds[0];
    await agent.take('run', (m) => m.sessionId === sid);
    finish(sid, '缓存配置已更新并合进 main');
    const tell = '缓存已调到 512MB，记得明天上线后顺便看下内存曲线。';
    answer(await takeManager(), { action: 'done', reason: '已核对合入', tell });
    answer(await takeAcceptJudge(), { need: true, kind: 'check', basis: '做完要等我确认再结束' });
    const p = await until(() => pendingOf(sid)?.options?.includes('验收通过') && pendingOf(sid), '带 tell 的验收卡');
    assert.ok(p.text.includes(tell));

    web.send({ t: 'send', sessionId: sid, text: '验收通过' });
    await until(() => state(task.id)?.status === 'closed', '带 tell 验收通过后关闭');
    const msg = await until(() => supMsgs().find((e) => e.result === task.id), '主聊天收到 tell 消息');
    assert.ok(msg.text.includes(tell), '消息包含额外交代 tell');
    await sleep(250);
    assert.equal(voiceCalls.length, voicesBefore, '带 tell 也不调用 voice 模型');
    console.log('✔ 2) 带额外交代 tell：正常告知用户，且不调 voice');
  }

  // ---- 3. back_to_awen（且带 handoff）的验收通过关单：事项关闭并照常 taskBack 交回主聊天轮 ----
  {
    const voicesBefore = voiceCalls.length;
    web.send({ t: 'sup_send', text: '帮我查下脚本并做完后汇报给我' });
    const sec1 = await takeSecretary(/帮我查下脚本/);
    const created = await supCall(sec1.roundId, 'create_task', {
      title: '核对部署脚本',
      text: '核对部署脚本并修好，合进 main',
      project: 'proj',
      back_to_awen: true,
    });
    const taskId = created.taskId;
    const run1 = await agent.take('run');
    const sid = run1.sessionId;
    await supCall(sec1.roundId, 'post_message', { title: '已开事项去核对脚本' });
    supDone(sec1.roundId);
    await until(() => state(taskId)?.backToAwen === true && !!state(taskId)?.handoff, 'back_to_awen 事项已建立且有 handoff');

    finish(sid, '脚本核对完毕，已修好合进 main');
    answer(await takeManager(), { action: 'done', reason: '已核对在 main 上' });
    answer(await takeAcceptJudge(), { need: true, kind: 'check', basis: '做完要等我确认再结束' });
    await until(() => pendingOf(sid)?.options?.includes('验收通过'), 'back_to_awen 验收卡');

    web.send({ t: 'send', sessionId: sid, text: '验收通过' });
    await until(() => state(taskId)?.status === 'closed', 'back_to_awen 验收通过后关闭');
    const backRound = await takeSecretary(/事项交回给你的结果/);
    assert.ok(backRound.prompt.includes(`[task:${taskId}]`), '交回 Awen 主聊天轮包含该事项结果');
    await supCall(backRound.roundId, 'post_message', { title: '脚本核对已收尾，继续后续步骤' });
    supDone(backRound.roundId);
    await sleep(300);
    assert.equal(voiceCalls.length, voicesBefore, 'back_to_awen 不调用 voice 模型');
    console.log('✔ 3) back_to_awen 验收通过关单：正常 taskBack 交回 Awen 主聊天轮');
  }

  // ---- 4. 来自收件箱（fromInbox）的无额外交代验收通过关单：静默收尾 + 收件箱同步办结 ----
  {
    const voicesBefore = voiceCalls.length;
    const shareRes = await (await fetch(`${base}/api/inbox`, {
      method: 'POST',
      headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: '把首页旧文案换掉', via: 'share', source: '微信' }),
    })).json();
    const inboxId = shareRes.id;
    web.send({ t: 'sup_send', text: '帮我把这条收件箱开事项改掉', inbox: { id: inboxId, text: '把首页旧文案换掉' } });
    const secInb = await takeSecretary(/把这条收件箱开事项改掉/);
    const created = await supCall(secInb.roundId, 'create_task', {
      title: '替换首页旧文案',
      text: '把首页旧文案换掉并合进 main',
      project: 'proj',
      inbox: [inboxId],
    });
    const taskId = created.taskId;
    const runInb = await agent.take('run');
    const sid = runInb.sessionId;
    supDone(secInb.roundId);
    await until(() => state(taskId)?.fromInbox?.includes(inboxId), '事项已关联收件箱');

    finish(sid, '首页旧文案已替换并合进 main');
    answer(await takeManager(), { action: 'done', reason: '已核对合入' });
    answer(await takeAcceptJudge(), { need: true, kind: 'check', basis: '做完要等我确认再结束' });
    await until(() => pendingOf(sid)?.options?.includes('验收通过'), '收件箱事项验收卡');

    web.send({ t: 'send', sessionId: sid, text: '验收通过' });
    await until(() => state(taskId)?.status === 'closed', '收件箱事项验收通过后关闭');
    await sleep(400);

    assert.equal(supMsgs().filter((e) => e.result === taskId).length, 0, '收件箱事项无额外交代也静默收尾');
    assert.equal(voiceCalls.length, voicesBefore, '不调用 voice 模型');
    const inboxList = await web.request({ t: 'inbox', op: 'list' });
    const item = inboxList.items.find((x) => x.id === inboxId);
    assert.ok(item, '收件箱条目存在');
    assert.equal(item.status, 'done', '收件箱条目已同步为办结：' + JSON.stringify(item));
    assert.ok(item.outcomes.some((o) => o.kind === 'done' && o.ref === taskId), '收件箱去向记为 done');
    console.log('✔ 4) fromInbox 验收通过关单：静默收尾且收件箱条目同步办结');
  }

  // ---- 5. 带 watch（无 tell）的验收通过关单：正常生成复查卡片，不调 voice ----
  {
    const voicesBefore = voiceCalls.length;
    const info = await web.request({ t: 'mem_get' });
    await web.request({ t: 'mem_set', layer: 'autonomy_preset', id: 'strict', version: info.version });
    const { task } = await web.request({ t: 'task_create', title: '优化首屏耗时', text: '优化首屏并合进 main', projectId: 'mac/p', machineId: 'mac' });
    const sid = task.sessionIds[0];
    await agent.take('run', (m) => m.sessionId === sid);
    finish(sid, '首屏优化已合进 main');
    answer(await takeManager(), {
      action: 'done',
      reason: '已核对合入',
      watch: { reason: '复查首屏耗时', baseline: '12:00 1.8s', delay_min: 30, check: '查首屏耗时' },
    });
    answer(await takeAcceptJudge(), { need: true, kind: 'check', basis: '做完要等我确认再结束' });
    await until(() => pendingOf(sid)?.options?.includes('验收通过'), '带 watch 的验收卡');

    web.send({ t: 'send', sessionId: sid, text: '验收通过' });
    await until(() => state(task.id)?.status === 'closed', '带 watch 验收通过后关闭');
    const msg = await until(() => supMsgs().find((e) => e.result === task.id), '主聊天收到带复查卡片的消息');
    assert.ok(msg.watches?.[0]?.taskId === task.id, '复查卡片完整保留');
    await sleep(250);
    assert.equal(voiceCalls.length, voicesBefore, '带 watch 也不调用 voice 模型');
    console.log('✔ 5) 带 watch 的验收通过关单：正常生成复查卡片，不调 voice');
  }

  // ---- 6. 未经用户验收卡、Awen 自行结项：照常在主聊天发交差消息（照常走 voice） ----
  await web.request({ t: 'mem_set', text: NO_ACCEPT_RULE });
  {
    const voicesBefore = voiceCalls.length;
    const { task } = await web.request({ t: 'task_create', title: '补齐日志字段', text: '给日志加上 requestId 并合进 main', projectId: 'mac/p', machineId: 'mac' });
    const sid = task.sessionIds[0];
    await agent.take('run', (m) => m.sessionId === sid);
    finish(sid, '已补齐 requestId 并合进 main');
    answer(await takeManager(), { action: 'done', reason: '已核对合入 main' });
    await until(() => state(task.id)?.status === 'closed', 'Awen 自行结项关闭');
    const msg = await until(() => supMsgs().find((e) => e.result === task.id), '主聊天照常收到交差消息');
    assert.ok(msg, 'Awen 自行结项照常在主聊天发交差');
    assert.ok(voiceCalls.length > voicesBefore, 'Awen 自行结项照常走 voice 转述');
    console.log('✔ 6) 未经用户验收卡、Awen 自行结项：主聊天照常发交差');
  }

  console.log('\n6/6 项全部通过');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
