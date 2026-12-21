// 端到端：Awen 开事项用别人授权的型号（真 relay + 假电脑端 / 假网页，不跑模型）。
// - admin 把家里Mac 上的 gpt-5.5 授权给 friend；friend 的 Awen 输入里列出“别人授权给你的型号”
// - create_task 带 peer：开成协作事项（对方电脑的型号、在 friend 自己的项目里）
// - 对方电脑离线：不开、报原因；不带 peer 照常用自己的型号开
// 用法（在仓库根目录）：node relay/test/e2e-peer-awen.mjs relay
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
const FEATURES = ['peer_tools_v1', 'providers', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'];
const msgs = [], replies = new Map(), agents = {};
async function connect(id, name, projects, token = 'agtok-123456') {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${token}`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push({ ...m, _on: name });
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects, running: [], features: FEATURES }));
  agents[name] = a;
  await sleep(150);
  return a;
}
const post = async (route, body, token) => (await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) })).json();
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
let rq = 0;
const call = (run, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agents[run._on].send(JSON.stringify({ t: 'sup_call', reqId, roundId: run.roundId, tool, args })); });
const done = (run) => agents[run._on].send(JSON.stringify({ t: 'sup_done', roundId: run.roundId, ok: true, text: '' }));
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
  };
}

try {
  // admin（授权方）的电脑：上报了 gpt-5.5
  const home = await connect('home', '家里Mac', [{ id: 'h1', name: 'other', path: '/tmp/other', isGit: true }]);
  home.send(JSON.stringify({ t: 'providers', providers: [
    { id: 'openai', label: 'OpenAI', ready: true, models: [{ provider: 'openai', source: 'codex_cache', at: 1, models: [{ id: 'gpt-5.5', kind: 'text' }] }] },
  ] }));
  await sleep(200);
  const login = await post('login', { username: 'admin', password: 'pw123456' });
  const invite = await post('admin/invites', {}, login.token);
  const member = await post('signup', { invite: invite.token, username: 'friend', password: 'friend-pw-1' });
  const computer = await post('machines', { machineId: 'work', machineName: 'work' }, member.token);
  await connect('work', '公司Mac', [{ id: 'app', name: 'app', path: '/tmp/app', isGit: true }], computer.token);
  const admin = await web(login.token);
  const g = await admin.req({ t: 'peer_offer', member: 'friend', machineId: 'home', model: 'gpt-5.5', authorization: 'until_revoked' });
  check(g.ok !== false && !g.error, 'admin 授权 gpt-5.5 给 friend', JSON.stringify(g));

  // friend 跟 Awen 说
  const friend = await web(member.token);
  friend.send({ t: 'sup_send', text: '用 admin 的 gpt-5.5 给 app 加登录' });
  let sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'friend 的 Awen 用户轮');
  const plain = (p) => p.replace(/<\/?untrusted-[0-9a-f]+>/g, '');
  check(sec._on === '公司Mac', 'Awen 在 friend 自己的电脑上跑', sec._on);
  check(/## 别人授权给你的型号/.test(sec.prompt) && /admin · gpt-5\.5 · 对方电脑「家里Mac」 · 持续到对方撤销 · 改文件、跑测试要用户在事项里点允许 · 现在能用/.test(plain(sec.prompt)), 'Awen 输入里列出借来的型号和状态', (plain(sec.prompt).match(/## 别人授权[^\n]*\n[^\n]*/) || [''])[0]);
  const t1 = await call(sec, 'create_task', { title: '加登录', text: '给 app 加登录', project: 'app', peer: 'admin', model: 'gpt-5.5' });
  check(t1.ok && t1.data.model === 'gpt-5.5', 'create_task 带 peer：开好事项、型号是借来的', JSON.stringify(t1));
  const prep = await waitFor((m) => m.t === 'peer_prepare', '协作准备发到 friend 的电脑');
  check(prep._on === '公司Mac', '项目在 friend 自己的电脑上准备', prep._on);
  await sleep(200);
  const sess = friend.got.flatMap((m) => m.t === 'session' ? [m.session] : m.t === 'state' || m.t === 'sessions' ? m.sessions ?? [] : []).reverse().find((x) => x.peer);
  if (!sess) console.log(friend.got.map((m) => m.t).join(','));
  check(sess?.peer?.owner === 'admin' && sess.peer.model === 'gpt-5.5', '事项的执行会话标着协作 · admin · gpt-5.5', JSON.stringify(sess?.peer));
  done(sec);

  // 对方电脑离线：不开、报原因；不带 peer 用自己的照常开
  home.close();
  await sleep(300);
  friend.send({ t: 'sup_send', text: '再用 admin 的 gpt-5.5 给 app 加注册' });
  sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '第二轮');
  check(/admin · gpt-5\.5 .* 现在用不了：对方电脑离线/.test(plain(sec.prompt)), 'Awen 输入里写着对方电脑离线', (plain(sec.prompt).match(/## 别人授权[^\n]*\n[^\n]*/) || [''])[0]);
  const t3 = await call(sec, 'create_task', { title: '加注册', text: '给 app 加注册', project: 'app', peer: 'admin' });
  check(!t3.ok && /现在用不了：对方电脑离线。没有开事项/.test(t3.error), '对方电脑离线：不开事项、报原因', JSON.stringify(t3));
  const t4 = await call(sec, 'create_task', { title: '加注册', text: '给 app 加注册', project: 'app' });
  check(t4.ok && !!t4.data.taskId, '不带 peer：用自己的型号照常开', JSON.stringify(t4));
  done(sec);
  admin.close(); friend.close();
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
for (const a of Object.values(agents)) try { a.close(); } catch {}
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
