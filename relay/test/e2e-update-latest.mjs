// 端到端：秘书 update_agents 更新电脑端 → 电脑已是最新时提示和电脑状态要和实际一致：
// - 新版电脑端（features 有 update_restart）：relay 发 self_update 带 restart，提示说“已是最新也照样重启”，重启回来状态“重启好了”；
// - 旧版电脑端（没有 update_restart）：提示说清楚已是最新时不会重启；电脑报“已经是最新”（没重启）时，状态里说“没有重启”。
// 真 relay + 假电脑端 / 假网页，不跑模型。用法（在仓库根目录）：node relay/test/e2e-update-latest.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', AUTO_UPDATE_AGENTS: '0' };
// 直接用 node --import tsx：只有一个进程，结束时不会留下子进程（Windows 上 npx 要 shell，kill 不掉孙进程）
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const BASE = ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'ship', 'restart', 'self_update', 'restart_now'];
const PROJ = [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true, errand: true }];
const COMMIT = 'abc1234'.padEnd(40, '0');
let rq = 0;
async function machine(id, name, features, bootAt) {
  const a = { msgs: [], replies: new Map() };
  a.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return a.replies.get(m.reqId)?.(m);
    a.msgs.push(m);
    if (m.reqId && m.t !== 'sup_run') a.ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.ws.onopen = r));
  a.ws.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: PROJ, running: [], features, bootAt, version: { commit: COMMIT, branch: 'main', dirty: false } }));
  a.call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; a.replies.set(reqId, r); a.ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
  a.done = (roundId) => a.ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
  a.status = (phase, text) => a.ws.send(JSON.stringify({ t: 'update_status', phase, text }));
  a.waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = a.msgs.find(pred); if (m) { a.msgs.splice(a.msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`${name} 等不到 ${what}\n${log.slice(-1500)}`); };
  a.none = async (pred, ms) => { await sleep(ms); return !a.msgs.some(pred); };
  a.close = async () => { a.ws.close(); await sleep(300); };
  await sleep(150);
  return a;
}
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const machineNow = (id) => {
  for (const m of [...cmsgs].reverse()) {
    if (m.t === 'machine' && m.machine?.id === id) return m.machine;
    if ((m.t === 'state' || m.t === 'machines') && m.machines?.some((x) => x.id === id)) return m.machines.find((x) => x.id === id);
  }
};
const until = async (cond, what) => { for (let i = 0; i < 150; i++) { const v = cond(); if (v) return v; await sleep(30); } throw new Error('等不到 ' + what); };

/** 你让秘书更新电脑端（要你确认的就回“同意”）：返回工具结果、电脑收到的 self_update */
async function askUpdate(mac, target, machineName) {
  client.send(JSON.stringify({ t: 'sup_send', text: `更新一下${machineName}的电脑端` }));
  const su = await mac.waitFor(secUser, '秘书用户轮');
  const x = await mac.call(su.roundId, 'update_agents', { machines: [machineName] });
  mac.done(su.roundId);
  if (!(await target.none((m) => m.t === 'self_update', 500))) return { x, got: await target.waitFor((m) => m.t === 'self_update', `${machineName} 收到 self_update`) };
  client.send(JSON.stringify({ t: 'sup_send', text: '同意' }));
  const got = await target.waitFor((m) => m.t === 'self_update', `${machineName} 收到 self_update（用户同意后）`);
  for (const m of mac.msgs.filter(secUser)) mac.done(m.roundId);
  return { x, got };
}

try {
  // ---------- 1. 新版电脑端：已是最新也照样重启 ----------
  let mac = await machine('mac', '家里Mac', [...BASE, 'update_restart'], 1000);
  const A = await askUpdate(mac, mac, '家里Mac');
  check(A.got.restart === true, '新版电脑端：self_update 带 restart（已是最新也重启）', JSON.stringify(A.got));
  const noteA = JSON.stringify(A.x);
  check(/已是最新也照样重启/.test(noteA) && !/不会重启/.test(noteA), 'Awen 看到“已是最新也照样重启”', noteA);
  // 电脑端：已经是最新，照样重启（报 restarting，然后以新进程连上）
  mac.status('restarting', '已经是最新（abc1234），按要求照样重启，马上重启');
  await sleep(150);
  await mac.close();
  mac = await machine('mac', '家里Mac', [...BASE, 'update_restart'], 2000);
  const upA = await until(() => machineNow('mac')?.update?.phase === 'done' && machineNow('mac').update, '重启回来');
  check(/电脑端重启好了/.test(upA.text) && !/没有重启/.test(upA.text), '重启回来：电脑状态写“电脑端重启好了”', JSON.stringify(upA));

  // ---------- 2. 旧版电脑端（没有 update_restart）：已是最新时不重启，如实说 ----------
  const pc = await machine('pc', '台式机', BASE, 5000);
  const B = await askUpdate(mac, pc, '台式机');
  check(!B.got.restart, '旧版电脑端：self_update 不带 restart', JSON.stringify(B.got));
  const noteB = JSON.stringify(B.x);
  check(/已是最新的话这台电脑端版本旧，不会重启/.test(noteB) && !/已是最新也照样重启/.test(noteB), 'Awen 看到“已是最新时这台不会重启”', noteB);
  pc.status('fetching', '正在拉取 origin/main');
  pc.status('done', '已经是最新（abc1234）');
  const upB = await until(() => machineNow('pc')?.update?.phase === 'done' && machineNow('pc').update, 'B 的结果');
  check(/没有重启/.test(upB.text ?? ''), '电脑状态上写“没有重启”', JSON.stringify(upB));
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
