// node relay/test/e2e-accept-media-html.mjs relay
// 真实路径验证（隔离临时数据目录、随机端口）：
// 1. 交付 5 个视频 + 1 个视频清单 index.html：清单标为 docKind='page'，不误触发「等你定稿 / 按这版实现」，
//    直接挂正常验收卡【验收通过】【要改，我来说】且带全 5 个视频（不再被 .slice(-3) 截丢）；
// 2. 5 个视频后补交 2 张截图（check 验收）：带全 7 件且 5 个核心视频排在前面，不被截图顶掉；
// 3. 单独交付报告类 HTML（qa-report.html）：不误弹定稿，只作普通网页附件查看；
// 4. 前端 acceptgate.js 折叠/展开逻辑（>4 个附件提示剩余数量并可展开全部）。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import vm from 'node:vm';

const port = await new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-accept-media-'));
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
    WAIT_WAKE_MS: '500',
    PORT: String(port),
    DATA_DIR: data,
    RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-123456',
  },
});

let log = '';
let n = 0;
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', (chunk) => (log += chunk));

async function until(fn, name, attempts = 300) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(20);
  }
  throw Error('等不到 ' + name + '\n' + log.slice(-2000));
}

const host = '127.0.0.1:' + port;
async function connect(role, token) {
  const ws = new WebSocket('ws://' + host + '/ws?role=' + role + '&token=' + token);
  const msgs = [];
  const send = (msg) => ws.send(JSON.stringify(msg));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (role !== 'agent' || !m.reqId || m.t === 'sup_reply') return;
    send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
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
      const reqId = 'r' + ++n;
      send({ ...msg, reqId });
      const r = await take(role === 'agent' ? 'sup_reply' : 'reply', (m) => m.reqId === reqId);
      assert.ok(r.ok, JSON.stringify(r));
      return r.data;
    },
  };
}

try {
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), 'relay 启动');
  const features = ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'accept_judge'];
  const agent = await connect('agent', 'agtok-123456');
  agent.send({
    t: 'hello',
    machine: { id: 'mac', name: 'Mac' },
    running: [],
    bootAt: 1000,
    projects: [
      { id: 'ng', name: 'MyGame', path: data, isGit: true },
      { id: 'p', name: 'proj', path: data, isGit: true },
    ],
    features,
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 },
  });
  const login = await (
    await fetch('http://' + host + '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
    })
  ).json();
  const web = await connect('client', login.token);
  await web.take('state');

  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const sup = () => agent.take('sup_run', (m) => m.trigger === 'manager');
  const judge = () => agent.take('sup_run', (m) => m.trigger === 'accept');
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const pendingOf = (sid) => web.msgs.filter((m) => m.t === 'session' && m.session.id === sid).at(-1)?.session.pending;
  const video = (i) => ({ kind: 'video', name: `out/mocap_${i}.mp4`, caption: `对比视频 ${i}`, path: `/tmp/mocap_${i}.mp4`, hash: String(i).padStart(64, 'a'), duration: 12 });
  const image = (i) => ({ kind: 'image', name: `out/shot_${i}.png`, caption: `补充截图 ${i}`, path: `/tmp/shot_${i}.png`, hash: String(i).padStart(64, 'b') });

  await web.request({
    t: 'mem_set',
    text: '# 通用\n- MyGame 改了游戏内容或表现的事项要录验收视频给我确认\n\n# 项目：proj\n- 这个项目做完都要让我验收看结果再关\n',
  });

  // 场景 1（#653）：5 个视频 + 1 个视频清单 index.html → 不触发定稿，挂正常验收卡并带全 5 个视频
  const { task: t1 } = await web.request({
    t: 'task_create',
    title: '狼王动捕对比',
    text: '录 5 个对比视频给我看',
    projectId: 'mac/ng',
    machineId: 'mac',
  });
  const s1 = t1.sessionIds[0];
  await agent.take('run', (m) => m.sessionId === s1);
  ev(s1, { kind: 'status', state: 'running' });
  ev(s1, {
    kind: 'deliver',
    items: [
      video(1),
      video(2),
      video(3),
      video(4),
      video(5),
      {
        kind: 'html',
        name: 'out/index.html',
        title: '视频清单',
        html: '<!doctype html><title>狼王动捕对比视频清单</title><body><h1>视频清单</h1><ul><li><a href="mocap_1.mp4">1</a></li></ul></body>',
      },
    ],
  });
  ev(s1, { kind: 'report', status: 'done', goalDone: true, text: '5 个对比视频和清单已交' });
  ev(s1, { kind: 'status', state: 'idle' });
  answer(await sup(), { action: 'done', reason: '已完成交付' });
  answer(await judge(), { need: true, kind: 'video', basis: 'MyGame 改了游戏内容或表现的事项要录验收视频给我确认' });

  const p1 = await until(() => pendingOf(s1)?.options?.length && pendingOf(s1), '场景1 验收卡');
  assert.deepEqual(p1.options, ['验收通过', '要改，我来说'], '清单 HTML 不能误触发「按这版实现」');
  assert.equal(p1.media?.length, 5, '5 个验收视频全部保留，不能只剩 3 个');
  assert.ok(p1.media.every((x) => x.kind === 'video'));

  const arts1 = await (await fetch(`http://${host}/api/artifacts?task=${t1.id}`, { headers: { authorization: 'Bearer ' + login.token } })).json();
  assert.equal(arts1.artifacts.length, 1);
  assert.equal(arts1.artifacts[0].docKind, 'page', '视频清单 index.html 标为普通网页附件（page）');
  console.log('✔ 场景1：5 视频 + index.html 清单不误弹定稿，验收卡带全 5 个视频，清单标为 page');

  // 场景 2：5 个视频 + 1 个中性标题 index.html，随后又补交 2 张截图（check 验收）→ 带全 7 件且 5 视频在前
  const { task: t2 } = await web.request({
    t: 'task_create',
    title: '动捕综合验收',
    text: '做好了发给我验收',
    projectId: 'mac/p',
    machineId: 'mac',
  });
  const s2 = t2.sessionIds[0];
  await agent.take('run', (m) => m.sessionId === s2);
  ev(s2, { kind: 'status', state: 'running' });
  ev(s2, {
    kind: 'deliver',
    items: [
      video(1),
      video(2),
      video(3),
      video(4),
      video(5),
      { kind: 'html', name: 'out/index.html', title: '狼王动捕对比', html: '<!doctype html><title>狼王动捕对比</title><body><p>5 个视频</p></body>' },
    ],
  });
  ev(s2, { kind: 'deliver', items: [image(1), image(2)] });
  ev(s2, { kind: 'report', status: 'done', goalDone: true, text: '视频和补充截图都交了' });
  ev(s2, { kind: 'status', state: 'idle' });
  answer(await sup(), { action: 'done', reason: '已完成交付' });
  answer(await judge(), { need: true, kind: 'check', basis: '这个项目做完都要让我验收看结果再关' });

  const p2 = await until(() => pendingOf(s2)?.options?.length && pendingOf(s2), '场景2 验收卡');
  assert.deepEqual(p2.options, ['验收通过', '要改，我来说']);
  assert.equal(p2.media?.length, 7, '5 个视频 + 2 张截图全部保留');
  assert.deepEqual(
    p2.media.map((x) => x.kind),
    ['video', 'video', 'video', 'video', 'video', 'image', 'image'],
    '核心视频排在补充截图前面，不被顶没',
  );
  console.log('✔ 场景2：5 视频 + 补交 2 截图全部保留（共 7 件，视频在前），中性标题 index.html 不误弹定稿');

  // 场景 3：单独交付报告类 HTML（qa-report.html）→ 不误弹定稿
  const { task: t3 } = await web.request({
    t: 'task_create',
    title: '回归测试报告',
    text: '跑完把报告发给我验收',
    projectId: 'mac/p',
    machineId: 'mac',
  });
  const s3 = t3.sessionIds[0];
  await agent.take('run', (m) => m.sessionId === s3);
  ev(s3, { kind: 'status', state: 'running' });
  ev(s3, {
    kind: 'deliver',
    items: [{ kind: 'html', name: 'out/qa-report.html', title: '回归测试报告', html: '<!doctype html><title>回归测试报告</title><table><tr><td>通过</td></tr></table>' }],
  });
  ev(s3, { kind: 'report', status: 'done', goalDone: true, text: '测试报告已出' });
  ev(s3, { kind: 'status', state: 'idle' });
  answer(await sup(), { action: 'done', reason: '报告已交' });
  answer(await judge(), { need: true, kind: 'check', basis: '这个项目做完都要让我验收看结果再关' });

  const p3 = await until(() => pendingOf(s3)?.options?.length && pendingOf(s3), '场景3 验收卡');
  assert.deepEqual(p3.options, ['验收通过', '要改，我来说'], '单独的报告 HTML 也不触发定稿按钮');
  console.log('✔ 场景3：单独交付报告 HTML 不触发定稿按钮');

  // 场景 4：验证 acceptgate.js 前端折叠/展开渲染（4 件以内直接全展，7 件默认展 4 + 明确展开提示按钮）
  const acceptJs = fs.readFileSync(path.join(process.argv[2] || 'relay', 'public', 'acceptgate.js'), 'utf8');
  const listeners = [];
  const sandbox = {
    window: {},
    document: { addEventListener: (t, fn) => listeners.push({ t, fn }) },
    S: { token: 'tok' },
    deliverItemHtml: (x) => `<figure class="media dl-item" data-mid="${x.id}" data-kind="${x.kind}"></figure>`,
  };
  vm.runInNewContext(acceptJs, sandbox);
  // app.js 的顶层 const S 不在 window 上。卡片预览与原件都要带当前登录凭证。
  const local = sandbox.window.awenAccept.html({
    mediaFiles: ['shot.png', 'movie.mp4'].map(path => ({ projectId: 'mac/p', sessionId: 'sid', path })),
  });
  assert.match(local, /<img src="[^"]*shot\.png[^"]*token=tok&amp;v=preview"/);
  assert.match(local, /data-src="[^"]*movie\.mp4[^"]*token=tok&amp;v=preview"/);
  assert.equal((local.match(/href="[^"]*token=tok"/g) ?? []).length, 3);
  const html4 = sandbox.window.awenAccept.html({ media: p2.media.slice(0, 4) });
  assert.ok(!html4.includes('accept-more-btn'), '4 件以内不折叠');
  assert.ok(html4.includes('multi-vid'), '多视频加 multi-vid 供电脑端两列排布');
  const html7 = sandbox.window.awenAccept.html({ media: p2.media });
  assert.ok(html7.includes('accept-more-btn'), '7 件时显示展开全部按钮');
  assert.match(html7, /展开其余 3 个附件（1 个视频、2 张图，共 7 个）/);
  assert.equal((html7.match(/class="accept-extra /g) ?? []).length, 3, '后 3 件带 accept-extra 可展开显示');
  console.log('✔ 场景4：acceptgate.js 4 件内直出、7 件折起后 3 件并标明「1 个视频、2 张图，共 7 个」');
} finally {
  relay.kill();
  await Promise.race([new Promise((r) => relay.once('exit', r)), sleep(1000)]);
  try { fs.rmSync(data, { recursive: true, force: true }); } catch {}
}
