// node relay/test/e2e-misroute.mjs relay — 不该找你的“待你处理”（2026-12-22）：
// 1. Awen 已经决定重启 / 更新电脑端，动作名带了工具前缀也认（relay/src/manageraction.ts）；未知动作不放行。
// 2. 要不要你验收：她引的依据由系统核对（relay/src/acceptbasis.ts），挑稿、普通规矩、别的项目的规矩不弹验收，真要你看的照常弹。
// 真 relay，模拟电脑和网页；Awen 的判断由测试代替模型回答（真电脑端 + 真模型见 e2e-misroute-real.mjs）。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-misroute-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AASK_USER_RETRY_MS: '100', AASK_OWN_RETRY_MS: '100', AASK_TICK_MS: '100', AWEN_TODO_TICK_MS: '200', AWEN_TODO_AGAIN_MS: '300', ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', AWEN_MINUTE_MS: '20', AWEN_PATROL_MS: '600000', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '500',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' },
});
let log = '', n = 0;
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
// 模拟电脑上的 git：shipBlocked 有值时 info 报主目录用不了（旧版电脑端）
let shipped = true, live = false, ships = 0, shipBlocked = '', agentChanged = false;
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
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'accept_judge', 'self_update', 'restart', 'restart_now', 'update_restart', 'inject_now'];
  let agent = await connect('agent', 'agtok-123456');
  const hello = (bootAt, c) => agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }, { id: 'g', name: 'MyGame', path: data, isGit: true }], features,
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
  const judge = () => agent.take('sup_run', m => m.trigger === 'accept');

  const uasks = () => web.msgs.findLast(m => m.t === 'uasks')?.asks ?? [];
  const open = async (title, text, project = 'p') => {
    const { task } = await web.request({ t: 'task_create', title, text, projectId: 'mac/' + project, machineId: 'mac' });
    await agent.take('run', m => m.sessionId === task.sessionIds[0]);
    return [task.id, task.sessionIds[0]];
  };
  const askRun = () => agent.take('sup_run', m => m.trigger === 'manager' && /跑到一半/.test(JSON.parse(m.prompt).why ?? ''));
  let boot = 1000;
  // 电脑收到更新重启 → 以新进程连上
  const reboot = async () => {
    agent.ws.close();
    await sleep(100);
    agent = await connect('agent', 'agtok-123456');
    hello(boot += 1000, 'b'.repeat(40));
    await sleep(200);
  };

  // ---- 一、重启误转 ----
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：合进主分支\n' });
  for (const action of ['restart_agent', 'mcp__errand__restart_agent', 'mcp_errand_restart_agent', 'update_agents', 'mcp__errand__update_agents']) {
    const [tid, sid] = await open('重启 ' + action, '改电脑端');
    ev(sid, { kind: 'status', state: 'running' });
    ev(sid, { kind: 'awen_ask', id: 'r-' + action, ask: 'machine', title: '重启电脑端换成新版本' });
    answer(await askRun(), { action, reason: '线上已是新提交，电脑端还是旧进程' });
    const up = await agent.take('self_update');
    assert.equal(up.now, true);
    assert.equal(up.restart, true);
    await reboot();
    assert.deepEqual(uasks(), [], action + '：不推给用户');
    assert.ok((await notices(sid)).some(x => /Awen 重启电脑端「Mac」/.test(x)));
    await web.request({ t: 'task_status', taskId: tid, status: 'closed' }).catch(() => {});
    agent.msgs.length = 0;
  }
  console.log('✔ 中途交来的：带 / 不带前缀的重启、更新都真的发给电脑，不进待你处理');

  {
    const [, sid] = await open('这一轮结束时重启', '改电脑端');
    turn(sid, { kind: 'report', status: 'done', text: '部署好了，差重启电脑端' });
    answer(await sup(), { action: 'mcp__errand__restart_agent', reason: '电脑端还是旧进程' });
    await agent.take('self_update');
    await reboot();
    agent.msgs.length = 0;
  }
  console.log('✔ 一轮结束时的判断：带前缀的重启照样执行（以前悄悄当成不动）');

  {
    const [, sid] = await open('带前缀的别的动作', '办点事');
    ev(sid, { kind: 'status', state: 'running' });
    ev(sid, { kind: 'awen_ask', id: 'c1', ask: 'stuck', title: '用哪个账号' });
    answer(await askRun(), { action: 'mcp__errand__continue', text: '用 A', reason: '规矩里有' });
    await until(() => agent.msgs.find(m => (m.t === 'inject' || m.t === 'run') && /用 A/.test(m.text)), '回给执行 AI');
    ev(sid, { kind: 'awen_ask', id: 'c2', ask: 'act', title: '插上手机' });
    answer(await askRun(), { action: 'mcp__errand__ask', question: '请插上手机', options: ['已插好'], reason: '要你动手' });
    const card = await until(() => uasks().find(a => a.id === 'c2'), '要你动手的照常送达');
    assert.equal(card.by, 'awen');
    await web.request({ t: 'uask', id: 'c2', act: 'choice', choice: '已插好' });
    await until(() => !uasks().length, '点掉');
    for (const [i, bad] of [{ action: 'mcp__errand__switch_claude_account' }, { action: 'mcp__errand__mcp__errand__restart_agent' }, { action: 'mcp__other__restart_agent' },
      { action: 'restart_agent_now' }, { action: 'update_agents', machine: '别的电脑' }, { action: 'close_task' }].entries()) {
      const id = 'bad-' + i;
      ev(sid, { kind: 'awen_ask', id, ask: 'act', title: '未知动作 ' + i });
      for (let k = 0; k < 3; k++) answer(await askRun(), { ...bad, reason: 'x' }); // 当没接上：再叫两次才转
      assert.equal((await until(() => uasks().find(a => a.id === id), '未知动作转给用户 ' + i)).by, 'direct');
      await web.request({ t: 'uask', id, act: 'dismiss' }).catch(() => {});
      ev(sid, { kind: 'awen_ask_done', id });
      await until(() => !uasks().some(a => a.id === id), '撤掉');
    }
    assert.ok(!agent.msgs.some(m => m.t === 'self_update' || m.t === 'restart_agent'), '未知动作一个也没动电脑');
    ev(sid, { kind: 'status', state: 'idle' });
  }
  console.log('✔ 其他动作带前缀也认、要你动手的照常送达；未知动作不放行，再叫两次还不行才转给你');

  {
    const [tid, sid] = await open('暂停着的重启', '改电脑端');
    ev(sid, { kind: 'status', state: 'running' });
    ev(sid, { kind: 'awen_ask', id: 'p1', ask: 'machine', title: '重启电脑端（稍后）' });
    answer(await askRun(), { action: 'none', reason: '先等空闲', look_again_min: 100 }); // 100 × 20ms = 2 秒
    await web.request({ t: 'task_pause', taskId: tid, pause: true });
    await sleep(8000); // 到点检查 5 秒一次
    assert.ok(state(tid).pauseState, '暂停着');
    assert.ok(!uasks().some(a => a.id === 'p1'), '暂停期间不推给用户');
    await web.request({ t: 'task_pause', taskId: tid, pause: false });
    answer(await askRun(), { action: 'mcp__errand__restart_agent', reason: '恢复了，重启' });
    await agent.take('self_update');
    await reboot();
    assert.deepEqual(uasks(), []);
    agent.msgs.length = 0;
  }
  console.log('✔ Awen 压着的重启赶上事项暂停：不推给你，恢复后再叫她办');

  // ---- 二、验收误判 ----
  const RULES = '# 通用\n- 调整目标或申请权限时再联系我。\n- MyGame 改了游戏内容或表现的事项要录验收视频给我确认；只拉代码等没改游戏画面的不用录。（12-20）\n' +
    '- 收尾前要不要我亲自看：规矩里写了、或者我在这个事项里说了才要；拿不准就不用。\n- 新功能需求我说得笼统时，先说清你的理解或出稿，我确认了再动手。\n\n# 项目：proj\n- 默认终点：合进主分支\n';
  await web.request({ t: 'mem_set', text: RULES });
  shipped = true;
  let nth = 0;
  // 做完 → Awen 说到终点 → 判断要不要验收（模型回 verdict）
  const finish = async (text, verdict, { project = 'p', deliver, report = {} } = {}) => {
    const [tid, sid] = await open('验收用例 ' + ++nth, text, project);
    ev(sid, { kind: 'status', state: 'running' });
    if (deliver) ev(sid, { kind: 'deliver', items: deliver });
    ev(sid, { kind: 'report', status: 'done', goalDone: true, text: '做好了，录屏 `out/a.mp4`', ...report });
    ev(sid, { kind: 'status', state: 'idle' });
    answer(await sup(), { action: 'done', reason: '已合进主分支 aaaaaaaaaaaa，测试通过' });
    if (verdict) answer(await judge(), verdict);
    return [tid, sid];
  };
  const closes = async ([tid, sid], why) => {
    await until(() => state(tid)?.status === 'closed', why);
    assert.ok(!(await notices(sid)).some(x => x.includes('按你定的验收方式')), why);
  };
  const gates = async ([tid, sid], why) => {
    await until(() => pendingOf(sid)?.options?.includes('验收通过'), why);
    assert.notEqual(state(tid).status, 'closed');
    return pendingOf(sid);
  };
  // 线上那几次模型的原话
  await closes(await finish('修待关闭的漏洞，合进去', { need: true, kind: 'check', basis: '调整目标或申请权限时再联系我。' }), '#363 普通规矩不弹验收');
  await closes(await finish('改个按钮，合进去', { need: true, kind: 'video', basis: 'MyGame 改了游戏内容或表现的事项要录验收视频给我确认' }), '别的项目的规矩不弹验收');
  await closes(await finish('改个按钮，合进去', { need: true, kind: 'check', basis: '收尾前要不要我亲自看：规矩里写了、或者我在这个事项里说了才要' }), '说什么时候要看的规矩不弹验收');
  await closes(await finish('把 B 方案做上线', { need: true, kind: 'check', basis: '把排查结论、改法方案和交互稿交出来让用户挑选定版' }), '#295 挑稿不弹验收');
  await closes(await finish('先出多方案并排的稿让我挑选定版，再做完合进去', { need: true, kind: 'check', basis: '先出多方案并排的稿让我挑选定版' }), '你亲口说的挑稿也不是验收');
  console.log('✔ 普通规矩、别的项目的规矩、挑稿：不弹验收，照常收尾');

  const html = t => ({ kind: 'html', name: 'out/' + t + '.html', title: t, html: '<!doctype html><title>' + t + '</title><h1>' + t + Math.random() + '</h1>' });
  {
    const [tid, sid] = await finish('出两套稿给我挑，稿子合进仓库', { need: true, kind: 'check', basis: '等用户挑定方案后再动手改正式版；方便用户挑稿时一并拍板' },
      { deliver: [html('方案A'), html('方案B')], report: { commit } });
    const p = await until(() => pendingOf(sid)?.options?.length && pendingOf(sid), '#318 等你挑稿');
    assert.deepEqual(p.options, ['按「方案A」实现', '按「方案B」实现', '要改，我来说']);
    assert.notEqual(state(tid).status, 'closed');
  }
  {
    // 改过一版、第二版又交又提交：还没定稿，照样等你挑；定稿以后做正式版顺手交了稿的，照常收尾
    const pickNeed = { need: true, kind: 'check', basis: '等用户挑定方案后再动手改正式版' };
    const [tid, sid] = await finish('出一套稿给我挑，稿子合进仓库', pickNeed, { deliver: [html('首页')], report: { commit } });
    const round = async () => {
      await agent.take('run', m => m.sessionId === sid);
      ev(sid, { kind: 'status', state: 'running' });
      ev(sid, { kind: 'deliver', items: [html('首页')] });
      ev(sid, { kind: 'report', status: 'done', goalDone: true, text: '改好了', commit });
      ev(sid, { kind: 'status', state: 'idle' });
      answer(await sup(), { action: 'done', reason: '已合进主分支 aaaaaaaaaaaa' });
      answer(await judge(), pickNeed);
    };
    await until(() => pendingOf(sid)?.options?.includes('按这版实现'), 'v1 等你挑');
    web.send({ t: 'send', sessionId: sid, text: '标题再大一点' });
    await until(() => !pendingOf(sid), '改稿');
    await round();
    await until(() => pendingOf(sid)?.options?.includes('按这版实现'), 'v2 照样等你挑');
    assert.notEqual(state(tid).status, 'closed');
    web.send({ t: 'send', sessionId: sid, text: '按这版实现' });
    await until(() => !pendingOf(sid), '定稿');
    await round();
    await closes([tid, sid], '定过稿、正式版做完：照常收尾');
  }
  console.log('✔ 真的交了稿：挂的是挑稿，不是验收通过，也不会悄悄关掉（#318）');

  let p = await gates(await finish('修火炮动画，合进去', { need: true, kind: 'video', basis: 'MyGame 改了游戏内容或表现的事项要录验收视频给我确认' }, { project: 'g' }), 'MyGame 改表现照常弹');
  assert.match(p.text, /MyGame 改了游戏内容或表现的事项要录验收视频给我确认/);
  await gates(await finish('修火炮动画，合进去', { need: true, kind: 'video', basis: '规矩要求改了表现的事项需用户确认' }, { project: 'g' }), '她转述得不准，规矩里真有的照常弹');
  await gates(await finish('把脚步声修了，不用录制了，合并推送，我自己试一下', { need: true, kind: 'play', basis: '不用录制了，合并推送，我自己试一下' }), '你在事项里说要自己试照常弹');
  await gates(await finish('改字体，合进去，做完发个录屏我瞧瞧再算完', { need: true, kind: 'video', basis: '做完发个录屏我瞧瞧再算完' }), '口语说法照常弹');
  await gates(await finish('修火炮动画，合进去', { action: 'none' }, { project: 'g' }), '模型答不上来按关键词照常弹');
  await closes(await finish('改个按钮，合进去', { action: 'none' }), '模型答不上来，别的项目的规矩不误弹');
  await closes(await finish('只拉一下代码', { need: false, reason: '没改画面' }, { project: 'g' }), '她说不用就不弹');
  console.log('✔ MyGame 要看视频、你在事项里亲口要看 / 要试的：照常弹验收');
} finally {
  relay.kill();
  try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
