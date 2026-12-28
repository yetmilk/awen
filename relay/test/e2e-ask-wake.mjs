// node relay/test/e2e-ask-wake.mjs relay — 「待你处理」没处理就叫醒 Awen、照用户的规矩来聊天喊人、定规矩时做不到当场说（relay/src/askwake.ts、askwakes.ts、abilities.ts）
// 真 relay，模拟电脑和网页；Awen 的判断由测试代替模型回答。真模型走一遍见 e2e-ask-wake-real.mjs。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-ask-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const env = { ...process.env, ASKWAKE_MINUTE_MS: '1500', ASKWAKE_SETTLE_MS: '300', ASKWAKE_RETRY_MS: '1500', UASK_TICK_MS: '100', AWEN_TODO_TICK_MS: '100', AWEN_TODO_AGAIN_MS: '300',
  ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', AASK_TICK_MS: '100', AWEN_PATROL_MS: '600000',
  PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
let relay;
const boot = () => {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'], env });
  for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
};
let log = '', n = 0;
boot();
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
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart', 'inject_now', 'ask_wake'];
  let agent, web, login;
  const online = async () => {
    await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
    agent = await connect('agent', 'agtok-123456');
    agent.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
      projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }], features,
      version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 } });
    login ??= await (await fetch('http://' + host + '/api/login', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
    web = await connect('client', login.token);
    const st = await web.take('state');
    web.msgs.push({ t: 'uasks', asks: st.uasks ?? [] });
    const sup = await until(() => st.supervisor ?? web.msgs.findLast(m => m.t === 'supervisor')?.supervisor, '总管');
    web.send({ t: 'subscribe', sessionId: sup.id });
  };
  await online();
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const askRun = () => agent.take('sup_run', m => m.trigger === 'manager' && /跑到一半/.test(JSON.parse(m.prompt).why ?? ''));
  const uasks = () => web.msgs.findLast(m => m.t === 'uasks')?.asks ?? [];
  const toWorker = (sid, re) => agent.msgs.find(m => (m.t === 'run' || m.t === 'inject') && m.sessionId === sid && re.test(JSON.stringify(m)));
  const timeline = sid => web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => e.sessionId === sid || true);
  const chat = () => [...new Map(web.msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => ['sup_msg', 'uask_done'].includes(e.kind)).map(e => [e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  const calls = () => chat().filter(e => e.byRule || e.askCard);
  const RULE = '所有要发版的业务，叫到号以后要强提醒我；「待你处理」我没及时看，可以直接到 Awen 聊天里提醒我', REVIEW = '验收超过半小时没看就来聊天叫我';
  const late = () => agent.take('sup_run', m => m.trigger === 'user' && /用户还没处理/.test(m.prompt));
  const noLate = async (ms = 2500) => { await sleep(ms); return !agent.msgs.some(m => m.t === 'sup_run' && /用户还没处理|还没定要不要/.test(m.prompt)); };
  const done = (r, ok = true) => agent.send({ t: 'sup_done', roundId: r.roundId, ok, text: '' });
  const refuse = async (r, tool, args, re) => {
    const reqId = 'x' + ++n;
    agent.send({ t: 'sup_call', roundId: r.roundId, tool, args, reqId });
    const m = await agent.take('sup_reply', x => x.reqId === reqId);
    assert.ok(!m.ok && re.test(m.error), tool + ' 应该被拦：' + JSON.stringify(m));
  };
  const open = async title => {
    const { task } = await web.request({ t: 'task_create', title, text: title, projectId: 'mac/p', machineId: 'mac' });
    const sid = task.sessionIds[0];
    await agent.take('run', m => m.sessionId === sid);
    ev(sid, { kind: 'status', state: 'running' });
    ev(sid, { kind: 'report', status: 'done', text: '第一步好了' });
    ev(sid, { kind: 'status', state: 'idle' });
    answer(await agent.take('sup_run', m => m.trigger === 'manager'), { action: 'none', reason: '等它接着做' });
    await sleep(200);
    ev(sid, { kind: 'status', state: 'running' });
    return { ...task, sid };
  };
  const ask = async (t, id, title, decision) => {
    ev(t.sid, { kind: 'awen_ask', id, ask: 'act', title, options: ['弄好了'] });
    answer(await askRun(), { action: 'none', user_ask: { from: id, kind: 'act', title }, ...decision });
    return until(() => uasks().find(a => a.id === id), title + ' 挂上');
  };
  const page = sid => fs.readFileSync(path.join(data, 'events', sid + '.jsonl'), 'utf8');

  // 1) 没定过这类规矩：话和卡片一起给，都不丢；话进事项页，聊天里没有，也不会到点叫醒
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n' });
  const t1 = await open('商城改版');
  await ask(t1, 'c-1', '解锁测试手机', { tell: '手机锁着，等你解锁', wake_after_min: 1, rule: '卡片没处理就来聊天喊用户' });
  await until(() => log.includes('没照规矩提醒') , '编的规矩不认');
  assert.ok(await noLate());
  assert.equal(calls().length, 0);
  assert.ok(!chat().some(e => /等你解锁/.test(e.text)), '默认分流不变：事项中途的话不进聊天');
  await until(() => { try { return page(t1.sid).includes('等你解锁'); } catch { return false; } }, '话写在事项页');
  ev(t1.sid, { kind: 'awen_ask', id: 'c-2', ask: 'auth', title: '登录后台', url: 'https://t.example', code: 'AA11', expiresInSec: 400 });
  await until(() => uasks().some(a => a.id === 'c-2'), '授权直接挂出');
  assert.ok(await noLate(1200), '没有这类规矩：系统直接挂的也不多叫她一轮');
  for (const id of ['c-1', 'c-2']) await web.request({ t: 'uask', id, act: 'choice', choice: '弄好了' });
  console.log('✔ 没定过这类规矩：话和卡片都不丢，照旧进事项页和待你处理，不进聊天、不多叫 Awen；编的规矩不认');

  // 2) 有规矩：带着卡片进聊天；到点没处理叫醒一次，再喊一次；处理了记一笔、不再叫
  await web.request({ t: 'mem_set', text: `# 通用\n- 先说结论\n- ${RULE}\n\n# 项目：proj\n- ${REVIEW}\n` });
  await ask(t1, 'c-3', '点一下发布授权', { tell: '叫到你了，去点一下发布授权', wake_after_min: 1, rule: RULE });
  const m1 = await until(() => calls()[0], '聊天里喊');
  assert.equal(m1.text, '叫到你了，去点一下发布授权'); assert.equal(m1.byRule, RULE); assert.ok(m1.askCard);
  assert.ok(uasks().some(a => a.id === 'c-3'), '卡片仍在待你处理');
  const r1 = await late();
  assert.match(r1.prompt, /点一下发布授权.*id：c-3/); assert.match(r1.prompt, /喊过 1 次/);
  assert.match((await call(r1, 'post_message', { title: '随便说说' })).note, /没发到聊天/, '没写规矩依据：照默认分流进事项页');
  await refuse(r1, 'post_message', { title: '随便说说', ask: 'c-3' }, /平常不进聊天/);
  await refuse(r1, 'post_message', { title: '随便说说', ask: 'c-3', rule: '每天都来喊用户' }, /找不到/);
  await call(r1, 'post_message', { title: '发布授权还没点', ask: 'c-3', rule: RULE });
  assert.match((await call(r1, 'update_ask', { id: 'c-3', wake_after_min: 1, rule: RULE })).wake, /会叫醒你/);
  done(r1);
  await until(() => calls().length === 2, '第二次喊');
  await web.request({ t: 'uask', id: 'c-3', act: 'choice', choice: '弄好了' });
  await until(() => chat().some(e => e.kind === 'uask_done'), '处理完聊天里记一笔');
  assert.ok(await noLate(), '处理了就不叫');
  console.log('✔ 有规矩：话带着卡片进聊天；到点没处理叫醒 Awen 再喊；处理了聊天里记一笔、不再叫');

  // 3) 系统直接挂的授权没经过她：叫她看一眼，只看一次
  ev(t1.sid, { kind: 'awen_ask', id: 'c-4', ask: 'auth', title: '点授权', url: 'https://t.example', code: 'BB22', expiresInSec: 600 });
  const r2 = await agent.take('sup_run', m => m.trigger === 'user' && /还没定要不要/.test(m.prompt));
  assert.match(r2.prompt, /点授权/);
  done(r2);
  assert.ok(await noLate(1500), '看过了不再看');
  await web.request({ t: 'uask', id: 'c-4', act: 'choice', choice: '弄好了' });
  console.log('✔ 有时效、系统直接挂出的卡片：叫 Awen 看一眼，只一次');

  // 她自己挂的、漏写了多久再看：补叫她看一次
  await ask(t1, 'c-6', '插上测试手机', {});
  const r6 = await agent.take('sup_run', m => m.trigger === 'user' && /还没定要不要/.test(m.prompt));
  assert.match(r6.prompt, /插上测试手机/);
  await refuse(r6, 'post_message', { title: '手机还没插', ask: 'c-6', rule: REVIEW }, /规矩写的是 30 分钟/);
  done(r6);
  assert.ok(await noLate(1500), '只补一次');
  await web.request({ t: 'uask', id: 'c-6', act: 'choice', choice: '弄好了' });
  console.log('✔ Awen 挂卡时漏写多久再看：补叫她看一次；规矩写的时间没到，喊不出去');

  // 4) 重启：没到点的不丢；到点只叫一次；那一轮没跑成的过会儿再叫
  const t2 = await open('订单系统');
  await ask(t2, 'c-5', '验收订单页', { wake_after_min: 2, rule: REVIEW });
  await sleep(600);
  assert.equal(calls().length, 2, '只挂叫醒没写 tell：不进聊天');
  relay.kill(); await new Promise(r => relay.once('exit', r)); await sleep(2800);
  boot(); await online();
  const r3 = await late();
  assert.match(r3.prompt, /验收订单页/);
  done(r3, false);
  const r4 = await late(); done(r4, false);
  const r5 = await until(() => { const i = agent.msgs.findIndex(m => m.t === 'sup_run' && /用户还没处理/.test(m.prompt)); return i >= 0 && agent.msgs.splice(i, 1)[0]; }, '没跑成的过会儿再叫', 600);
  done(r5);
  assert.ok(await noLate(), '跑成了就不重复');
  await web.request({ t: 'uask', id: 'c-5', act: 'choice', choice: '弄好了' });
  console.log('✔ relay 重启：到点的叫醒不丢、不重复；那一轮没跑成的过会儿再叫');

  // 5) 定规矩：做不到的当场说，不写进规矩；做到一部分的照记、说清差什么
  web.send({ t: 'sup_send', text: '记住：卡片十分钟没点就给我打电话' });
  const s1 = await agent.take('sup_run', m => m.trigger === 'user' && /打电话/.test(m.prompt));
  const rule1 = { scope: 'global', text: '卡片十分钟没点就给我打电话' };
  const first = await call(s1, 'remember', rule1);
  assert.equal(first.ok, false); assert.ok(first.abilities.some(x => /打电话/.test(x)));
  assert.equal((await call(s1, 'remember', { ...rule1, needs: 'system', support: 'none', gap: '我打不了电话，最多到聊天里喊你、推送到手机' })).saved, false);
  await call(s1, 'post_message', { title: '电话这条我办不到' });
  done(s1);
  const g = await until(() => chat().find(e => /办不到/.test(e.text)), '回话');
  assert.match(g.text, /现在做不到，先没记进规矩：我打不了电话/);
  assert.ok(!JSON.stringify(await web.request({ t: 'mem_get' })).includes('打电话'), '没写进规矩');
  web.send({ t: 'sup_send', text: '记住：卡片没点就发短信并在聊天里喊我' });
  const s2 = await agent.take('sup_run', m => m.trigger === 'user' && /发短信/.test(m.prompt));
  await call(s2, 'remember', { scope: 'global', text: '卡片没点就发短信并在聊天里喊我', needs: 'system', support: 'part', gap: '发不了短信，聊天里喊你可以' });
  done(s2);
  await until(() => chat().some(e => /只能做到一部分：发不了短信/.test(e.text)), '她一句没说，系统也照样告诉用户');
  assert.ok(JSON.stringify(await web.request({ t: 'mem_get' })).includes('发短信'));
  web.send({ t: 'sup_send', text: '记住：回复里别用英文' });
  const s3 = await agent.take('sup_run', m => m.trigger === 'user' && /别用英文/.test(m.prompt));
  assert.equal((await call(s3, 'remember', { scope: 'global', text: '回复里别用英文', needs: 'habit' })).ok, true);
  done(s3);
  console.log('✔ 定规矩：做不到的当场说、不写进规矩；做到一部分的照记并说清；说话习惯直接记');
} finally {
  relay.kill();
  await sleep(300);
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
