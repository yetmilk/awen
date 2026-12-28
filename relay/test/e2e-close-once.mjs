// node --import tsx relay/test/e2e-close-once.mjs relay — 收尾只问一次、只发一条（12-21 #358 #359）：
//  A. 执行 AI `git push origin HEAD:main` 推了远端、本地 main 没动：要看视频验收的，点一次“验收通过”就收尾，不再弹“有未合并的改动”；
//     Awen 收尾时要说的话写在验收卡上、不先单独发，收尾后聊天里只有一条交差
//  B. 真留着没推的提交：先交回 Awen 判断（leftover.ts），她没判断才挂“收尾前请你看一眼”，Awen 的话同样不先发；点通过后聊天里只有一条
//  B2. 她让执行 AI 去合并：不弹卡，合完直接收尾；B3. 她说留着没关系：直接收尾；B4. 用户验收通过后她让去合并：合完不再请验收第二遍
//  C. 验收卡上已经写了留着的改动、你点了通过：改动没变就直接收尾，不弹第二张
//  D. 只读查询（分支一个改动都没有、只有测试截图）：Awen 判断到终点就收尾，不因为执行 AI 没说整件事做完弹卡；动过分支的先请执行 AI 核对
// 真 relay + 真 git 仓库（电脑端的 gitOp / prepareWorkspace 直接答 relay 的 git 核对），模拟的只有网页和模型的回答。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const port = await new Promise(resolve => {
  const s = net.createServer();
  s.listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-close-once-'));
process.env.ERRAND_HOME = path.join(data, 'home');
for (const k of ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME']) process.env[k] = 't';
for (const k of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) process.env[k] = 't@t';
const relayDir = process.argv[2] || 'relay';
const { prepareWorkspace, gitOp } = await import(path.resolve(relayDir, '../agent/src/workspace.ts'));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

// 真仓库：裸远端 + 主目录克隆
const remote = path.join(data, 'remote.git');
const seed = path.join(data, 'seed');
fs.mkdirSync(seed);
git(seed, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(seed, 'a.txt'), '1\n');
git(seed, 'add', '.');
git(seed, 'commit', '-q', '-m', 'init');
git(data, 'clone', '-q', '--bare', seed, remote);
const mainDir = path.join(data, 'proj');
git(data, 'clone', '-q', remote, mainDir);
const project = { id: 'p', name: 'proj', path: mainDir };
const cwdOf = new Map();

const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: relayDir, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_MS: '600000', AWEN_PATROL_MS: '600000',
    PORT: String(port), DATA_DIR: path.join(data, 'relay'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' },
});
let log = '', n = 0;
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
async function until(fn, name, attempts = 400) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(20);
  }
  throw Error('等不到' + name + '\n' + log.slice(-2500));
}
const host = '127.0.0.1:' + port;
let gitInfos = 0;
async function connect(role, token) {
  const ws = new WebSocket('ws://' + host + '/ws?role=' + role + '&token=' + token);
  const msgs = [];
  const send = msg => ws.send(JSON.stringify(msg));
  ws.onmessage = async e => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (role !== 'agent') return;
    // 开工：真的建 worktree，像电脑端一样把工作目录报给 relay
    if (m.t === 'run' && m.workspace?.mode === 'worktree' && !cwdOf.has(m.sessionId)) {
      const w = await prepareWorkspace(project, m.sessionId, m.workspace, false);
      cwdOf.set(m.sessionId, w.cwd);
      send({ t: 'event', sessionId: m.sessionId, event: { kind: 'workspace', mode: w.mode, path: w.cwd, branch: w.branch, base: w.base, created: w.created } });
      return;
    }
    if (!m.reqId || m.t === 'sup_reply') return;
    try {
      let out = {};
      if (m.t === 'git') {
        out = await gitOp(project, m.sessionId, m.ws, m.base, m.op, m);
        if (m.op === 'info') gitInfos++;
      } else if (m.t === 'verify_commit') {
        const sha = m.commit;
        let onMain = false;
        try { git(mainDir, 'merge-base', '--is-ancestor', sha, 'origin/main'); onMain = true; } catch {}
        out = { commit: sha, exists: true, onMain, upstream: 'origin/main', deployed: false };
      }
      send({ t: 'reply', reqId: m.reqId, ok: true, data: out });
    } catch (err) {
      send({ t: 'reply', reqId: m.reqId, ok: false, error: String(err?.message ?? err) });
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
    const r = await take('reply', m => m.reqId === reqId);
    assert.ok(r.ok, JSON.stringify(r));
    return r.data;
  } };
}

let failed = false;
try {
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
  const agent = await connect('agent', 'agtok-123456');
  agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: mainDir, isGit: true }],
    features: ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help',
      'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct'] });
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  const state = id => web.msgs.findLast(m => m.t === 'tasks')?.tasks.find(t => t.id === id);
  const ev = (sid, event) => agent.send({ t: 'event', sessionId: sid, event });
  const turn = (sid, event) => { ev(sid, { kind: 'status', state: 'running' }); ev(sid, event); ev(sid, { kind: 'status', state: 'idle' }); };
  const sup = () => agent.take('sup_run', m => m.trigger === 'manager');
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const chat = id => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.kind === 'sup_msg' && e.taskCards?.includes(id));
  const pendingOf = sid => web.msgs.filter(m => m.t === 'session' && m.session.id === sid).at(-1)?.session.pending;
  const pendings = sid => web.msgs.filter(m => m.t === 'session' && m.session.id === sid && m.session.pending?.options?.includes('验收通过'))
    .map(m => m.session.pending.since).filter((x, i, a) => a.indexOf(x) === i);
  // 她被叫醒看别的（接手后看这一轮等）：先不动
  const drain = async () => {
    for (let i = 0; i < 60 && !agent.msgs.some(m => m.t === 'sup_run' && m.trigger === 'manager'); i++) await sleep(50);
    await sleep(100);
    for (const r of agent.msgs.filter(m => m.t === 'sup_run' && m.trigger === 'manager')) { agent.msgs.splice(agent.msgs.indexOf(r), 1); answer(r, { action: 'none', reason: '等它做完' }); }
    await sleep(200);
  };
  const commitIn = (sid, file) => {
    const cwd = cwdOf.get(sid);
    fs.writeFileSync(path.join(cwd, file), file + '\n');
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-q', '-m', file);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  // 合进 main（远端前面走过了的先合进来）
  const land = (sid) => {
    const cwd = cwdOf.get(sid);
    git(cwd, 'fetch', '-q', 'origin');
    git(cwd, 'merge', '-q', '--no-edit', 'origin/main');
    git(cwd, 'push', '-q', 'origin', 'HEAD:main');
    return git(cwd, 'rev-parse', 'HEAD');
  };
  // 开事项、执行 AI 先交一轮（没做完）、Awen 接手终点 main
  async function start(title) {
    const { task } = await web.request({ t: 'task_create', title, text: title + '，合进 main', projectId: 'mac/p', machineId: 'mac' });
    const sid = task.sessionIds[0];
    await agent.take('run', m => m.sessionId === sid);
    await until(() => cwdOf.get(sid), '建好 worktree');
    turn(sid, { kind: 'report', status: 'done', text: '改了一半' });
    await until(() => state(task.id)?.handoff?.endpoint === 'main', 'Awen 接手');
    await drain();
    return { task, sid, before: chat(task.id).length };
  }
  const VIDEO_RULE = '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：合进主分支\n- 这个项目以后所有修复和功能的验收，都要录实机视频给用户看效果（12-17）\n';
  const PLAIN_RULE = '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：合进主分支\n';

  const info = await web.request({ t: 'mem_get' });
  await web.request({ t: 'mem_set', layer: 'autonomy_preset', id: 'strict', version: info.version });
  const watches = async () => (await web.request({ t: 'wakes', op: 'list' })).wakes.filter(w => w.kind === 'watch');

  // ---- A：推了 origin/main（本地 main 没动），要看视频验收 ----
  await web.request({ t: 'mem_set', text: VIDEO_RULE });
  {
    const { task, sid, before } = await start('修佛手怪散射太密');
    const sha = commitIn(sid, 'fix-a.txt');
    git(cwdOf.get(sid), 'push', '-q', 'origin', 'HEAD:main');
    assert.notEqual(git(mainDir, 'rev-parse', 'main'), sha, '本地 main 确实没动');
    turn(sid, { kind: 'report', status: 'done', goalDone: true, commit: sha, text: `已推到 origin/main（${sha.slice(0, 7)}），录屏 \`out/fix-a.mp4\`` });
    const tell = '佛手怪散射改好了，已经推到 main，录屏在卡上，你看一眼没问题就收尾。';
    answer(await sup(), { action: 'done', reason: '核对过已在 origin/main 上', tell,
      watch: { reason: '观察帧率', baseline: '12:00 平均 50 帧', delay_min: 60, check: '查相同场景平均帧率' } });
    assert.deepEqual(await watches(), []);
    const p = await until(() => pendingOf(sid)?.options?.includes('验收通过') && pendingOf(sid), '等你验收的卡');
    assert.match(p.text, /等你验收/);
    assert.ok(p.text.includes(tell), 'Awen 的话写在验收卡上');
    assert.ok(!/未合并/.test(p.text), '推过 origin/main 的不算未合并：' + p.text);
    await sleep(300);
    assert.equal(chat(task.id).length, before, '停下等你验收时，Awen 的话不先单独发进聊天：' + JSON.stringify(chat(task.id).slice(before).map(e => e.text)));
    web.send({ t: 'send', sessionId: sid, text: '验收通过' });
    await until(() => state(task.id)?.status === 'closed', '点一次验收通过就收尾').catch(e => { console.log(JSON.stringify(pendingOf(sid))); throw e; });
    await sleep(800);
    assert.equal(pendings(sid).length, 1, '只问了一次验收');
    const after = chat(task.id).slice(before);
    assert.equal(after.length, 1, '收尾后聊天里只有一条：' + JSON.stringify(after.map(e => e.text)));
    assert.ok(after[0].text.includes('佛手怪散射改好了'), '这一条用的就是 Awen 的话');
    assert.ok(after[0].watches?.[0] && !after[0].watches[0].wakeId);
    assert.deepEqual(await watches(), []);
    const opt = { t: 'sup_option', watchTask: task.id, seq: after[0].seq, index: 1 };
    await web.request(opt);
    await assert.rejects(web.request({ ...opt, index: 0 }), /已经点过/);
    assert.deepEqual(await watches(), []);
    console.log('✔ 严谨档验收后可忽略复查，过期重复点击无效');
    console.log('✔ A 推了 origin/main：只问一次验收，不再弹“有未合并的改动”；聊天里只有一条交差');
  }

  // ---- B：真留着没推的提交，没有验收规矩：挂“收尾前看一眼”，Awen 的话不先发 ----
  await web.request({ t: 'mem_set', text: PLAIN_RULE });
  {
    const { task, sid, before } = await start('改 README 定位');
    const sha = commitIn(sid, 'readme-b.txt');
    turn(sid, { kind: 'report', status: 'done', goalDone: true, commit: sha, text: `改好了（${sha.slice(0, 7)}）` });
    const tell = 'README 改好了，不过还没推到 main。';
    answer(await sup(), { action: 'done', reason: '内容核对过', tell });
    const lo = await sup();
    assert.match(JSON.stringify(lo), /没合并/, '留着改动先交回 Awen');
    assert.ok(!pendingOf(sid), '她判断时不弹卡');
    answer(lo, { action: 'none' });
    const p = await until(() => pendingOf(sid)?.options?.includes('验收通过') && pendingOf(sid), '收尾前看一眼的卡');
    assert.match(p.text, /有未合并的改动：.*1 个没合并的提交/);
    assert.ok(p.text.includes(tell), 'Awen 的话写在卡上');
    await sleep(300);
    assert.equal(chat(task.id).length, before, '停下等你看时 Awen 的话不先发');
    web.send({ t: 'send', sessionId: sid, text: '验收通过' });
    await until(() => state(task.id)?.status === 'closed', '点了通过就关');
    await sleep(800);
    const after = chat(task.id).slice(before);
    assert.equal(after.length, 1, '收尾后聊天里只有一条：' + JSON.stringify(after.map(e => e.text)));
    assert.ok(after[0].text.includes('README 改好了'));
    console.log('✔ B 真有没推的提交：挂一次“收尾前看一眼”，点通过后聊天里只有一条');
  }

  // ---- B2 / B3：她能办的不找用户 ----
  {
    const { task, sid } = await start('改价目表');
    const sha = commitIn(sid, 'price-b2.txt');
    turn(sid, { kind: 'report', status: 'done', goalDone: true, commit: sha, text: `改好了（${sha.slice(0, 7)}）` });
    answer(await sup(), { action: 'done', reason: '内容核对过' });
    answer(await sup(), { action: 'continue', text: '合进 main 再报', reason: '还没合' });
    await agent.take('run', m => m.sessionId === sid);
    const merged = land(sid);
    turn(sid, { kind: 'report', status: 'done', goalDone: true, commit: merged, text: `合进 main 了（${sha.slice(0, 7)}）` });
    answer(await sup(), { action: 'done', reason: '核对过在 main 上' });
    await until(() => state(task.id)?.status === 'closed', 'B2 合完直接收尾');
    assert.equal(pendings(sid).length, 0, 'B2 没找用户');
    console.log('✔ B2 留着的改动 Awen 让执行 AI 合完，没找用户');
  }
  {
    const { task, sid, before } = await start('试一版配色');
    const sha = commitIn(sid, 'color-b3.txt');
    turn(sid, { kind: 'report', status: 'done', goalDone: true, commit: sha, text: `试好了（${sha.slice(0, 7)}）` });
    answer(await sup(), { action: 'done', reason: '内容核对过', tell: '配色试好了，放在分支上没合。' });
    answer(await sup(), { action: 'done', reason: '只是试一版，用户没要合' });
    await until(() => state(task.id)?.status === 'closed', 'B3 直接收尾');
    await sleep(600);
    assert.equal(pendings(sid).length, 0, 'B3 没找用户');
    const after = chat(task.id).slice(before);
    assert.equal(after.length, 1, 'B3 聊天里一条：' + JSON.stringify(after.map(e => e.text)));
    assert.ok(after[0].text.includes('配色试好了'));
    console.log('✔ B3 Awen 确认留着没关系：直接收尾，只有一条交差');
  }

  // ---- C：要视频验收 + 留着没推的提交：验收卡上写明，点了通过直接收尾，不弹第二张 ----
  await web.request({ t: 'mem_set', text: VIDEO_RULE });
  {
    const { task, sid, before } = await start('调剑技特效');
    const sha = commitIn(sid, 'glow-c.txt');
    turn(sid, { kind: 'report', status: 'done', goalDone: true, commit: sha, text: `调亮了（${sha.slice(0, 7)}），录屏 \`out/glow.mp4\`` });
    answer(await sup(), { action: 'done', reason: '效果核对过' });
    const lo0 = await sup();
    assert.match(JSON.stringify(lo0), /还没看过成品/);
    answer(lo0, { action: 'done', reason: '等他看过再说' });
    const p = await until(() => pendingOf(sid)?.options?.includes('验收通过') && pendingOf(sid), '等你验收的卡');
    assert.match(p.text, /等你验收/);
    assert.match(p.text, /⚠ 改动还没合进去（1 个没合并的提交）/, '留着的改动写在验收卡上');
    web.send({ t: 'send', sessionId: sid, text: '验收通过' });
    const lo = await sup();
    assert.match(JSON.stringify(lo), /已经点了“验收通过”/);
    answer(lo, { action: 'done', reason: '留着没关系' });
    await until(() => state(task.id)?.status === 'closed', '验收通过直接收尾').catch(e => { console.log(JSON.stringify(pendingOf(sid))); throw e; });
    await sleep(800);
    assert.equal(pendings(sid).length, 1, '没弹第二张卡');
    const after = chat(task.id).slice(before);
    assert.equal(after.length, 1, '聊天里只有一条：' + JSON.stringify(after.map(e => e.text)));
    assert.match(after[0].text, /未合并/, '交差里照样提醒留着的改动');
    console.log('✔ C 验收卡上已写明留着的改动：点一次通过就收尾，不弹第二张');
  }

  // ---- B4：验收通过后 Awen 让去合并，合完不再请验收第二遍 ----
  {
    const { task, sid } = await start('调盾牌特效');
    const sha = commitIn(sid, 'shield-b4.txt');
    turn(sid, { kind: 'report', status: 'done', goalDone: true, commit: sha, text: `调好了（${sha.slice(0, 7)}），录屏 \`out/shield.mp4\`` });
    answer(await sup(), { action: 'done', reason: '效果核对过' });
    answer(await sup(), { action: 'done', reason: '等他看过再说' });
    await until(() => pendingOf(sid)?.options?.includes('验收通过'), '等你验收的卡');
    web.send({ t: 'send', sessionId: sid, text: '验收通过' });
    answer(await sup(), { action: 'continue', text: '用户通过了，合进 main', reason: '还没合' });
    await agent.take('run', m => m.sessionId === sid);
    const merged = land(sid);
    turn(sid, { kind: 'report', status: 'done', goalDone: true, commit: merged, text: `合进 main 了（${sha.slice(0, 7)}），录屏 \`out/shield.mp4\`` });
    answer(await sup(), { action: 'done', reason: '在 main 上了' });
    await until(() => state(task.id)?.status === 'closed', 'B4 合完直接收尾').catch(e => { console.log(JSON.stringify(pendingOf(sid))); throw e; });
    assert.equal(pendings(sid).length, 1, 'B4 只请验收一次');
    console.log('✔ B4 点过验收通过的，合并完不再问第二遍');
  }

  // ---- B5：一张卡把“看一眼”和“要不要更新上去”一起问了：点了推荐的按钮，合完不再请验收 ----
  {
    const { task, sid } = await start('调披风特效');
    const sha = commitIn(sid, 'cape-b5.txt');
    turn(sid, { kind: 'report', status: 'done', goalDone: true, commit: sha, text: `调好了（${sha.slice(0, 7)}），录屏 \`out/cape.mp4\`` });
    answer(await sup(), { action: 'done', reason: '效果核对过' });
    answer(await sup(), { action: 'ask', question: '披风改好了，合进 main 吗？', options: ['可以，合进去', '先不合'], recommended: 0, reason: '改动还在分支上' });
    await until(() => pendingOf(sid)?.options?.includes('可以，合进去'), 'Awen 的卡');
    web.send({ t: 'send', sessionId: sid, text: '可以，合进去' });
    await agent.take('run', m => m.sessionId === sid);
    const merged = land(sid);
    turn(sid, { kind: 'report', status: 'done', goalDone: true, commit: merged, text: `合进 main 了（${sha.slice(0, 7)}），录屏 \`out/cape.mp4\`` });
    answer(await sup(), { action: 'done', reason: '在 main 上了' });
    await until(() => state(task.id)?.status === 'closed', 'B5 合完直接收尾').catch(e => { console.log(JSON.stringify(pendingOf(sid))); throw e; });
    assert.equal(pendings(sid).length, 0, 'B5 没再弹验收');
    console.log('✔ B5 一张卡问完：点了“可以，合进去”，合完直接收尾');
  }

  // ---- D：只读查询：分支一个改动都没有（只有测试截图），执行 AI 没说整件事做完，Awen 判断到终点 → 直接收尾 ----
  await web.request({ t: 'mem_set', text: PLAIN_RULE });
  {
    const { task, sid, before } = await start('查一下 #350 为什么没回 Awen');
    fs.mkdirSync(path.join(cwdOf.get(sid), 'out'), { recursive: true });
    fs.writeFileSync(path.join(cwdOf.get(sid), 'out', 'shot.png'), 'png');
    fs.writeFileSync(path.join(cwdOf.get(sid), '.DS_Store'), 'x');
    turn(sid, { kind: 'report', status: 'done', text: '查清了：quick_back 没交出去，原因是……' });
    answer(await sup(), { action: 'done', reason: '问题查清了，到终点' });
    await until(() => state(task.id)?.status === 'closed', '只读查询直接收尾').catch(e => { console.log(JSON.stringify(pendingOf(sid))); throw e; });
    await sleep(600);
    assert.equal(pendings(sid).length, 0, '没弹确认卡');
    assert.equal(chat(task.id).slice(before).length, 1, '聊天里一条交差');
    console.log('✔ D 只读查询：Awen 判断到终点就收尾，不弹确认卡');
  }
  // 对照：分支动过（提交已推上去），执行 AI 没说整件事做完、只是 Awen 单方面判断到了 → 先请执行 AI 核对，不拿来让你验收（innerasks.ts）
  {
    const { task, sid } = await start('改登录页文案');
    commitIn(sid, 'login.txt');
    git(cwdOf.get(sid), 'fetch', '-q', 'origin');
    git(cwdOf.get(sid), 'merge', '-q', '--no-edit', 'origin/main');
    git(cwdOf.get(sid), 'push', '-q', 'origin', 'HEAD:main');
    turn(sid, { kind: 'report', status: 'done', text: '改了文案、推上去了' });
    answer(await sup(), { action: 'done', reason: '看着差不多了' });
    await until(() => agent.msgs.some(m => m.t === 'run' && m.sessionId === sid && /还没说整件事做完/.test(JSON.stringify(m))), '请执行 AI 核对');
    assert.equal(pendings(sid).length, 0, '没弹确认卡');
    assert.notEqual(state(task.id).status, 'closed');
    turn(sid, { kind: 'report', status: 'done', goalDone: true, text: '逐项核对过，都办完了' });
    answer(await sup(), { action: 'done', reason: '都办完了' });
    await until(() => state(task.id)?.status === 'closed', '核对清楚就收尾');
    assert.equal(pendings(sid).length, 0, '全程没弹确认卡');
    console.log('✔ D 对照：改过代码、只是 Awen 单方面判断到了的，先请执行 AI 核对清楚再收尾');
  }
  assert.ok(gitInfos >= 5, '收尾核对真的问了电脑上的 git：' + gitInfos);
} catch (err) {
  failed = true;
  console.error('✘', err);
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
