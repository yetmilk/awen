// 端到端：电脑连着服务器、但网络调不通它用的模型引擎（电脑端探测报 net，例如没开 VPN 时的 HTTP 403 地区拦截，netstate.ts）：
// - 全不通（旧版格式、只报 Claude）：按离线处理——网页看到“网络不可用”、秘书换到别的电脑跑并看到原因、在它上面新开的工人先排队；电脑端报恢复后自动开始。
// - 只有 OpenAI / Codex 不通：电脑照常在线，Claude 工人照常派，用 OpenAI 型号的工人排队并写明是哪个引擎；Codex 恢复后自动开始。
// 用法（在仓库根目录）：node relay/test/e2e-netstate.mjs relay
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-netstate-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'evidence', 'claim', 'lead', 'secretary', 'help', 'sup_images', 'done_mark', 'net', 'codex_worker'];
const DOWN = { ok: false, kind: 'blocked', reason: 'Claude API 被拦截（HTTP 403，可能没开 VPN 或所在地区不支持）', at: Date.now(), ip: '1.2.3.4', loc: 'CN', source: 'probe' };

async function fakeAgent(id, name) {
  const msgs = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  const reply = (m) => ws.send(JSON.stringify(m));
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') return;
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (m.reqId && m.t !== 'sup_run' && m.t !== 'sup_reply') reply({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise((r) => (ws.onopen = r));
  const projects = [{ id: 'chat', name: '普通对话', path: `/${id}/chat`, isGit: false, chat: true }, { id: 'p1', name: `proj-${id}`, path: `/${id}/code`, isGit: false }, { id: 'p2', name: `proj2-${id}`, path: `/${id}/code2`, isGit: false }, { id: 'p3', name: `proj3-${id}`, path: `/${id}/code3`, isGit: false }];
  reply({ t: 'hello', machine: { id, name }, projects, running: [], features: FEATURES });
  reply({ t: 'synced' });
  return {
    msgs, send: reply,
    waitFor: async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-2000)}`); },
  };
}

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const desk = await fakeAgent('default', '家里台式机');
const mac = await fakeAgent('macbook-pro', 'MacBook Pro');
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const events = [];
const replies = new Map();
client.onmessage = (e) => { try { const m = JSON.parse(e.data); events.push(m); if (m.t === 'reply') replies.get(m.reqId)?.(m); } catch {} };
await new Promise((r) => (client.onopen = r));
await sleep(300);
const csend = (m) => client.send(JSON.stringify(m));
let rq = 0;
const creq = (m) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); csend({ ...m, reqId }); });
const isSec = (m) => m.t === 'sup_run' && m.role === 'secretary';
const infoOf = (id) => {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.t === 'machine' && e.machine.id === id) return e.machine;
    if (e.t === 'state') return e.machines.find((x) => x.id === id);
  }
};
const macInfo = () => infoOf('macbook-pro');
const deskInfo = () => {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.t === 'machine' && e.machine.id === 'default') return e.machine;
    if (e.t === 'state') return e.machines.find((x) => x.id === 'default');
  }
};

try {
  // 1. 台式机报：网络调不通 Claude API
  desk.send({ t: 'net', net: DOWN });
  await sleep(300);
  const d1 = deskInfo();
  check(d1?.online === true && d1?.net?.ok === false && d1.net.reason.includes('HTTP 403'), '网页收到台式机“在线但网络不可用”', JSON.stringify(d1?.net));
  check(log.includes('[net]') && log.includes('网络不可用'), 'relay 日志记了网络不可用');

  // 2. 秘书避开台式机，在 Mac 上跑，提示里看得到台式机网络不可用的原因
  csend({ t: 'sup_send', text: '现在情况怎样' });
  const sec = await mac.waitFor(isSec, 'Mac 上的 Awen 轮');
  check(!desk.msgs.some(isSec), '台式机没收到 Awen 轮');
  check(sec.prompt.includes('网络不可用：Claude API 被拦截') && sec.prompt.includes('1.2.3.4'), 'Awen 看到台式机网络不可用的原因和出口 IP');
  mac.send({ t: 'sup_done', roundId: sec.roundId, ok: true, text: '' });

  // 3. 在台式机的项目上开工人：不发给台式机，先排队等网络
  const r = await creq({ t: 'create_session', projectId: 'default/p1', text: '修个 bug' });
  check(r.ok, '开工人没报错', r.error);
  const sid = r.data?.session?.id;
  await sleep(300);
  check(!desk.msgs.some((m) => m.t === 'run'), '网络不可用时没把活派给台式机');
  const s1 = [...events].reverse().find((e) => e.t === 'session' && e.session.id === sid)?.session;
  check(s1?.queued?.length === 1 && /网络不可用/.test(s1?.resWait?.reason ?? ''), '工人排队，原因写着网络不可用', JSON.stringify({ q: s1?.queued, rw: s1?.resWait }));

  // 4. 台式机报恢复：排着的工人自动开始，网页看到恢复
  desk.send({ t: 'net', net: { ok: true, at: Date.now(), ip: '5.6.7.8', loc: 'US', source: 'probe' } });
  const run = await desk.waitFor((m) => m.t === 'run' && m.sessionId === sid, '恢复后派给台式机的 run');
  check(run.text.includes('修个 bug'), '网络恢复后排着的工人自动开始');
  await sleep(200);
  check(deskInfo()?.net?.ok === true, '网页看到台式机网络恢复');
  check(log.includes('模型引擎恢复可用'), 'relay 日志记了恢复');

  // 5. Mac 报：Claude 通、OpenAI / Codex 被拦（新版格式带 engines；换一台电脑，免得碰上台式机刚开过工人的间隔）
  const at = Date.now();
  mac.send({ t: 'net', net: { ok: true, at, ip: '5.6.7.8', loc: 'CN', source: 'probe', engines: [
    { engine: 'claude', label: 'Claude API', ok: true, at },
    { engine: 'openai', label: 'OpenAI / Codex', ok: false, kind: 'blocked', reason: 'OpenAI / Codex 被拦截（HTTP 403，可能没开 VPN 或所在地区不支持）', at },
  ] } });
  await sleep(300);
  const d5 = macInfo();
  check(d5?.online === true && d5?.net?.ok === true && d5.net.engines?.find((e) => e.engine === 'openai')?.ok === false, '网页：Mac 照常在线，OpenAI 引擎标不可用', JSON.stringify(d5?.net));
  // Claude 工人照常派
  const rc = await creq({ t: 'create_session', projectId: 'macbook-pro/p2', text: '用 Claude 写代码' });
  const rcRun = await mac.waitFor((m) => m.t === 'run' && m.sessionId === rc.data?.session?.id, 'Claude 工人的 run');
  check(!!rcRun, 'Codex 不通时 Claude 工人照常派给 Mac');
  // 用 OpenAI 型号的工人：排队，原因写 OpenAI / Codex
  const ro = await creq({ t: 'create_session', projectId: 'macbook-pro/p3', text: '用 Codex 写代码', model: 'gpt-6.3-astra' });
  check(ro.ok, '开 Codex 工人没报错', ro.error);
  const oid = ro.data?.session?.id;
  await sleep(300);
  check(!mac.msgs.some((m) => m.t === 'run' && m.sessionId === oid), 'Codex 不通时没把 Codex 工人派给 Mac');
  const so = [...events].reverse().find((e) => e.t === 'session' && e.session.id === oid)?.session;
  check(/网络不可用：OpenAI \/ Codex 被拦截/.test(so?.resWait?.reason ?? ''), 'Codex 工人排队，原因写明是 OpenAI / Codex', JSON.stringify(so?.resWait));
  // 秘书：Mac 照样能跑秘书（Claude 通），状态里写明 Codex 不可用
  csend({ t: 'sup_send', text: '电脑都好吗' });
  let sec2 = null;
  for (let i = 0; i < 150 && !sec2; i++) { sec2 = [...desk.msgs, ...mac.msgs].find(isSec) ?? null; if (!sec2) await sleep(30); }
  check(!!sec2 && sec2.prompt.includes('OpenAI / Codex 被拦截') && sec2.prompt.includes('只是不派这个引擎的活'), 'Awen 看到 Mac 的 OpenAI / Codex 不可用（部分不可用）', sec2?.prompt?.match(/MacBook Pro[^\n]*/)?.[0]);
  if (sec2) for (const a of [desk, mac]) if (a.msgs.includes(sec2)) a.send({ t: 'sup_done', roundId: sec2.roundId, ok: true, text: '' });
  // Codex 恢复：排着的 Codex 工人自动开始
  const at2 = Date.now();
  mac.send({ t: 'net', net: { ok: true, at: at2, source: 'probe', engines: [{ engine: 'claude', label: 'Claude API', ok: true, at: at2 }, { engine: 'openai', label: 'OpenAI / Codex', ok: true, at: at2 }] } });
  const oRun = await mac.waitFor((m) => m.t === 'run' && m.sessionId === oid, 'Codex 恢复后的 run');
  check(oRun.model === 'gpt-6.3-astra', 'OpenAI / Codex 恢复后排着的 Codex 工人自动开始', oRun.model);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(relay.pid), '/T', '/F'], { stdio: 'ignore' });
else relay.kill();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
