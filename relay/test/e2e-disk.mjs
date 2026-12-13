// 端到端：电脑端报磁盘状态 → relay 回 wt_sessions、网页看到 disk；网页手动回收（预演 / 真删）→ 电脑端收到带会话状态的 wt_reclaim；
// 自动回收结果（wt_reclaimed）把会话标成已清理（真 relay + 假电脑端 / 假网页）。
// 用法（在仓库根目录）：node relay/test/e2e-disk.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const GB = 1024 ** 3;
const msgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const report = (dryRun, sid) => ({ dryRun, at: Date.now(), warnings: [], items: [{ projectId: 'p1', path: '/wt/p1/x', sessionId: sid, safe: true, reasons: [], ...(dryRun ? {} : { removed: true }) }] });
let lastSid;
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  msgs.push(m);
  if (m.t === 'wt_reclaim') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: report(m.dryRun, lastSid) }));
  else if (m.t === 'run') agent.send(JSON.stringify({ t: 'event', sessionId: m.sessionId, event: { kind: 'status', state: 'done' } }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'pc', name: '台式机' }, projects: [{ id: 'p1', name: 'game', path: '/tmp/g', isGit: true }], running: [], features: ['worktree', 'files', 'report_status', 'disk'] }));
await sleep(200);
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 200; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const waitFor = async (list, pred, what) => { for (let i = 0; i < 150; i++) { const m = list.find(pred); if (m) return m; await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-1500)}`); };
try {
  // 建一个 worktree 会话并归档
  const r = await creply({ t: 'create_session', projectId: 'pc/p1', title: '清理测试', text: 'hi', isolation: 'worktree' });
  check(r.ok, '建会话', JSON.stringify(r));
  const sid = r.data?.session?.id ?? r.data?.sessionId ?? r.data?.id;
  lastSid = sid;
  await waitFor(msgs, (m) => m.t === 'run', 'run');
  agent.send(JSON.stringify({ t: 'event', sessionId: sid, event: { kind: 'workspace', mode: 'worktree', path: '/wt/p1/x', branch: 'errand/x', base: 'main', created: true } }));
  await sleep(200);
  client.send(JSON.stringify({ t: 'archive', sessionIds: [sid], archived: true }));
  await sleep(200);

  agent.send(JSON.stringify({ t: 'disk', disk: { level: 'critical', volumes: [{ path: 'C:\\', free: 0.23 * GB, total: 200 * GB, level: 'critical' }], at: Date.now(), text: 'C:\\ 所在的盘剩 0.2GB', warnBytes: 20 * GB, criticalBytes: 5 * GB } }));
  const ws = await waitFor(msgs, (m) => m.t === 'wt_sessions', 'wt_sessions');
  const me = ws.sessions.find((s) => s.sessionId === sid);
  check(me && me.projectId === 'p1' && me.archived === true && me.branch === 'errand/x', 'wt_sessions 带归档状态', JSON.stringify(ws));
  const mm = await waitFor(cmsgs, (m) => m.t === 'machine' && m.machine.disk, '网页 machine.disk');
  check(mm.machine.disk.level === 'critical', '网页看到磁盘严重');

  const dry = await creply({ t: 'wt_reclaim', machineId: 'pc', dryRun: true });
  check(dry.ok && dry.data.dryRun === true && dry.data.items.length === 1, '手动预演', JSON.stringify(dry));
  const callDry = msgs.find((m) => m.t === 'wt_reclaim');
  check(callDry.dryRun === true && callDry.sessions.some((s) => s.sessionId === sid), '电脑端收到预演和会话列表');
  const real = await creply({ t: 'wt_reclaim', machineId: 'pc', dryRun: false });
  check(real.ok && real.data.items[0].removed, '手动清理');
  const sess = await waitFor(cmsgs, (m) => m.t === 'session' && m.session.id === sid && m.session.workspace?.removed, '会话标成已清理');
  check(sess.session.workspace.branchDeleted === undefined, '分支保留');

  const off = await creply({ t: 'wt_reclaim', machineId: 'nope', dryRun: true });
  check(!off.ok && /不在线/.test(off.error), '不在线的电脑报错');
} catch (err) {
  bad++;
  console.log('✘', err.message);
} finally {
  relay.kill();
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
