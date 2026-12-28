// 端到端：Awen 自起（by: self）事项只要用户本人直接参与对话，后续提问直接进「待你处理」（不再绕道「等 Awen 定」）；
// 用户从未直接参与过的，仍保持原有「先归 Awen 定」保护。同时覆盖普通对话、代码项目、聊天转话、重启持久化与旧 held 自愈。
// 用法（在仓库根目录）：node relay/test/e2e-starter-user-joined.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const RELAY = process.argv[2] ?? 'relay';
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-starter-joined-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });

let ok = 0, bad = 0;
const check = (cond, name, extra) => {
  if (cond) { ok++; console.log('✔', name); }
  else { bad++; console.log('✘', name, extra ?? ''); }
};

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship', 'mem', 'sec_handled', 'readonly_query', 'manager', 'quick_back', 'awen_ask'];

async function startRig(port, judgeRef) {
  const env = {
    ...process.env,
    PORT: String(port),
    DATA_DIR: data,
    RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-123456',
    SECRETARY_RELAY_DELAY_MS: '100',
    AWEN_PATROL_MS: '300',
    AWEN_PATROL_FRESH_MS: '300000',
    AWEN_RETRY_MS: '500',
    AWEN_REWAKE_MS: '1500',
    AWEN_FALLBACK_MS: '9000',
    AASK_FALLBACK_MS: '1500',
    AASK_OWN_RETRY_MS: '300',
    AASK_TICK_MS: '200',
    AUTO_UPDATE_AGENTS: '0',
  };
  const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(150); } }

  const msgs = [], judged = [], replies = new Map();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    if (m.t === 'sup_run' && m.trigger === 'manager') {
      const input = JSON.parse(m.prompt);
      judged.push(input);
      const d = judgeRef.fn(input);
      if (d) ws.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify(d) }));
      return;
    }
    msgs.push(m);
    if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (ws.onopen = r));
  ws.send(JSON.stringify({
    t: 'hello',
    machine: { id: 'mac', name: '家里Mac' },
    projects: [
      { id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true },
      { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true },
    ],
    running: [],
    features: FEATURES,
  }));
  await sleep(200);

  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
  })).json();
  const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const cmsgs = [];
  client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
  await new Promise((r) => (client.onopen = r));
  await sleep(150);

  let rq = 0;
  const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
  const done = (roundId, text = '') => ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text }));
  const ev = (sid, event) => ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
  const csend = (m) => client.send(JSON.stringify(m));
  const waitFor = async (pred, what, ms = 6000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const m = msgs.find(pred);
      if (m) { msgs.splice(msgs.indexOf(m), 1); return m; }
      await sleep(30);
    }
    throw new Error(`等不到 ${what}\n${log.slice(-2500)}`);
  };
  const until = async (f, ms = 4000) => { const t0 = Date.now(); for (;;) { const v = f(); if (v || Date.now() - t0 > ms) return v; await sleep(30); } };
  const task = (sid) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks?.find((t) => t.sessionIds?.includes(sid));
  const sess = (id) => {
    for (let i = cmsgs.length - 1; i >= 0; i--) {
      const m = cmsgs[i];
      if (m.t === 'session' && m.session.id === id) return m.session;
      if (m.t === 'state' && Array.isArray(m.sessions)) {
        const hit = m.sessions.find((x) => x.id === id);
        if (hit) return hit;
      }
    }
  };
  const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
  const isRun = (m) => m.t === 'run';
  const report = (sid, r, text = '') => { ev(sid, { kind: 'status', state: 'running' }); if (text) ev(sid, { kind: 'text', text }); ev(sid, { kind: 'report', ...r }); ev(sid, { kind: 'status', state: 'idle' }); };
  const stop = async () => { ws.close(); client.close(); relay.kill(); await sleep(300); };

  return { relay, ws, client, msgs, judged, cmsgs, call, done, ev, csend, waitFor, until, task, sess, secUser, isRun, report, stop, log: () => log };
}

const judgeRef = { fn: () => ({ action: 'none' }) };
let rig = await startRig(await freePort(), judgeRef);

async function openSelfTask(title, project) {
  rig.csend({ t: 'sup_send', text: `聊聊 ${title}` });
  const r = await rig.waitFor(rig.secUser, `Awen 轮 (${title})`);
  const res = await rig.call(r.roundId, 'create_task', {
    title, goal: title, text: `原事项锁死，自动续开：${title}`, ...(project ? { project } : {}), by: 'self', why: '原事项锁死自动续开',
  });
  if (!res.ok) throw new Error('create_task 失败: ' + JSON.stringify(res));
  rig.done(r.roundId);
  const run = await rig.waitFor(rig.isRun, `开事项 ${title}`);
  await rig.until(() => rig.task(run.sessionId));
  return { sid: run.sessionId, taskId: res.data.taskId };
}

try {
  // 1. 普通对话（project.chat）里 Awen 以 by: self 自动续开（对应线上 #827 场景）
  //    1a. 用户从未参与前：执行 AI 提问先归 Awen 定（pending.held = true）
  judgeRef.fn = () => ({ action: 'none' });
  const chatTask = await openSelfTask('续聊晋升答辩v2内容与讲法');
  check(rig.task(chatTask.sid)?.starter?.by === 'awen', '普通对话续开事项记成 by: awen', JSON.stringify(rig.task(chatTask.sid)?.starter));

  rig.report(chatTask.sid, { status: 'needs_decision', text: '第一页大纲先这样吗？', options: ['可以', '改一下'] });
  await rig.until(() => rig.sess(chatTask.sid)?.pending?.held === true);
  check(rig.sess(chatTask.sid)?.pending?.held === true, '用户未参与前：普通对话自起事项提问先归「等 Awen 定」');
  check(rig.task(chatTask.sid)?.board?.on === 'awen', '用户未参与前：看板归 Awen', JSON.stringify(rig.task(chatTask.sid)?.board));

  //    1b. 用户本人在事项页直接发言（哪怕是短回复“好”，不进 pageTalk 也要生效！）
  rig.csend({ t: 'send', sessionId: chatTask.sid, text: '好' });
  await rig.waitFor((m) => rig.isRun(m) && m.sessionId === chatTask.sid, '用户短回复发给执行 AI');
  rig.csend({ t: 'send', sessionId: chatTask.sid, text: '第 2 页把核心数据标粗再出实图' });
  // 先结束上一轮让排队消息发出
  rig.report(chatTask.sid, { status: 'done', text: '收到' });
  await rig.waitFor((m) => rig.isRun(m) && m.sessionId === chatTask.sid, '用户第二句发给执行 AI');

  //    1c. 随后执行 AI 出完实图停下来向用户提问：直接进「待你处理」，不经「等 Awen 定」，也不再叫 manager
  const jBeforeChat = rig.judged.length;
  rig.report(chatTask.sid, { status: 'needs_decision', text: '第 2 页实图出好了，你看可以定稿吗？', options: ['可以，下一页', '再改一下'] });
  await rig.until(() => rig.sess(chatTask.sid)?.pending?.text?.includes('第 2 页实图出好了'));
  await sleep(400);
  check(rig.sess(chatTask.sid)?.pending && !rig.sess(chatTask.sid).pending.held, '用户参与后：普通对话自起事项提问直接进「待你处理」（无 held）', JSON.stringify(rig.sess(chatTask.sid)?.pending));
  check(rig.task(chatTask.sid)?.board?.on === 'user', '用户参与后：看板直接归「等你」', JSON.stringify(rig.task(chatTask.sid)?.board));
  check(rig.judged.length === jBeforeChat, '用户参与后的普通对话事项不再绕道叫 Awen 判断轮', rig.judged.length - jBeforeChat);

  //    1d. 后续做完一轮（非 goalDone）：普通对话不再显示「等 Awen 看下一步」
  rig.csend({ t: 'send', sessionId: chatTask.sid, text: '可以，下一页' });
  await rig.waitFor((m) => rig.isRun(m) && m.sessionId === chatTask.sid, '用户确认下一页');
  rig.report(chatTask.sid, { status: 'done', text: '第 3 页要点已整理好' });
  await sleep(400);
  check(rig.task(chatTask.sid)?.board?.on === 'next', '用户参与后的普通对话做完一轮：看板写等你接着说，不再等 Awen', JSON.stringify(rig.task(chatTask.sid)?.board));

  // 2. 代码项目（有 handoff）里 Awen 以 by: self 自起
  //    2a. 用户未参与前：Awen 自己 continue 推了一轮，用户仍未参与 -> 下一轮提问仍归「等 Awen 定」
  judgeRef.fn = (input) => (input.question ? { action: 'continue', text: '按默认改', reason: '技术细节' } : { action: 'none' });
  const projTask = await openSelfTask('自起代码巡检', 'proj');
  rig.report(projTask.sid, { status: 'needs_decision', text: '日志级别用 info 还是 debug？', options: ['info', 'debug'] });
  await rig.waitFor((m) => rig.isRun(m) && m.sessionId === projTask.sid, 'Awen 自动推第一轮');

  judgeRef.fn = () => ({ action: 'none' });
  rig.report(projTask.sid, { status: 'needs_decision', text: '要不要清旧缓存？', options: ['清', '留着'] });
  await rig.until(() => rig.sess(projTask.sid)?.pending?.held === true);
  check(rig.sess(projTask.sid)?.pending?.held === true, '代码项目自起事项仅 Awen 推过、用户未参与：仍先归「等 Awen 定」');

  //    2b. 用户本人在事项页直接发言接管 -> 后续提问（needs_decision 与 blocked）直接进「待你处理」
  rig.csend({ t: 'send', sessionId: projTask.sid, text: '先留着，另外帮我看下配置项' });
  await rig.waitFor((m) => rig.isRun(m) && m.sessionId === projTask.sid, '用户接管代码事项');

  const jBeforeProj = rig.judged.length;
  rig.report(projTask.sid, { status: 'needs_decision', text: '配置项要改成环境变量还是配置文件？', options: ['环境变量', '配置文件'] });
  await rig.until(() => rig.sess(projTask.sid)?.pending?.text?.includes('环境变量'));
  await rig.until(() => rig.judged.length > jBeforeProj);
  await sleep(300);
  const lastJudged = rig.judged.at(-1);
  check(rig.sess(projTask.sid)?.pending && !rig.sess(projTask.sid).pending.held, '代码项目用户参与后：needs_decision 直接进「待你处理」（无 held）', JSON.stringify(rig.sess(projTask.sid)?.pending));
  check(rig.task(projTask.sid)?.board?.on === 'user', '代码项目用户参与后：看板直接归「等你」', JSON.stringify(rig.task(projTask.sid)?.board));
  check(/用户本人已直接参与对话/.test(lastJudged?.startedBy ?? '') && !/先归你|用户没交代过/.test(lastJudged?.startedBy ?? ''), '代码项目用户参与后：Awen 判断上下文如实标明用户已参与、不附 HELD_NOTE', lastJudged?.startedBy);

  //    2c. blocked 提问也直接进「待你处理」（不 held）
  rig.csend({ t: 'send', sessionId: projTask.sid, text: '用环境变量' });
  await rig.waitFor((m) => rig.isRun(m) && m.sessionId === projTask.sid, '用户选环境变量');
  judgeRef.fn = () => ({ action: 'ask', question: '请提供测试环境密钥', options: ['我已提供'], reason: '需用户提供密钥' });
  rig.report(projTask.sid, { status: 'blocked', text: '缺少测试环境密钥', options: ['我已提供'] });
  await rig.until(() => rig.sess(projTask.sid)?.pending?.text?.includes('密钥'));
  check(rig.sess(projTask.sid)?.pending && !rig.sess(projTask.sid).pending.held, '代码项目用户参与后：blocked 直接进「待你处理」（无 held）', JSON.stringify(rig.sess(projTask.sid)?.pending));

  // 3. 通过主聊天 relay_to_task（带用户本人原话）参与的自起事项：后续提问也直接进「待你处理」
  judgeRef.fn = () => ({ action: 'none' });
  const relayTask = await openSelfTask('自起性能排查', 'proj');
  rig.report(relayTask.sid, { status: 'done', text: '初步排查完接口耗时' });
  await sleep(150);
  rig.csend({ t: 'sup_send', text: '把性能排查顺便看看首屏耗时' });
  const rRelay = await rig.waitFor(rig.secUser, 'Awen 转话轮');
  const rr = await rig.call(rRelay.roundId, 'relay_to_task', { taskId: relayTask.taskId, text: '用户让你顺便看下首屏耗时' });
  rig.done(rRelay.roundId);
  check(rr.ok && rr.data?.delivered, '主聊天 relay_to_task 成功转达用户原话', JSON.stringify(rr));
  await rig.waitFor((m) => rig.isRun(m) && m.sessionId === relayTask.sid, '转话发给执行 AI');
  rig.report(relayTask.sid, { status: 'needs_decision', text: '首屏图片要不要改成懒加载？', options: ['改', '先不改'] });
  await rig.until(() => rig.sess(relayTask.sid)?.pending?.text?.includes('懒加载'));
  await sleep(300);
  check(rig.sess(relayTask.sid)?.pending && !rig.sess(relayTask.sid).pending.held, '经主聊天 relay_to_task 参与后：后续提问直接进「待你处理」（无 held）', JSON.stringify(rig.sess(relayTask.sid)?.pending));

  // 4. 重启 relay 持久化验证 + 旧存盘 held 自愈验证（模拟 #827 在上线前已经落在磁盘上）
  await rig.stop();
  // 人为把 projTask 的 pending 标成 held: true（模拟旧版本留下的卡）
  const sessFile = path.join(data, 'sessions.json');
  const sj = JSON.parse(fs.readFileSync(sessFile, 'utf8'));
  const arr = Array.isArray(sj) ? sj : sj.sessions ?? Object.values(sj);
  const ps = arr.find((x) => x.id === projTask.sid);
  if (!ps?.pending) throw new Error('预期 projTask 在重启前有 pending');
  ps.pending.held = true;
  fs.writeFileSync(sessFile, JSON.stringify(sj));

  rig = await startRig(await freePort(), judgeRef);
  check(await rig.until(() => rig.sess(projTask.sid)?.pending && !rig.sess(projTask.sid).pending.held, 5000), '重启自愈：上线前遗留的已参与自起事项 held 卡自动放进「待你处理」');

  // 重启后普通对话自起事项再次提问，仍直接进「待你处理」
  rig.report(chatTask.sid, { status: 'needs_decision', text: '重启后的第 4 页实图可以吗？', options: ['可以', '要改'] });
  await rig.until(() => rig.sess(chatTask.sid)?.pending?.text?.includes('第 4 页实图'));
  await sleep(300);
  check(rig.sess(chatTask.sid)?.pending && !rig.sess(chatTask.sid).pending.held, '重启持久化：普通对话自起事项后续提问仍直接进「待你处理」', JSON.stringify(rig.sess(chatTask.sid)?.pending));
} catch (err) {
  bad++;
  console.log('✘ 异常', err.message);
} finally {
  await rig.stop();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
