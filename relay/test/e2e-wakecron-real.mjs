import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 真实路径端到端：自动唤醒的 cron 周期。本机起一个 relay + 一个真的电脑端（agent/src/main.ts，用本机的 Claude Code 跑真模型），不 mock Awen：
// 1. 已有一条“每晚 20:00 健身提醒”（daily，老数据）。用户在聊天里让 Awen：挂“每周一 18:00 写周报”、“工作日 9:30 看待办”、
//    “每周<今天> <几分钟后> 提醒喝水”，再把健身提醒改成每周一、三、五 20:00 → 她用 set_wake 的 cron 挂上 / 同一个 id 改过去；
// 2. 网页列表、待办页 meta 带人话周期和下一次；
// 3. 喝水那条到点 → 系统叫醒 Awen 跑一轮（不是用户的话）；叫过还挂着，下一次是下周同一时间；
// 4. relay 重启：同一时间点不再叫。
// 用法（仓库根目录，要本机登录过 Claude Code、agent / relay 装过依赖）：node relay/test/e2e-wakecron-real.mjs relay
// 结果：out/wakecron-real.json。花真模型的钱，一次大约 3 轮 Awen。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-wakecron-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-wakecron-agent-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-wakecron', AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '1000' };
let relay, log = '';
const startRelay = async () => {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
};
await startRelay();

const evidence = {};
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

const findAdmin = (o) => (o && typeof o === 'object' ? (o.username === 'admin' && o.id ? o.id : Object.values(o).map(findAdmin).find(Boolean)) : undefined);
const acc = findAdmin(JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')));
// 老数据：一条每天 20:00 的健身提醒（12-21 之前挂的样子：没有 setAt）
fs.mkdirSync(path.join(data, 'todowakes'), { recursive: true });
fs.writeFileSync(path.join(data, 'todowakes', acc + '.json'), JSON.stringify({ wakes: [{ id: 'wkfit1', kind: 'other', daily: '20:00', note: '每晚 20:00 居家健身提醒（哑铃+哑铃凳+高位下拉），按三套轮换', createdAt: Date.now() - 86400_000 * 3 }], due: [], changes: [], events: { day: '', n: 0 }, seq: 1 }));

const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-wakecron', machineName: 'E2E 定期唤醒', dataDir: path.join(agentData, 'data'), projects: [] }, null, 2));
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: { ...testAgentEnv(path.join(agentData, 'home'), cfg) }, stdio: ['ignore', 'pipe', 'pipe'] });
let alog = '';
agent.stdout.on('data', (d) => (alog += d));
agent.stderr.on('data', (d) => (alog += d));

const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
const pend = new Map();
web.onmessage = (e) => { const m = JSON.parse(e.data); wmsgs.push(m); if (m.t === 'reply' && pend.has(m.reqId)) { pend.get(m.reqId)(m); pend.delete(m.reqId); } };
await new Promise((r) => (web.onopen = r));
const wsend = (m) => web.send(JSON.stringify(m));
let rq = 0;
const request = (m) => new Promise((resolve, reject) => { const reqId = 'r' + ++rq; pend.set(reqId, (x) => (x.ok ? resolve(x.data) : reject(new Error(x.error)))); wsend({ ...m, reqId }); setTimeout(() => reject(new Error('超时')), 10000); });
const meta = () => { const m = [...wmsgs].reverse().find((x) => (x.t === 'todos' && x.meta) || (x.t === 'state' && x.todoMeta)); return m?.meta ?? m?.todoMeta ?? {}; };
const allEv = () => wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const rounds = () => allEv().filter((e) => e.kind === 'sup_round').length;
const waitRound = async (n0, what, ms = 300_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (rounds() > n0) return true; await sleep(1000); }
  check(false, what + '：等不到 Awen 这一轮跑完', log.slice(-1500));
  return false;
};

const tzNow = () => new Date(Date.now() + 8 * 3600_000);
const wakeFile = () => JSON.parse(fs.readFileSync(path.join(data, 'todowakes', acc + '.json'), 'utf8'));
const WD = '日一二三四五六';
const sameDays = (expr, want) => { const f = expr.trim().split(/\s+/)[4]; const set = new Set(); for (const p of f.split(',')) { const [a, b] = p.split('-').map((x) => Number(x) % 7); if (b == null) set.add(a); else for (let i = a; i <= (b || 7); i++) set.add(i % 7); } return [...set].sort().join() === [...want].sort().join(); };

try {
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(3000);

  // 1. 让 Awen 挂 / 改
  const at = new Date(tzNow().getTime() + 4 * 60_000);
  const hh = at.getUTCHours(), mm = at.getUTCMinutes(), dow = at.getUTCDay();
  const hhmm = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  let n0 = rounds();
  wsend({ t: 'sup_send', text: `帮我弄几个定时叫醒：1）每周一 18:00 提醒我写周报；2）工作日早上 9:30 过一遍我的待办；3）每周${WD[dow]} ${hhmm} 提醒我喝水（每周${WD[dow]}都要）；4）把现在每晚 20:00 的健身提醒改成每周一、三、五 20:00，别新挂一个。弄好简单说一声就行。` });
  await waitRound(n0, '挂定时');
  await sleep(1500);
  const l1 = (await request({ t: 'wakes', op: 'list' })).wakes;
  evidence.step1 = { list: l1, meta: meta().wakes, file: wakeFile().wakes };
  const awen = l1.filter((w) => w.src === 'awen');
  const weekly = awen.find((w) => w.cron && /^0 18 /.test(w.cron) && sameDays(w.cron, [1]));
  const work = awen.find((w) => w.cron && /^30 9 /.test(w.cron) && sameDays(w.cron, [1, 2, 3, 4, 5]));
  const drink = awen.find((w) => w.cron && w.cron.startsWith(`${mm} ${hh} `) && sameDays(w.cron, [dow]));
  const fit = awen.find((w) => w.id === 'w:wkfit1');
  check(!!weekly && weekly.repeat === '每周一 18:00', 'Awen 用 cron 挂上每周一 18:00，显示“每周一 18:00”', JSON.stringify(awen));
  check(!!work && work.repeat === '工作日 09:30', '工作日 9:30 显示“工作日 09:30”', JSON.stringify(work));
  check(!!drink && drink.next > Date.now(), `每周${WD[dow]} ${hhmm} 喝水挂上了，带下一次`, JSON.stringify(drink));
  check(!!fit && fit.cron && sameDays(fit.cron, [1, 3, 5]) && fit.repeat === '每周一、三、五 20:00' && !fit.daily, '老的每天健身提醒同一个 id 改成了每周一、三、五 20:00', JSON.stringify(fit));
  check(awen.length === 4, '没有多挂', awen.length);
  check((meta().wakes ?? []).filter((w) => w.cron).every((w) => w.repeat && w.next), '待办页 meta.wakes 带人话和下一次', JSON.stringify(meta().wakes));

  // 2. 喝水到点：叫醒 Awen（不是用户的话）
  n0 = rounds();
  const u0 = allEv().filter((e) => e.kind === 'user').length;
  while (Date.now() < drink.next + 1500) await sleep(1000);
  await waitRound(n0, '到点叫醒');
  check(rounds() > n0, '喝水到点：系统叫醒 Awen 跑了一轮');
  check(allEv().filter((e) => e.kind === 'user').length === u0, '这一轮不是用户发消息叫起来的');
  await sleep(1500);
  let wf = wakeFile();
  const dw = wf.wakes.find((w) => 'w:' + w.id === drink.id);
  evidence.step2 = { file: wf, msgs: allEv().filter((e) => e.kind === 'sup_msg').slice(-2).map((e) => ({ title: e.title, detail: e.detail })) };
  check(!wf.due.length, '这次叫醒处理掉了', JSON.stringify(wf.due));
  check(!!dw && dw.lastFired === drink.next, '叫过还挂着，记下了这一次', JSON.stringify(dw));
  const l2 = (await request({ t: 'wakes', op: 'list' })).wakes;
  check(l2.find((w) => w.id === drink.id)?.next === drink.next + 7 * 86400_000, '下一次变成下周同一时间', JSON.stringify(l2.find((w) => w.id === drink.id)));

  // 3. relay 重启：同一时间点不再叫
  const r0 = rounds();
  relay.kill();
  await sleep(1500);
  await startRelay();
  await sleep(6000);
  wf = wakeFile();
  evidence.step3 = { file: wf };
  check(!wf.due.length && wf.wakes.find((w) => 'w:' + w.id === drink.id)?.lastFired === drink.next, 'relay 重启后不重复叫', JSON.stringify(wf));
  check(rounds() === r0, '重启后没有多跑一轮');
} catch (err) { bad++; console.log('✘', err.stack ?? err.message); }
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/wakecron-real.json', JSON.stringify(evidence, null, 2));
fs.writeFileSync('out/wakecron-real-relay.log', log);
console.log(`\n${ok} 通过，${bad} 失败（证据 out/wakecron-real.json）`);
agent.kill(); relay.kill();
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(agentData, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
