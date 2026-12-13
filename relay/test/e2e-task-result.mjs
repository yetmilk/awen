// 端到端：秘书替你开的事项有结果了 → 结果自动回到秘书聊天；后台协调轮里的大事 → 秘书主动告诉你。
// 真 relay + 假 agent / 假网页 / 假手机（只验证流程，不跑模型）：
// 1. 你在秘书聊天里问 → 秘书 create_task → 负责 AI 知道要写完整结果 → mark_done 带 answer（很长的步骤）
//    → 秘书聊天里一条“「X」有结果了”（完整步骤不截半、附事项卡片），只推一次（点了进秘书聊天），秘书 read_task 也拿得到完整结果
// 2. 旧版负责 AI（mark_done 没有 answer）：取它最后在事项里说的话当完整结果
// 3. 办不成（ok: false）→ “「X」办不成”
// 4. 你自己在网页上开的事项：照旧只推“做完了”，秘书聊天里不发
// 5. 负责 AI tell_secretary 发现 bug → 秘书后台协调轮 alert_user → 秘书聊天 + 推送；同一件事不重复发
// 6. 你在秘书聊天里交代的事项，后来又被 assign_help 指派去帮别的事项：finish_help 照常回给求助的事项，关闭时结果照样回秘书聊天
// 用法（在仓库根目录）：node relay/test/e2e-task-result.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent
const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'done_mark'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

// 假手机：收推送帧
const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const pushes = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { if (m.t === 'push') pushes.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r));
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));

const supMsgs = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
const waitSup = async (pred, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = supMsgs().find(pred); if (e) return e; await sleep(30); } throw new Error('等不到秘书聊天里的 ' + what + '\n' + log.slice(-1500)); };
const leadRun = (id, trigger) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id && (!trigger || m.trigger === trigger);

/** 你在秘书聊天里说一句，秘书开事项；返回 [事项 id, 负责 AI 第一轮] */
async function askSecretary(text, title) {
  csend({ t: 'sup_send', text });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮');
  const ct = await call(sec.roundId, 'create_task', { title, text });
  check(ct.ok, `秘书开事项「${title}」`, ct.error);
  done(sec.roundId);
  const run = await waitFor(leadRun(ct.data.taskId), `「${title}」负责 AI 第一轮`);
  return [ct.data.taskId, run];
}

const STEPS = ['## 新增电脑的步骤', ...Array.from({ length: 30 }, (_, i) => `${i + 1}. 第 ${i + 1} 步：在设置页的“电脑”里点“添加电脑”，把显示的安装命令复制到新电脑的终端运行，等它连上`), '最后：新电脑出现在电脑列表里就成了（这一句在最后，不能被截掉）'].join('\n');

try {
  csend({ t: 'sup_presence', present: false });
  await sleep(100);

  // ---------- 1. 秘书替你开的查询事项：mark_done 带 answer → 完整结果回到秘书聊天，只推一次 ----------
  const [A, runA] = await askSecretary('现在新增电脑怎么新增？', '查清：Awen 怎么新增电脑');
  check(/这个事项是用户在秘书聊天里交代 \/ 问的/.test(runA.prompt) && /answer/.test(runA.prompt), '负责 AI 的输入里说明要把完整结果写进 answer');
  const before = pushes.length;
  let r = await call(runA.roundId, 'mark_done', { result: '已查清新增电脑的步骤', answer: STEPS });
  check(r.ok && /已经发回秘书聊天/.test(r.data?.note ?? ''), 'mark_done 成功，告诉负责 AI 结果已发回秘书聊天', r.error ?? r.data?.note);
  done(runA.roundId);
  const mA = await waitSup((e) => e.result === A, '事项 A 的结果');
  check(mA.title === '「查清：Awen 怎么新增电脑」有结果了', '开头一句标明是哪个事项', mA.title);
  check(mA.detail.includes(STEPS) && /不能被截掉/.test(mA.text), `完整步骤都在（${STEPS.length} 字，不截半）`);
  check(mA.taskCards?.[0] === A && mA.alert, '附事项卡片、秘书入口亮红点');
  await sleep(400);
  const pA = pushes.slice(before);
  check(pA.length === 1 && /有结果了/.test(pA[0].title) && pA[0].url === '/#/sup', '只推一次（点了进秘书聊天），不再另推“做完了”', JSON.stringify(pA.map((p) => [p.title, p.url])));

  // 秘书读这个事项：拿到完整结果
  csend({ t: 'sup_send', text: '那个新增电脑的结果呢' });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮 2');
  check(/系统发的事项结果/.test(sec.prompt) && sec.prompt.includes('不能被截掉'), '秘书下一轮的输入里有完整结果（标着系统发的，不截半）');
  r = await call(sec.roundId, 'read_task', { taskId: A });
  check(r.ok && r.data.fullResult === STEPS && r.data.result === '已查清新增电脑的步骤', 'read_task 带完整结果', JSON.stringify(r.data).slice(0, 300));
  done(sec.roundId);

  // ---------- 2. 旧版负责 AI：没有 answer，取它最后在事项里说的话 ----------
  const [B, runB] = await askSecretary('Awen 的日志在哪看？', '查清：日志在哪');
  const said = '日志在这两处：\n1. 电脑端：~/.errand/logs/agent.log\n2. 中继：服务器上 journalctl -u errand-relay\n看最近的用 tail -f。';
  r = await call(runB.roundId, 'say', { text: said });
  check(r.ok, '负责 AI 在事项里回答', r.error);
  r = await call(runB.roundId, 'mark_done', { result: '已查清日志位置' });
  check(r.ok, '旧版 mark_done（没有 answer）', r.error);
  done(runB.roundId);
  const mB = await waitSup((e) => e.result === B, '事项 B 的结果');
  check(mB.detail.includes('journalctl -u errand-relay') && mB.detail.includes('tail -f'), '取负责 AI 最后说的话当完整结果', mB.detail);

  // ---------- 3. 办不成 ----------
  const [C, runC] = await askSecretary('帮我查下公司 VPN 的密码', '查 VPN 密码');
  r = await call(runC.roundId, 'mark_done', { result: '查不到：密码不在任何电脑上', ok: false, answer: '翻了家里Mac 上的配置和钥匙串都没有。建议问 IT 要。' });
  check(r.ok, '办不成也能 mark_done（ok: false）', r.error);
  done(runC.roundId);
  const mC = await waitSup((e) => e.result === C, '事项 C 的结果');
  check(/「查 VPN 密码」办不成/.test(mC.title) && /问 IT 要/.test(mC.detail), '秘书聊天里写“办不成”和建议', mC.title);
  await sleep(300);
  check(pushes.some((p) => /办不成/.test(p.title) && p.url === '/#/sup'), '推送“办不成”');

  // ---------- 4. 你自己在网页上开的事项：照旧只推“做完了”，秘书聊天里不发 ----------
  const c = await creply({ t: 'task_create', title: '自己开的', lead: true, text: '改个按钮' });
  const D = c.data?.task?.id ?? c.task?.id;
  const runD = await waitFor(leadRun(D), 'D 第一轮');
  check(!/这个事项是用户在秘书聊天里交代/.test(runD.prompt), '网页上开的事项不要求写 answer');
  r = await call(runD.roundId, 'mark_done', { result: '按钮改好了' });
  check(r.ok, 'D 标做完', r.error);
  done(runD.roundId);
  await sleep(500);
  check(!supMsgs().some((e) => e.result === D), '秘书聊天里不发');
  check(pushes.some((p) => /「自己开的」做完了/.test(p.title) && /\/#\/t\//.test(p.url)), '照旧推“做完了”（点了进事项）');

  // ---------- 5. 大事：负责 AI tell_secretary → 秘书 alert_user → 秘书聊天 + 推送；同一件事不重复 ----------
  const c2 = await creply({ t: 'task_create', title: '修推送', lead: true, text: '修推送' });
  const E = c2.data?.task?.id ?? c2.task?.id;
  const runE = await waitFor(leadRun(E), 'E 第一轮');
  r = await call(runE.roundId, 'tell_secretary', { text: '发现 Awen 的 bug：事项结果没有发回秘书聊天' });
  check(r.ok, 'tell_secretary', r.error);
  done(runE.roundId);
  let relayRound = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'relay', '秘书后台协调轮');
  check(/alert_user/.test(relayRound.prompt), '后台协调轮的输入里说明可以 alert_user');
  const pb = pushes.length;
  r = await call(relayRound.roundId, 'alert_user', { title: 'Awen 有 bug：结果没回秘书聊天', detail: '事项「修推送」发现的。影响：查询结果看不到。建议先修。', taskId: E, key: 'errand-result-lost' });
  check(r.ok, 'alert_user 发出', r.error);
  r = await call(relayRound.roundId, 'alert_user', { title: '另一件事', key: 'other' });
  check(!r.ok && /一轮最多/.test(r.error), '一轮只能发一条', r.error);
  r = await call(relayRound.roundId, 'note_for_user', { text: '另一件事' });
  check(r.ok, '别的改用 note_for_user', r.error);
  done(relayRound.roundId);
  const mE = await waitSup((e) => e.urgent, '大事');
  check(/^⚠ Awen 有 bug/.test(mE.title) && mE.taskCards?.[0] === E && /建议先修/.test(mE.detail), '秘书聊天里发了大事（带事项卡片）', JSON.stringify(mE));
  await sleep(300);
  check(pushes.slice(pb).some((p) => /Errand 有 bug/.test(p.title) && p.url === '/#/sup'), '推送了大事');
  // 同一件事再来一次：拦住
  const runE2 = await waitFor(leadRun(E), 'E 再一轮', 3000).catch(() => null);
  if (runE2) done(runE2.roundId);
  csend({ t: 'lead_send', taskId: E, text: '继续' });
  const runE3 = await waitFor(leadRun(E, 'user'), 'E 用户轮');
  await call(runE3.roundId, 'tell_secretary', { text: '那个 bug 还在' });
  done(runE3.roundId);
  relayRound = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'relay', '秘书后台协调轮 2');
  r = await call(relayRound.roundId, 'alert_user', { title: 'bug 还在', key: 'errand-result-lost' });
  check(!r.ok && /已经告诉过用户/.test(r.error), '同一件事不重复发', r.error);
  r = await call(relayRound.roundId, 'alert_user', { title: '换个说法也不行', key: 'new-key', taskId: E });
  check(!r.ok && /12 小时/.test(r.error), '同一个事项 12 小时内不再发', r.error);
  done(relayRound.roundId);
  // 用户轮里不能用
  csend({ t: 'sup_send', text: '你好' });
  const su = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮 3');
  r = await call(su.roundId, 'alert_user', { title: 'x', key: 'y' });
  check(!r.ok, '用户轮里没有 alert_user（直接回答就行）', r.error);
  done(su.roundId);

  // ---------- 6. 秘书聊天里交代的事项被 assign_help 指派去帮别的事项：两边都收到结果 ----------
  const [F, runF] = await askSecretary('帮我把测试服的配置整理一下', '整理测试服配置');
  done(runF.roundId);
  const c3 = await creply({ t: 'task_create', title: '上线新版', lead: true, text: '上线新版' });
  const G = c3.data?.task?.id ?? c3.task?.id;
  const runG = await waitFor(leadRun(G), 'G 第一轮');
  r = await call(runG.roundId, 'ask_for_help', { text: '要先整理好测试服配置' });
  check(r.ok, 'G 求助', r.error);
  done(runG.roundId);
  const sec6 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'relay', '秘书后台协调轮（求助）');
  r = await call(sec6.roundId, 'assign_help', { forTaskId: G, taskId: F, text: '整理完告诉 G' });
  check(r.ok, '秘书把 G 的求助交给 F（assign_help）', r.error);
  done(sec6.roundId);
  const runF2 = await waitFor(leadRun(F), 'F 收到帮忙');
  check(/这个事项是用户在秘书聊天里交代 \/ 问的/.test(runF2.prompt), '被指派帮忙后，F 的输入里仍然要求写完整结果（结果会回秘书聊天）');
  r = await call(runF2.roundId, 'finish_help', { text: '测试服配置整理好了' });
  check(r.ok && r.data.notified?.[0] === '上线新版', 'finish_help 照常回给求助的事项 G', JSON.stringify(r));
  const pf = pushes.length;
  r = await call(runF2.roundId, 'mark_done', { result: '测试服配置已整理', answer: '整理了 3 个配置文件：db.yml、redis.yml、cdn.yml，旧的备份在 backup/ 里。' });
  check(r.ok && /已经发回秘书聊天/.test(r.data?.note ?? ''), 'F mark_done，结果发回秘书聊天', r.error ?? r.data?.note);
  done(runF2.roundId);
  const mF = await waitSup((e) => e.result === F, '事项 F 的结果');
  check(mF.title === '「整理测试服配置」有结果了' && /cdn\.yml/.test(mF.detail) && mF.taskCards?.[0] === F, '秘书聊天里有 F 的完整结果和事项卡片', JSON.stringify(mF).slice(0, 300));
  await sleep(300);
  check(pushes.slice(pf).filter((p) => /整理测试服配置/.test(p.title)).length === 1, 'F 只推一次', JSON.stringify(pushes.slice(pf).map((p) => p.title)));
  const runG2 = await waitFor(leadRun(G, 'relay'), 'G 收到办完的通知');
  check(/测试服配置整理好了/.test(runG2.prompt), 'G 的输入里有 F 的回报');
  done(runG2.roundId);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
