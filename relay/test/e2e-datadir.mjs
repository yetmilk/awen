// 端到端：网页 → relay → 电脑端的数据目录接口（datadir_status / datadir_migrate / worktree_cleanup），迁移进度 datadir_progress 推给网页；
// 旧版电脑（features 没有 datadir）、不在线的电脑报错（真 relay + 假电脑端 / 假网页）。
// 用法（在仓库根目录）：node relay/test/e2e-datadir.mjs relay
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

const STATUS = { dataDir: 'C:\\Users\\u\\AppData\\Roaming\\Errand\\agent-home', worktreeDir: 'C:\\Users\\u\\AppData\\Roaming\\Errand\\agent-home\\wt', dataBytes: 5e10, worktreeBytes: 4.9e10, volumes: [{ path: 'C:\\', label: '', freeBytes: 1e9, totalBytes: 2.5e11, kind: 'local', system: true, current: true }, { path: 'D:\\', label: 'Data', freeBytes: 8e11, totalBytes: 1e12, kind: 'local', system: false }], runningWorkers: 0, prevDataDirs: [], canMigrate: true, migrating: false };
function fakeAgent(id, features) {
  const msgs = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    const reply = (data) => ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data }));
    if (m.t === 'datadir_status') reply({ ...STATUS, dataBytes: m.sizes === false ? null : STATUS.dataBytes });
    else if (m.t === 'worktree_cleanup') reply({ removed: 2, freedBytes: 3e9, paths: ['a', 'b'] });
    else if (m.t === 'datadir_migrate') {
      reply({ started: true });
      setTimeout(() => ws.send(JSON.stringify({ t: 'datadir_progress', reqId: m.reqId, progress: { phase: 'copy', pct: 40, message: '已复制 20GB / 50GB' } })), 50);
      setTimeout(() => ws.send(JSON.stringify({ t: 'datadir_progress', reqId: m.reqId, progress: { phase: 'done', pct: 100, message: '迁移完成', result: { ok: true, dataDir: m.target } } })), 100);
    }
  };
  const ready = new Promise((r) => (ws.onopen = () => {
    ws.send(JSON.stringify({ t: 'hello', machine: { id, name: id }, projects: [], running: [], features }));
    setTimeout(r, 200);
  }));
  return { ws, msgs, ready };
}
const pc = fakeAgent('pc', ['worktree', 'disk', 'datadir']);
const old = fakeAgent('old', ['worktree', 'disk']);
await pc.ready;
await old.ready;
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 200; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const waitFor = async (list, pred, what) => { for (let i = 0; i < 150; i++) { const m = list.find(pred); if (m) return m; await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-1500)}`); };
try {
  const st = await creply({ t: 'datadir_status', machineId: 'pc' });
  check(st.ok && st.data.volumes.length === 2 && st.data.worktreeDir.endsWith('wt'), '查看数据目录', JSON.stringify(st));
  const quick = await creply({ t: 'datadir_status', machineId: 'pc', sizes: false });
  check(quick.ok && quick.data.dataBytes === null && pc.msgs.some((m) => m.t === 'datadir_status' && m.sizes === false), 'sizes:false 传给电脑端');

  const cl = await creply({ t: 'worktree_cleanup', machineId: 'pc' });
  check(cl.ok && cl.data.removed === 2 && cl.data.freedBytes === 3e9, '清理半成品', JSON.stringify(cl));

  const mg = await creply({ t: 'datadir_migrate', machineId: 'pc', target: 'D:\\AwenData', scope: 'bogus', waitMinutes: 99999 });
  check(mg.ok && mg.data.started === true, '迁移：马上回复开始了', JSON.stringify(mg));
  const sent = pc.msgs.find((m) => m.t === 'datadir_migrate');
  check(sent && sent.target === 'D:\\AwenData' && sent.scope === 'all' && sent.waitMinutes === 24 * 60, '电脑端收到清洗过的迁移请求', JSON.stringify(sent));
  const p1 = await waitFor(cmsgs, (m) => m.t === 'datadir_progress' && m.progress.phase === 'copy', '进度');
  check(p1.machineId === 'pc' && p1.progress.pct === 40, '网页收到进度');
  const done = await waitFor(cmsgs, (m) => m.t === 'datadir_progress' && m.progress.phase === 'done', '结果');
  check(done.progress.result.ok && done.progress.result.dataDir === 'D:\\AwenData', '网页收到迁移结果');

  const o = await creply({ t: 'datadir_status', machineId: 'old' });
  check(!o.ok && /版本太旧/.test(o.error), '旧版电脑报要更新', JSON.stringify(o));
  check(!old.msgs.some((m) => m.t === 'datadir_status'), '旧版电脑不会收到请求');
  const off = await creply({ t: 'worktree_cleanup', machineId: 'nope' });
  check(!off.ok && /不在线/.test(off.error), '不在线的电脑报错');
} catch (err) {
  bad++;
  console.log('✘', err.message);
} finally {
  relay.kill();
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
