import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 真实路径端到端：临时 relay + 真的电脑端 + 真模型。成员反馈 → 管理员转成事项 → 执行 AI 修好 → 事项收尾关闭 → Awen 自己按编号回告到反馈人，不问用户。
// 用法（仓库根目录，本机登录过 Claude Code）：node relay/test/e2e-feedback-reply-real.mjs relay
// 数据都在临时目录，不碰本机正在跑的电脑端。结果：out/feedback-reply-real.json
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-fbreply-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-fbreply-agent-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-fbreply', AUTO_UPDATE_AGENTS: '0',
  INBOX_SELF_QUIET_MS: '6000', INBOX_EXT_QUIET_MS: '8000', INBOX_TICK_MS: '1000' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

// 示例项目：一个普通 git 仓库，说明里有个错字
const proj = path.join(agentData, 'site');
fs.mkdirSync(proj, { recursive: true });
fs.writeFileSync(path.join(proj, 'README.md'), '# 官网改版\n\n点右上角的「导山」按钮下载报表。\n');
execFileSync('sh', ['-c', 'git init -q && git add -A && git -c user.name=demo -c user.email=demo@example.com commit -qm init'], { cwd: proj });
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-inbox', machineName: '示例电脑', dataDir: path.join(agentData, 'data'), projects: [{ id: 'demo', name: '官网改版', path: proj }] }, null, 2));
// 临时用户目录里只链接模型登录要用的（和 e2e-peer-refs-real 一样），清理时只删链接
for (const f of ['Library/Keychains', '.claude/.credentials.json']) {
  const from = path.join(os.homedir(), f), to = path.join(agentData, 'home', f);
  if (fs.existsSync(from)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.symlinkSync(from, to); }
}
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: { ...testAgentEnv(path.join(agentData, 'home'), cfg) }, stdio: ['ignore', 'pipe', 'pipe'] });
let alog = '';
agent.stdout.on('data', (d) => (alog += d));
agent.stderr.on('data', (d) => (alog += d));

const evidence = {};
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const auth = { authorization: `Bearer ${login.token}` };
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
let rq = 0;
const call = (m) => new Promise((res, rej) => {
  const reqId = `r${++rq}`;
  const t0 = wmsgs.length;
  web.send(JSON.stringify({ ...m, reqId }));
  const iv = setInterval(() => {
    const r = wmsgs.slice(t0).find((x) => x.t === 'reply' && x.reqId === reqId);
    if (r) { clearInterval(iv); r.ok ? res(r.data) : rej(new Error(r.error)); }
  }, 100);
});
const allEv = () => wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const rounds = () => allEv().filter((e) => e.kind === 'sup_round').length;
const lastOf = (t, k) => [...wmsgs].reverse().find((m) => m.t === t || (m.t === 'state' && m[k]));
const waitFor = async (fn, what, ms = 300_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(1000); }
  check(false, what + '：等超时了', log.slice(-1500));
  return false;
};

const post = async (tok, p, b) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(b) })).json();
const asks = () => { const m = [...wmsgs].reverse().find((x) => x.t === 'uasks' || (x.t === 'state' && x.uasks)); return m?.asks ?? m?.uasks ?? []; };
try {
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(4000);
  const inv = await post(login.token, '/api/admin/invites', {});
  const user = (await post('', '/api/signup', { invite: inv.token, username: 'xiaolin', password: 'pw123456' })).token;
  const uws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${user}`), umsgs = [];
  uws.onmessage = (e) => umsgs.push(JSON.parse(e.data));
  await new Promise((r) => (uws.onopen = r));
  const got = () => umsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).find((e) => e.kind === 'sup_msg' && /已修好/.test(e.title ?? ''));
  const f = await post(user, '/api/feedback/send', { id: (await post(user, '/api/feedback/draft', { where: 'web', summary: 'README 里「导出」写成了「导山」' })).id });
  const { task } = await post(login.token, '/api/feedback/admin/triage', { id: f.id });
  check(!!task?.id, '反馈转成了事项', JSON.stringify(task));
  const say = (text) => web.send(JSON.stringify({ t: 'sup_send', text }));
  // 示例项目没有远端：做到本地改好就算完，做完照常收尾关闭。全程不提回告，看系统和 Awen 自己走不走得到
  say(`#${task.no} 这个示例项目没有远端，改好提交在本地就算做完，不用我验收，做完就收尾关掉。`);
  const pool = async () => (await (await fetch(base + '/api/feedback/admin?status=all', { headers: auth })).json()).items.find((x) => x.id === f.id);
  const taskNow = () => { const m = [...wmsgs].reverse().find((x) => x.tasks); return m?.tasks.find((t) => t.id === task.id); };
  const seen = new Set();
  const iv = setInterval(async () => { try { const p = await pool(); seen.add(p.waitReply ? 'waitReply:' + p.waitReply : p.poolStatus); } catch {} }, 1000);
  await waitFor(() => taskNow()?.status === 'closed', '事项做完关了', 480_000);
  if (await waitFor(() => !!got(), '反馈人收到回告', 240_000)) check(got().text.includes(f.code), '没有请用户确认，反馈人的聊天收到按编号的回告');
  await sleep(25_000);
  clearInterval(iv);
  const p = await pool();
  evidence.told = got() && { title: got().title, text: got().text };
  evidence.pool = { code: p.code, poolStatus: p.poolStatus, replyNote: p.replyNote, states: [...seen] };
  evidence.asks = asks().map((a) => a.title);
  evidence.awenSaid = allEv().filter((e) => e.kind === 'sup_msg').map((e) => e.text);
  check(p.poolStatus === 'resolved' && [...seen].some((x) => x.startsWith('waitReply')), '反馈池：已转事项 → 待回告 → 已回告', JSON.stringify([...seen]));
  check(!evidence.asks.some((x) => /回告/.test(x)), '没有挂“要不要回告”的卡', JSON.stringify(evidence.asks));
  check(umsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg' && /已修好/.test(e.title ?? '')).length === 1, '只发了一次');
} catch (e) { check(false, '出错', e.stack); } finally {
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync('out/feedback-reply-real.json', JSON.stringify({ ok, bad, ...evidence }, null, 2));
  if (bad) console.log(log.slice(-2500), '\n--- agent\n', alog.slice(-1500));
  agent.kill(); relay.kill();
  await sleep(1500);
  // 只拆链接，不删链接指向的真实登录信息
  for (const f of ['Library/Keychains', '.claude/.credentials.json']) { const to = path.join(agentData, 'home', f); try { if (fs.lstatSync(to).isSymbolicLink()) fs.unlinkSync(to); } catch {} }
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
