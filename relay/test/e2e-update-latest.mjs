// 端到端：负责 AI 求助“更新电脑端”→ 秘书 update_agents（forTaskId）→ 电脑已是最新时提示和完成通知要和实际一致：
// - 新版电脑端（features 有 update_restart）：relay 发 self_update 带 restart，提示说“已是最新也照样重启”，重启回来通知“重启好了”；
// - 旧版电脑端（没有 update_restart）：提示说清楚已是最新时不会重启；电脑报“已经是最新”（没重启）时，通知里说“没有重启”、提示改用 restart_agent。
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

const BASE = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'ship', 'help', 'help_machine', 'restart', 'self_update', 'restart_now'];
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
  a.close = async () => { a.ws.close(); await sleep(300); };
  await sleep(150);
  return a;
}
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const leadRun = (task, trigger) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === task && (!trigger || m.trigger === trigger);
const secRun = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'relay';
const evText = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).map((e) => e.text ?? '').join('\n');

/** 建事项、负责 AI 求助更新电脑端、秘书替它 update_agents：返回事项 id、工具结果、电脑收到的 self_update */
async function helpUpdate(mac, target, machineName, title) {
  const r = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = r.data?.task?.id ?? r.task?.id;
  const run = await mac.waitFor(leadRun(id, 'user'), `${title} 第一轮`);
  const h = await mac.call(run.roundId, 'ask_for_help', { text: `${machineName} 的电脑端要更新到最新代码才能接着做` });
  check(h.ok, `${title}：求助更新电脑端`, h.error);
  mac.done(run.roundId);
  const sec = await mac.waitFor(secRun, '秘书协调轮');
  const x = await mac.call(sec.roundId, 'update_agents', { machines: [machineName], forTaskId: id });
  const got = await target.waitFor((m) => m.t === 'self_update', `${machineName} 收到 self_update`);
  mac.done(sec.roundId);
  await sleep(300);
  return { id, x, got };
}

try {
  // ---------- 1. 新版电脑端：已是最新也照样重启 ----------
  let mac = await machine('mac', '家里Mac', [...BASE, 'update_restart'], 1000);
  const A = await helpUpdate(mac, mac, '家里Mac', '事项A');
  check(A.got.restart === true && A.got.now === true, '新版电脑端：self_update 带 restart（已是最新也重启）和 now', JSON.stringify(A.got));
  const noteA = JSON.stringify(A.x);
  check(/已是最新也照样重启/.test(noteA) && !/不会重启/.test(noteA), '秘书看到“已是最新也照样重启”', noteA);
  check(/已开始：更新\s*「家里Mac」/.test(evText()), 'A 的聊天里记了已开始');
  // 电脑端：已经是最新，照样重启（报 restarting，然后以新进程连上）
  mac.status('restarting', '已经是最新（abc1234），按要求照样重启，马上重启');
  await sleep(150);
  await mac.close();
  mac = await machine('mac', '家里Mac', [...BASE, 'update_restart'], 2000);
  let run = await mac.waitFor(leadRun(A.id, 'relay'), '重启回来后 A 接着做');
  check(/更新电脑端办完了/.test(run.prompt) && /电脑端重启好了/.test(run.prompt) && !/没有重启/.test(run.prompt), 'A 收到“更新办完了、电脑端重启好了”', run.prompt.slice(-600));
  mac.done(run.roundId);

  // ---------- 2. 旧版电脑端（没有 update_restart）：已是最新时不重启，如实说 ----------
  const pc = await machine('pc', '台式机', BASE, 5000);
  const B = await helpUpdate(mac, pc, '台式机', '事项B');
  const gotB = B.got;
  check(!gotB.restart,'旧版电脑端：self_update 不带 restart', JSON.stringify(gotB));
  const noteB = JSON.stringify(B.x);
  check(/已是最新的话这台电脑端版本旧，不会重启/.test(noteB) && !/已是最新也照样重启/.test(noteB), '秘书看到“已是最新时这台不会重启”', noteB);
  pc.status('fetching', '正在拉取 origin/main');
  pc.status('done', '已经是最新（abc1234）');
  run = await mac.waitFor(leadRun(B.id, 'relay'), 'B 收到结果');
  check(/没有重启/.test(run.prompt) && /restart_agent/.test(run.prompt), 'B 收到“已经是最新、电脑端没有重启，要新进程就 restart_agent”', run.prompt.slice(-600));
  check(!/电脑端已经是新的了/.test(run.prompt) && !/重启好了/.test(run.prompt), 'B 的通知里没有说重启了', run.prompt.slice(-600));
  check(/已是最新，没有重启/.test(evText()), 'B 的聊天里标题写明“已是最新，没有重启”');
  mac.done(run.roundId);
  const st = cmsgs.filter((m) => m.t === 'machine' && m.machine?.id?.endsWith('pc')).pop();
  check(!!st && /没有重启/.test(st.machine.update?.text ?? ''), '电脑状态上也写“没有重启”', JSON.stringify(st?.machine?.update));
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
