// 实测（要这台电脑上 Codex 已经用 ChatGPT 账号登录，会用掉一点订阅额度；不在常规测试里跑）：
// 按能力分工派活 → 美术类任务派给 Codex / GPT 工人 → 工人起来干活、回报。
// 本地起一个临时 relay（空闲端口、临时数据目录）+ 这个工作树的真电脑端（临时 ERRAND_HOME、临时项目目录、临时 secrets 目录）；
// 负责 AI / 秘书由一个假电脑端扮演（按脚本调 create_task / create_worker，不花 Claude 额度，结果确定）。
// 不读、不传 Codex 的登录凭据：电脑端只调用 codex 命令。
// 用法（在仓库根目录）：node relay/test/live-codex-art.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', '..');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const data = tmp('live-codex-relay-');
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: path.join(ROOT, 'relay'), env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// ---- 假的“大脑”电脑：跑秘书 / 负责 AI（按脚本调工具） ----
const FEATURES = ['upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'evidence', 'claim', 'lead', 'secretary', 'help', 'sup_images', 'done_mark'];
async function brain() {
  const msgs = [];
  const replies = new Map();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  const reply = (m) => ws.send(JSON.stringify(m));
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') return;
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    if (m.reqId && m.t !== 'sup_run') reply({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise((r) => (ws.onopen = r));
  reply({ t: 'hello', machine: { id: 'a-brain', name: '大脑（假）' }, projects: [{ id: 'chat', name: '普通对话', path: '/brain/chat', isGit: false, chat: true }], running: [], features: FEATURES });
  reply({ t: 'synced' });
  let rq = 0;
  return {
    msgs,
    call: (roundId, tool, args) => new Promise((r) => { const reqId = `q${++rq}`; replies.set(reqId, r); reply({ t: 'sup_call', reqId, roundId, tool, args }); }),
    done: (roundId) => reply({ t: 'sup_done', roundId, ok: true, text: '' }),
    waitFor: async (pred, what, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(50); } throw new Error(`等不到 ${what}\n${log.slice(-2000)}`); },
  };
}

// ---- 真电脑端（这个工作树的 agent），项目是一个临时目录 ----
const home = tmp('live-codex-home-');
const proj = tmp('live-codex-art-');
fs.writeFileSync(path.join(proj, 'README.md'), '# 美术实测\n');
const cfgFile = path.join(home, 'config.json');
fs.writeFileSync(cfgFile, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-123456', machineId: 'pc-real', machineName: '台式机（实测）', projects: [{ id: 'art', name: 'artlive', path: proj }] }, null, 2));
const agentEnv = { ...process.env, ERRAND_HOME: path.join(home, 'errand'), ERRAND_SECRETS_DIR: path.join(home, 'secrets') };
delete agentEnv.OPENAI_API_KEY;
const agent = spawn('npx', ['tsx', 'src/index.ts', cfgFile], { cwd: path.join(ROOT, 'agent'), env: agentEnv, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let alog = '';
agent.stdout.on('data', (d) => (alog += d));
agent.stderr.on('data', (d) => (alog += d));

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const b = await brain();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cpend = new Map();
client.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'reply' && cpend.has(m.reqId)) { cpend.get(m.reqId)(m); cpend.delete(m.reqId); } };
await new Promise((r) => (client.onopen = r));
let cq = 0;
const creq = (m) => new Promise((r) => { const reqId = `c${++cq}`; cpend.set(reqId, r); client.send(JSON.stringify({ ...m, reqId })); });
const isLead = (T, trigger) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T && (!trigger || m.trigger === trigger);
const t0 = Date.now();
const since = () => `${Math.round((Date.now() - t0) / 1000)}s`;

try {
  // 1. 真电脑端连上、上报 Codex 订阅的型号列表
  let rt;
  for (let i = 0; i < 120; i++) {
    rt = (await creq({ t: 'routing_get' })).data;
    if (rt?.lists?.some((l) => l.source === 'codex_cache' && l.machines.includes('台式机（实测）'))) break;
    await sleep(500);
  }
  const cache = rt?.lists?.find((l) => l.source === 'codex_cache');
  check(!!cache, `真电脑端上报了 Codex 订阅的型号列表（${cache?.models.length ?? 0} 个）`, alog.slice(-1500));
  const gpt = cache?.models.find((m) => m.kind === 'text' && !m.hidden)?.id;
  console.log('  订阅能用的型号：', cache?.models.map((m) => m.id + (m.hidden ? '(隐藏)' : '')).join(', '));
  // 2. 分工表：美术工人的文字型号跟“写代码”那行 → 改成订阅里的 GPT 型号（在设置页手动改一样）
  const set = await creq({ t: 'routing_set', role: 'code', model: gpt });
  check(set.ok && set.data?.effective?.code?.model === gpt, `分工表“写代码”改成 ${gpt}`, set.error);
  console.log('  画图那行：', set.data?.effective?.art?.model, '（只登录 ChatGPT 订阅时是 codex-image-gen：用 Codex 自带的 image_gen 画）');

  // 3. 开事项，负责 AI 派一个美术类工人（role art）
  client.send(JSON.stringify({ t: 'sup_send', text: '帮我开个事项：画个图标' }));
  const sec = await b.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary', '秘书轮');
  const ct = await b.call(sec.roundId, 'create_task', { title: '画太阳图标（实测）', text: '画一个太阳图标' });
  const T = ct.data?.taskId;
  check(ct.ok && T, '开了事项', ct.error);
  b.done(sec.roundId);
  const first = await b.waitFor(isLead(T), '负责 AI 第一轮');
  b.done(first.roundId);
  await sleep(300);
  client.send(JSON.stringify({ t: 'lead_send', taskId: T, text: '开始画吧' }));
  const lead = await b.waitFor(isLead(T, 'user'), '用户发话的那一轮');
  const cw = await b.call(lead.roundId, 'create_worker', {
    project: 'artlive',
    machine: '台式机（实测）',
    role: 'art',
    title: '画太阳图标',
    text: '在项目里新建 out/sun.svg：一个简单的太阳图标（64x64 的 SVG，黄色圆形加 8 条光芒）。只建这一个文件，不要做别的。做完按要求回报。',
  });
  check(cw.ok && cw.data?.model === gpt, `create_worker 按分工表定型号：${cw.data?.model}`, JSON.stringify(cw.data ?? cw.error));
  console.log('  派活说明：', cw.data?.routing);
  const sid = cw.data?.sessionId;

  // 4. 工人起来干活（Codex）、回报
  // 负责 AI 的这一轮可能先结束（relay 收到工人开工 / 回报会另开一轮）：换成最新的那一轮接着看
  let row, lastState = '', roundId = lead.roundId;
  for (let i = 0; i < 300; i++) {
    const next = b.msgs.filter(isLead(T)).pop();
    if (next) {
      b.msgs.splice(0, b.msgs.length, ...b.msgs.filter((m) => !isLead(T)(m)));
      roundId = next.roundId;
      console.log(`  [${since()}] 负责 AI 新的一轮（${next.trigger}）`);
    }
    const r = await b.call(roundId, 'read_worker', { sessionId: sid, limit: 40 });
    if (r.ok) {
      row = r.data;
      if (row.status !== lastState) console.log(`  [${since()}] 工人状态：${row.status}`);
      lastState = row.status;
      if (row.events?.some((e) => e.kind === 'result')) break;
    } else if (i % 10 === 0) console.log('  read_worker：', r.error);
    await sleep(2000);
  }
  const evs = JSON.stringify(row?.events ?? []);
  console.log('  最后的事件：', evs.slice(-1500));
  check(/codex|gpt/i.test(evs) || /sun\.svg/.test(evs), '时间线里有 Codex 工人干活的记录');
  const svg = path.join(proj, 'out', 'sun.svg');
  check(fs.existsSync(svg) && /<svg/i.test(fs.readFileSync(svg, 'utf8')), '工人真的画出了 out/sun.svg', fs.existsSync(svg) ? fs.readFileSync(svg, 'utf8').slice(0, 200) : '没有文件');
  const rep = row?.events?.find((e) => e.kind === 'report');
  check(rep?.status === 'done' && row?.events?.some((e) => e.kind === 'result' && e.ok), `工人回报 done 并结束这一轮（状态 ${row?.status}）：${rep?.text ?? ''}`);
  if (fs.existsSync(svg)) { fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true }); fs.copyFileSync(svg, path.join(ROOT, 'out', 'live-codex-sun.svg')); }
  fs.writeFileSync(path.join(ROOT, 'out', 'live-codex-art.json'), JSON.stringify({ model: gpt, create_worker: cw.data, status: row?.status, events: row?.events }, null, 2));
  b.done(roundId);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败（${since()}）`);
if (bad) console.log('--- 电脑端日志 ---\n' + alog.slice(-3000));
for (const p of [relay, agent]) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
  else p.kill();
}
await sleep(500);
process.exit(bad ? 1 : 0);
