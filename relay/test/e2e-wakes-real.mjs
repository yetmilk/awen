import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 真实路径端到端：设置 › 自动唤醒（12-21 方案 A）。本机起一个 relay + 一个真的电脑端（agent/src/main.ts，用本机的 Claude Code 跑真模型），不 mock Awen：
// 1. 用户在聊天里让 Awen 挂三个定时（每天健身提醒、每天 9 点看待办、几分钟后一次喝水提醒）→ 她用 set_wake 挂上，分类是 提醒 / 待办 / 提醒；
// 2. 网页 { t: 'wakes', op: 'list' } 列出全部（含事项上的回头看）；待办页的 meta.wakes 带上分类；
// 3. 网页删掉健身提醒 → 列表、存盘都没了；撤销 → 回来；再删；删事项回头看 → 事项上也没了；
// 4. 喝水提醒到点 → 系统叫醒 Awen 跑一轮（不是用户的话），处理掉。
// 用法（仓库根目录，要本机登录过 Claude Code、agent / relay 装过依赖）：node relay/test/e2e-wakes-real.mjs relay
// 结果：out/wakes-real.json（每一步的证据）。花真模型的钱，一次大约 2 轮 Awen。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-wakes-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-wakes-agent-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-wakes', AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '1000' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const evidence = {};
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

// 事项上的回头看：网页连上之前放一个没关的事项进去（回头看 1 小时后才到点，这次不会叫）
const findAdmin = (o) => (o && typeof o === 'object' ? (o.username === 'admin' && o.id ? o.id : Object.values(o).map(findAdmin).find(Boolean)) : undefined);
const acc = findAdmin(JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')));
const NOW = Date.now();
fs.mkdirSync(path.join(data, 'tasks'), { recursive: true });
fs.writeFileSync(path.join(data, 'tasks', acc + '.json'), JSON.stringify([{ id: 'tk-e2e', no: 1, title: 'Awen 自动唤醒独立管理页', status: 'in_progress', sessionIds: [], createdAt: NOW, updatedAt: NOW,
  workLog: { followUps: [{ id: 'fu-e2e', at: NOW, note: '部署后核对新进程启动时间和提交', after: 'minutes', due: NOW + 3600_000 }] } }]));

const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-wakes', machineName: 'E2E 唤醒', dataDir: path.join(agentData, 'data'), projects: [] }, null, 2));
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
const ymd = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const wakeFile = () => JSON.parse(fs.readFileSync(path.join(data, 'todowakes', acc + '.json'), 'utf8'));

try {
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(3000);

  // 1. 让 Awen 挂三个定时
  const at = new Date(tzNow().getTime() + 4 * 60_000);
  const hhmm = `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
  const drinkAt = Date.parse(`${ymd(at)}T${hhmm}:00+08:00`);
  let n0 = rounds();
  wsend({ t: 'sup_send', text: `帮我挂三个定时叫醒：1）每天晚上 20:00 提醒我居家健身；2）每天早上 9:00 过一遍我的待办，排好今天的先后；3）今天 ${hhmm} 提醒我喝水（就这一次）。挂好简单说一声就行。` });
  await waitRound(n0, '挂定时');
  await sleep(1500);
  const l1 = (await request({ t: 'wakes', op: 'list' })).wakes;
  evidence.step1 = { list: l1, meta: meta().wakes, file: wakeFile().wakes };
  const fit = l1.find((w) => w.src === 'awen' && w.daily === '20:00');
  const nine = l1.find((w) => w.src === 'awen' && w.daily === '09:00');
  const drink = l1.find((w) => w.src === 'awen' && w.at && Math.abs(w.at - drinkAt) < 60_000);
  check(!!fit && !!nine && !!drink, 'Awen 用 set_wake 挂上了三个定时', JSON.stringify(l1));
  check(fit?.kind === 'other', '健身提醒归“提醒”', fit?.kind);
  check(nine?.kind === 'todo', '9 点看待办归“待办”', nine?.kind);
  check(drink?.kind === 'other', '喝水提醒归“提醒”', drink?.kind);
  check((meta().wakes ?? []).every((w) => w.kind === 'todo' || w.kind === 'other'), '待办页拿到的 meta.wakes 带分类（弹窗按它只列待办的）', JSON.stringify(meta().wakes));

  // 2. 全量列表里有事项回头看
  const fu = l1.find((w) => w.src === 'follow');
  check(fu?.id === 'f:tk-e2e:fu-e2e' && fu.kind === 'follow' && fu.taskTitle === 'Awen 自动唤醒独立管理页', '列表里有事项上的回头看', JSON.stringify(fu));

  // 3. 删 / 撤销 / 再删
  let r = await request({ t: 'wakes', op: 'cancel', id: fit.id });
  check(!r.wakes.some((w) => w.id === fit.id) && !wakeFile().wakes.some((w) => 'w:' + w.id === fit.id), '删掉健身提醒：列表和存盘里都没了');
  check(!(meta().wakes ?? []).some((w) => 'w:' + w.id === fit.id), '待办页也收到了更新（todos 广播）');
  r = await request({ t: 'wakes', op: 'undo', id: fit.id });
  check(r.wakes.some((w) => w.id === fit.id && w.kind === 'other'), '撤销：健身提醒原样回来了');
  r = await request({ t: 'wakes', op: 'cancel', id: fit.id });
  check(!r.wakes.some((w) => w.id === fit.id), '再删一次：没了');
  r = await request({ t: 'wakes', op: 'cancel', id: fu.id });
  check(!r.wakes.some((w) => w.src === 'follow'), '取消事项回头看：列表里没了');
  let bad1 = '';
  try { await request({ t: 'wakes', op: 'cancel', id: 'zz' }); } catch (e) { bad1 = e.message; }
  check(/认不出/.test(bad1), '认不出的 id 报错', bad1);
  evidence.step3 = { after: r.wakes };

  // 4. 喝水提醒到点：叫醒 Awen（不是用户的话）
  n0 = rounds();
  const u0 = allEv().filter((e) => e.kind === 'user').length;
  while (Date.now() < drinkAt + 1500) await sleep(1000);
  await waitRound(n0, '到点叫醒');
  check(rounds() > n0, '喝水提醒到点：系统叫醒 Awen 跑了一轮');
  check(allEv().filter((e) => e.kind === 'user').length === u0, '这一轮不是用户发消息叫起来的');
  await sleep(1500);
  const wf = wakeFile();
  evidence.step4 = { file: wf, msgs: allEv().filter((e) => e.kind === 'sup_msg').slice(-2).map((e) => ({ title: e.title, detail: e.detail })) };
  check(!wf.due.length, '这次叫醒处理掉了（没有挂着没看的）', JSON.stringify(wf.due));
  check(!wf.wakes.some((w) => 'w:' + w.id === drink.id), '叫过的一次性提醒拿掉了');
} catch (err) { bad++; console.log('✘', err.stack ?? err.message); }
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/wakes-real.json', JSON.stringify(evidence, null, 2));
fs.writeFileSync('out/wakes-real-relay.log', log);
console.log(`\n${ok} 通过，${bad} 失败（证据 out/wakes-real.json）`);
agent.kill(); relay.kill();
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(agentData, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
