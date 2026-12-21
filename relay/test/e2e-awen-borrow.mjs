// 端到端：Awen 借别人共享的型号回话（真 relay + 假电脑端 / 假网页，不跑模型；relay/src/awenpeer.ts、collaboration.ts awenStart）。
// - admin 把家里Mac 上的 gpt-5.5 长期授权给 friend；friend 一台电脑都没接（本机没有任何订阅）
// - friend 跟 Awen 说话：这一轮发到 admin 的电脑（peer_awen，不是 sup_run），工具调用按 friend 的账号执行，回的话底下标“用 admin 共享的 gpt-5.5 回的”
// - admin 那边只看到今天借了几轮，看不到内容；admin 关了“也给对方的 Awen 用”：friend 的 Awen 说清借不了
// - friend 接上自己的电脑后：没手动选就用自己的；手动选了共享就借；借的那一轮对方撤销了，下一轮平滑换回自己的
// 用法（在仓库根目录）：node relay/test/e2e-awen-borrow.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const FEATURES = ['peer_tools_v1', 'peer_awen_v1', 'providers', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'];
const msgs = [], agents = {};
async function connect(id, name, projects, token = 'agtok-123456', features = FEATURES) {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${token}`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push({ ...m, _on: name });
    if (m.reqId && m.t !== 'sup_run' && m.t !== 'sup_reply') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects, running: [], features }));
  agents[name] = a;
  await sleep(150);
  return a;
}
const post = async (route, body, token) => (await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) })).json();
const take = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const none = async (pred, ms = 800) => { await sleep(ms); return !msgs.some(pred); };
let rq = 0;
async function web(token) {
  const c = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`);
  const got = [];
  c.onmessage = (e) => got.push(JSON.parse(e.data));
  await new Promise((r) => (c.onopen = r));
  await sleep(200);
  return {
    got, close: () => c.close(),
    send: (m) => c.send(JSON.stringify(m)),
    req: async (m) => { const reqId = `r${++rq}`; c.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 150; i++) { const x = got.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); },
    evs: () => got.flatMap((m) => (m.t === 'event' ? [m.event] : m.t === 'events' ? m.events ?? [] : [])),
    sup: () => got.filter((m) => m.t === 'supervisor' || (m.t === 'state' && m.supervisor)).at(-1)?.supervisor,
    peer: () => got.filter((m) => (m.t === 'peer_view' || m.t === 'state') && m.peer).at(-1)?.peer,
  };
}
const peerCall = (home, turn, call, tool, args) => home.send(JSON.stringify({ t: 'peer_call', turn, call, tool, args }));

try {
  const home = await connect('home', '家里Mac', [{ id: 'h1', name: 'other', path: '/tmp/other', isGit: true }]);
  home.send(JSON.stringify({ t: 'providers', providers: [
    { id: 'openai', label: 'OpenAI', ready: true, models: [{ provider: 'openai', source: 'codex_cache', at: 1, models: [{ id: 'gpt-5.5', kind: 'text' }] }] },
  ] }));
  await sleep(200);
  const login = await post('login', { username: 'admin', password: 'pw123456' });
  const invite = await post('admin/invites', {}, login.token);
  const member = await post('signup', { invite: invite.token, username: 'friend', password: 'friend-pw-1' });
  const admin = await web(login.token);
  const g = await admin.req({ t: 'peer_offer', member: 'friend', machineId: 'home', model: 'gpt-5.5', authorization: 'until_revoked' });
  check(g.ok !== false && !g.error, 'admin 长期授权 gpt-5.5 给 friend', JSON.stringify(g));
  const offerId = g.data?.id;

  // 1. friend 一台电脑都没接：Awen 借 admin 的型号回话
  const friend = await web(member.token);
  await sleep(200);
  check(friend.sup()?.online === true, 'friend 没接电脑，但有共享可借：Awen 显示在线', JSON.stringify(friend.sup()));
  friend.send({ t: 'sup_send', text: '你好，帮我看看有啥事' });
  const run = await take((m) => m.t === 'peer_awen', '借来的一轮发到 admin 的电脑');
  check(run._on === '家里Mac' && run.trigger === 'user' && run.model === 'gpt-5.5', '这一轮发到授权方电脑（peer_awen、gpt-5.5、聊天轮）', JSON.stringify({ on: run._on, t: run.trigger, m: run.model }));
  check(run.prompt.includes('你好，帮我看看有啥事') && !!run.nonce, '输入里是 friend 的消息，带不可信数据标记', run.prompt.slice(0, 200));
  check(!msgs.some((m) => m.t === 'sup_run' || m.t === 'peer_prepare'), '没有 sup_run，也没有项目电脑（peer_prepare）');
  await sleep(200);
  check(/借用 admin 共享的 gpt-5\.5/.test(JSON.stringify(friend.sup()?.borrowing)) || friend.sup()?.borrowing?.owner === 'admin', '顶栏状态：借用 admin 共享的 gpt-5.5', JSON.stringify(friend.sup()?.borrowing));
  // 工具按 friend 的账号执行：list_tasks 是 friend 的（空）
  peerCall(home, run.turn, 'c1', 'list_tasks', {});
  const r1 = await take((m) => m.t === 'peer_reply' && m.call === 'c1', '工具结果回到模型电脑');
  check(!r1.error && /"tasks"|\[\]/.test(r1.text), 'list_tasks 在 relay 上按 friend 执行，结果回给模型', r1.text.slice(0, 200));
  // 项目工具（读文件）不在 Awen 的工具表里：这一轮直接停
  peerCall(home, run.turn, 'c2', 'post_message', { title: '你好，现在没有在办的事项' });
  const r2 = await take((m) => m.t === 'peer_reply' && m.call === 'c2', 'post_message 结果');
  check(!r2.error, 'post_message 发出去了', r2.text);
  await sleep(200);
  const said = friend.evs().filter((e) => e.kind === 'sup_msg' && e.title === '你好，现在没有在办的事项').at(-1);
  check(said?.via === '用 admin 共享的 gpt-5.5 回的', 'friend 聊天里有这句，底下标“用 admin 共享的 gpt-5.5 回的”', JSON.stringify(said));
  check(!admin.evs().some((e) => e.kind === 'sup_msg' && e.title === '你好，现在没有在办的事项'), 'admin 自己的 Awen 聊天里没有 friend 的内容');
  home.send(JSON.stringify({ t: 'peer_end', turn: run.turn, text: '' }));
  await sleep(300);
  check(friend.sup()?.running === false, '模型电脑说完了：这一轮结束', JSON.stringify(friend.sup()?.running));
  const out = admin.peer()?.outgoing?.find((o) => o.id === offerId);
  check(out?.awenToday === 1 && !JSON.stringify(admin.peer()).includes('帮我看看'), 'admin 只看到今天借了 1 轮，看不到内容', JSON.stringify(out));

  // 2. 越权：再开一轮，模型电脑想调项目工具（read_file）→ 这一轮停，friend 收到没办成
  friend.send({ t: 'sup_send', text: '再说一句' });
  const run2 = await take((m) => m.t === 'peer_awen', '第二轮');
  peerCall(home, run2.turn, 'x1', 'read_file', { path: '/etc/passwd' });
  const cancel = await take((m) => m.t === 'peer_cancel' && m.turn === run2.turn, '越权调用后停掉这一轮');
  check(!!cancel, '模型电脑调项目工具 read_file：这一轮被停掉');
  // 停掉后会补一轮（还是借的），这次正常收尾
  const run3 = await take((m) => m.t === 'peer_awen', '补的一轮');
  home.send(JSON.stringify({ t: 'peer_end', turn: run3.turn, text: '好的，收到。' }));
  await sleep(300);
  check(friend.evs().some((e) => e.kind === 'sup_msg' && e.text === '好的，收到。' && e.via), '补的那一轮回了话（最后一段话也标着借来的）');

  // 3. admin 关了“也给对方的 Awen 用”：friend 的 Awen 借不了，说清原因
  const off = await admin.req({ t: 'peer_awen_allow', ids: [offerId], allow: false });
  check(off.ok !== false && !off.error, 'admin 关掉“也给对方的 Awen 用”', JSON.stringify(off));
  await sleep(200);
  friend.send({ t: 'sup_send', text: '在吗' });
  check(await none((m) => m.t === 'peer_awen'), '关了之后不再借');
  const note = friend.evs().filter((e) => e.kind === 'notice').at(-1);
  check(/没开放给你的 Awen 用/.test(note?.text ?? ''), '聊天里说清：别人共享的也借不了（对方没开放）', note?.text);
  await admin.req({ t: 'peer_awen_allow', ids: [offerId], allow: true });

  // 4. friend 接上自己的电脑：没手动选就用自己的（之前留着的“在吗”由自己的电脑回）
  const computer = await post('machines', { machineId: 'work', machineName: 'work' }, member.token);
  await connect('work', '公司Mac', [{ id: 'app', name: 'app', path: '/tmp/app', isGit: true }], computer.token);
  const own = await take((m) => m.t === 'sup_run' && m.trigger === 'user', '自己的电脑跑 Awen');
  check(own._on === '公司Mac', '接上自己的电脑后：没手动选就用自己的', own._on);
  agents['公司Mac'].send(JSON.stringify({ t: 'sup_done', roundId: own.roundId, ok: true, text: '' }));
  await sleep(300);

  // 5. 手动选共享：每轮借它（即使自己的能用）
  const pin = await friend.req({ t: 'set_supervisor', model: 'peer:' + offerId });
  check(pin.ok !== false && !pin.error, '在 Awen 的模型里选“来自 admin”的 gpt-5.5', JSON.stringify(pin));
  await sleep(200);
  check(friend.sup()?.settings?.peerModel === offerId, '设置里记着选的共享', JSON.stringify(friend.sup()?.settings));
  friend.send({ t: 'sup_send', text: '用共享的回我' });
  const run4 = await take((m) => m.t === 'peer_awen', '手动选了共享：借');
  check(run4._on === '家里Mac' && await none((m) => m.t === 'sup_run', 300), '手动选了共享：发到 admin 的电脑，不用自己的');
  // 借着的这一轮 admin 撤销了：这一轮停，下一轮平滑换回自己的电脑
  await admin.req({ t: 'peer_revoke', id: offerId });
  const back = await take((m) => m.t === 'sup_run' && m.trigger === 'user', '撤销后换回自己的', 8000);
  check(back._on === '公司Mac', '对方撤销：这条消息改由自己的电脑接着回', back._on);
  await sleep(200);
  check(friend.evs().some((e) => e.kind === 'notice' && /共享已经没了|用不了/.test(e.text) && /自己的/.test(e.text)), '聊天里说一句：选的共享用不了，这轮先用自己的', JSON.stringify(friend.evs().filter((e) => e.kind === 'notice').map((e) => e.text)));
  agents['公司Mac'].send(JSON.stringify({ t: 'sup_done', roundId: back.roundId, ok: true, text: '' }));
  // 文案里没有旧词
  const texts = friend.evs().filter((e) => e.kind === 'notice' || e.via).map((e) => (e.text ?? '') + (e.via ?? '')).join('\n');
  check(!/工人|派活/.test(texts), '提示文案里没有“工人”“派活”', texts);
  admin.close(); friend.close();
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
for (const a of Object.values(agents)) try { a.close(); } catch {}
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
