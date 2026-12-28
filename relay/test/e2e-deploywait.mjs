// 端到端：等统一上线的事项不空转，自己的提交上线了被叫醒（relay/src/deploywait.ts）；管理员选了“立即更新”的电脑一天能更新多次（updatepace.ts）。
// 真 relay（真的重启换“线上版本”）+ 模拟电脑端 / 网页，不跑模型。
// 用法（仓库根目录）：node relay/test/e2e-deploywait.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', ERRAND_COMMITS_FILE: path.join(data, 'COMMITS'), AUTO_UPDATE_TICK_MS: '300',
  WAIT_WAKE_TICK_MS: '200', WAIT_WAKE_MS: '600', WAIT_WAKE_LOST_MS: '500', WAIT_WAKE_PARKED_MS: '600000', AUTO_RESUME_RESTART_MS: '600000',
};
let relay;
const startRelay = async () => {
  relay = spawn(process.execPath, [path.resolve(RELAY, 'node_modules/tsx/dist/cli.mjs'), 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
};
const stopRelay = () => new Promise((r) => { relay.once('exit', r); relay.kill(); });
let log = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const live = path.join(data, 'COMMITS');
fs.writeFileSync(live, C + '\n');
await startRelay();

const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'parked', 'self_update', 'restart_now', 'update_restart', 'update_batch', 'update_hold'];
async function connectAgent(version) {
  const a = { msgs: [] };
  a.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    a.msgs.push(m);
    if (m.reqId && m.t !== 'sup_run' && m.t !== 'sup_reply') a.ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.ws.onopen = r));
  a.ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: false, errand: true }, { id: 'p2', name: 'other', path: '/tmp/other', isGit: false }], running: [], parked: [], managed: 'app', ...(version ? { version } : {}), features: FEATURES }));
  a.ws.send(JSON.stringify({ t: 'synced' }));
  a.ev = (sid, event) => a.ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
  a.waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = a.msgs.find(pred); if (m) { a.msgs.splice(a.msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
  a.none = async (pred, ms = 400) => { await sleep(ms); return !a.msgs.some(pred); };
  return a;
}
let agent = await connectAgent();
await sleep(200);

let client, cmsgs = [];
const connectWeb = async () => {
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
};
await connectWeb();
let rq = 0;
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const sessNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
const until = async (cond, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = cond(); if (v) return v; await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-1500)); };
const isWake = (W) => (m) => m.t === 'run' && m.sessionId === W && /^系统：/.test(m.text);

async function worker(text, project = 'p1') {
  const r = await creply({ t: 'create_session', projectId: 'mac/' + project, text });
  const W = r.data.session.id;
  await agent.waitFor((m) => m.t === 'run' && m.sessionId === W, '第一条 run');
  agent.ev(W, { kind: 'status', state: 'running' });
  await until(() => sessNow(W)?.state === 'running', '运行中');
  return W;
}

const waiting = (W, reason) => {
  agent.ev(W, { kind: 'report', status: 'waiting', text: '等统一上线', waitingFor: reason });
  agent.ev(W, { kind: 'result', ok: true, summary: '等上线' });
  agent.ev(W, { kind: 'status', state: 'idle' });
};
const iso = (ms) => new Date(Date.now() + ms).toISOString().replace(/\.\d+Z$/, 'Z');
/** 换一版上线：停 relay、换掉线上提交清单、再起来，电脑和网页连回来 */
const deploy = async (commits, version) => {
  await sleep(1300); agent.ws.close(); client.close(); await stopRelay();
  fs.writeFileSync(live, commits.join('\n') + '\n');
  await startRelay(); cmsgs = []; agent = await connectAgent(version); await connectWeb();
};

try {
  // ---------- 1. 等上线期间不叫醒；别的提交上线也不叫；自己的上线了叫一次 ----------
  const W1 = await worker('改按钮'), W2 = await worker('改颜色'), W3 = await worker('别的项目', 'p2');
  waiting(W1, `等上线 ${A} 最晚 ${iso(3600_000)}`); waiting(W2, `等上线 ${B.slice(0, 12)} 最晚 ${iso(3600_000)}`); waiting(W3, `等上线 ${A} 最晚 ${iso(3600_000)}`);
  await agent.waitFor(isWake(W3), '别的项目照原来的办法叫醒', 4000);
  check(await agent.none((m) => isWake(W1)(m) || isWake(W2)(m), 3000), '等上线期间（过了普通等待的叫醒时间 5 倍）不叫醒、不耗额度');
  await deploy([A, C]);
  const w1 = await agent.waitFor(isWake(W1), '自己的提交上线后叫醒', 5000);
  check(/已经上线了/.test(w1.text) && /线上核对/.test(w1.text), '上线后叫醒它做线上核对', w1.text);
  agent.ev(W1, { kind: 'status', state: 'running' }); agent.ev(W1, { kind: 'report', status: 'done', text: '核对过了' }); agent.ev(W1, { kind: 'result', ok: true, summary: '好了' }); agent.ev(W1, { kind: 'status', state: 'idle' });
  check(await agent.none((m) => isWake(W1)(m) || isWake(W2)(m), 2000), '只叫一次；没上线的那件接着等');

  // ---------- 2. 过了最晚时间还没上：只叫醒一件去查 ----------
  const W4 = await worker('改文案'), W5 = await worker('改图标');
  const D = 'd'.repeat(40);
  waiting(W4, `等上线 ${D} 最晚 ${iso(-60_000)}`); waiting(W5, `等上线 ${D} 最晚 ${iso(-60_000)}`);
  const late = await agent.waitFor((m) => isWake(W4)(m) || isWake(W5)(m), '过点没上线叫醒一件', 5000);
  check(/还没上线/.test(late.text), '过点没上线：叫醒一件去查', late.text);
  check(await agent.none((m) => [W2, W4, W5].some((w) => w !== late.sessionId && isWake(w)(m)), 2500), '别的接着等，没一起叫醒');

  // ---------- 3. 管理员显式选了“立即更新”：同一天第二版照样更新 ----------
  const ver = (c, latest) => ({ commit: c, dirty: false, pkg: '1.0.' + c.charCodeAt(0), latest, behind: 1, ahead: 0, originMain: 'f'.repeat(40) });
  const acc = JSON.parse(fs.readFileSync(path.join(data, 'machines.json'), 'utf8')).find((m) => m.id === 'mac').accountId;
  const file = path.join(data, 'auto-update-when.json');
  const upd = (m) => m.t === 'self_update';
  /** 上一次自动更新在 31 分钟前（立即更新两次之间本来就要隔半小时） */
  const setWhen = async (when) => { await stopRelay(); fs.writeFileSync(file, JSON.stringify({ [acc]: when })); const f = path.join(data, 'machines.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); for (const m of j) m.autoUpdate = { attempts: 0, restartedAt: Date.now(), lastAt: Date.now() - 31 * 60_000 }; fs.writeFileSync(f, JSON.stringify(j)); await startRelay(); };
  await sleep(1300); agent.ws.close(); await setWhen('idle');
  agent = await connectAgent(ver(A, '9.9.8'));
  check(await agent.none(upd, 2500), '选“等空闲”的：今天更新过了，没活也不再更新');
  agent.ws.close(); await setWhen('now');
  agent = await connectAgent(ver(A, '9.9.8'));
  const u = await agent.waitFor(upd, '管理员的电脑照样更新', 5000);
  check(u.now === true && !u.hold, '管理员选了“立即更新”：今天更新过了也照样马上更新', JSON.stringify(u));
} catch (err) { bad++; console.log('✘', err.stack ?? err); }
console.log(`通过 ${ok}，失败 ${bad}`);
try { agent.ws.close(); client.close(); } catch {}
await stopRelay(); await sleep(200);
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
