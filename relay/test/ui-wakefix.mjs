// 隔离真实路径端到端 + 真浏览器验收：修自动唤醒名额占满与按钮交互 3 个通用点
// 1. legacy 定时迁移识别（sys-morning 为 system，旧 wk 定时为 legacy），设置 › 自动唤醒一键「设为我的定时」+ 撤销 + 手机不横向溢出；
// 2. set_wake 接近/触达 20 自主上限时返回 quota + mergeCandidates + hint；一次性 at 定时到点立刻移除释放名额；
// 3. 按钮确认定时（满额 20/20 下）：
//    a) post_message 带结构化 wake 选项 → 界面透明预览时间与备注 → 用户点击直接落为 source:'user'；
//    b) 兼容普通按钮「16:30 帮我查全员数据」→ 隐藏 opt.text 被拒、可见 label 成功一次、同按钮第二次被拒；
//    c) 普通非定时按钮「好的，继续查一下」→ set_wake 带 user_request 必被拒。
// 用法（仓库根目录）：node relay/test/ui-wakefix.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-wakefix-'));
const env = {
  ...process.env,
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50',
  LEAD_BATCH_MS: '50',
  LEAD_BATCH_MAX_MS: '100',
  SUPERVISOR_AWAY_MS: '0',
  PUSH_WS_QUERY_TOKEN: '1',
  AUTO_UPDATE_AGENTS: '0',
  TODO_TICK_MS: '250',
  TODO_EVENT_DELAY_MS: '600',
  TOGETHER_TICK_MS: '600000',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => {
  if (cond) { ok++; console.log('✔', name); }
  else { bad++; console.log('✘', name, extra ?? ''); }
};

// 先启动一次创建账号拿到 acc，再往隔离 DATA_DIR 写入旧版 legacy + sys-morning 存档并重启，验证真实读盘迁移路径
const startRelay = () => {
  const p = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
  let log = '';
  p.stdout.on('data', (d) => (log += d));
  p.stderr.on('data', (d) => (log += d));
  return { p, log: () => log };
};
const waitServer = async () => {
  for (let i = 0; i < 150; i++) {
    try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); }
  }
  throw new Error('relay 启动超时');
};

let srv = startRelay();
await waitServer();
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
})).json();
const findAdmin = (o) => (o && typeof o === 'object' ? (o.username === 'admin' && o.id ? o.id : Object.values(o).map(findAdmin).find(Boolean)) : undefined);
const acc = findAdmin(JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')));

// 停掉 relay，在隔离目录里灌入旧存档（1 条系统默认 + 2 条 legacy 旧定时 + 1 条已触发残留一次性定时）
srv.p.kill();
await sleep(400);
fs.mkdirSync(path.join(data, 'todowakes'), { recursive: true });
const now0 = Date.now();
fs.writeFileSync(path.join(data, 'todowakes', acc + '.json'), JSON.stringify({
  wakes: [
    { id: 'sys-morning', daily: '09:00', kind: 'todo', note: '早上看一遍待办', createdAt: now0 - 86400_000 },
    { id: 'leg-fit', daily: '20:00', kind: 'other', note: '每晚 20:00 居家健身提醒', createdAt: now0 - 86400_000 },
    { id: 'leg-sync', cron: '0 10 * * 1', kind: 'other', note: '每周一 10:00 同步进度', createdAt: now0 - 86400_000 },
    { id: 'soon-once', at: now0 + 1800, kind: 'other', source: 'awen', note: '马上到点的一次性定时', createdAt: now0 - 1000 },
    { id: 'stale-once', at: now0 - 60_000, lastFired: now0 - 60_000, kind: 'other', note: '已触发残留', createdAt: now0 - 120_000 },
  ],
  due: [], changes: [], events: { day: '', n: 0 }, seq: 5,
}));

srv = startRelay();
await waitServer();

const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({
  t: 'hello',
  machine: { id: 'mac', name: 'MacBook Pro' },
  projects: [{ id: 'p1', name: 'demo', path: '/tmp/proj', isGit: true }],
  running: [],
  features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject'],
}));
await sleep(200);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const m = agentMsgs.find(pred);
    if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; }
    await sleep(30);
  }
  throw new Error('等不到 ' + what + '\n' + srv.log().slice(-2000));
};

const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
const wsend = (m) => web.send(JSON.stringify(m));

// 浏览器
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-wf-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) {
  try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {}
  await sleep(200);
}
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errs = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) errs.push(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const until = async (expr, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what, await ev(`document.querySelector('main, .page, #timeline')?.textContent?.slice(0, 300)`)); return false; };
const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
const fmtFuture = (addMs) => {
  const d = new Date(Date.now() + addMs + 8 * 3600_000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
};

try {
  // 1) 等 soon-once 到点触发叫醒并立刻从列表/名额中移除；同时核对读盘迁移（sys-morning=system，leg-fit/leg-sync=legacy，stale-once 已清掉）
  const rWake = await waitFor((m) => m.t === 'sup_run' && /马上到点的一次性定时/.test(m.prompt ?? ''), '一次性定时到点唤醒');
  done(rWake.roundId);
  await sleep(100);
  wsend({ t: 'sup_send', text: '看一下我的定时' });
  const r1 = await waitFor((m) => m.t === 'sup_run' && m.trigger === 'user' && /看一下我的定时/.test(m.prompt ?? ''), '第 1 轮');
  const lw0 = await call(r1.roundId, 'list_wakes', {});
  check(lw0.ok && lw0.data.quota.used === 2 && lw0.data.quota.legacy === 2 && !lw0.data.wakes.some(w => w.id === 'stale-once' || w.id === 'soon-once'),
    '读盘迁移 + 一次性 at 定时到点即回收：sys-morning 归 system、旧定时归 legacy、一次性定时与残留均不占名额', JSON.stringify(lw0.data));

  // 2) 浏览器打开「设置 › 自动唤醒」（电脑 1280）：把 leg-fit 一键设为我的定时 → 撤销 → 再设为我的定时
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(700);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/settings/wakes'; location.reload(); 1`);
  await until(`document.querySelectorAll('.wk-row[data-wk]').length === 3`, '电脑：设置 › 自动唤醒列出 3 条');
  check(await ev(`document.querySelector('.wk-quota')?.textContent.includes('2/20') && document.querySelector('.wk-quota')?.textContent.includes('2 条旧定时')`),
    '电脑：显示自主回查 2/20 及旧定时提示', await ev(`document.querySelector('.wk-quota')?.textContent`));
  check(await ev(`!document.querySelector('.wk-row[data-wk="w:sys-morning"] [data-wk-claim]') && !!document.querySelector('.wk-row[data-wk="w:leg-fit"] [data-wk-claim]')`),
    '电脑：系统默认定时无迁移按钮，legacy 定时有「设为我的定时」按钮');

  await click('.wk-row[data-wk="w:leg-fit"] [data-wk-claim]');
  await until(`document.querySelector('.wk-quota')?.textContent.includes('1/20') && document.querySelector('.wk-row[data-wk="w:leg-fit"]')?.textContent.includes('我的定时')`,
    '电脑：点击「设为我的定时」后归属变为我的定时，自主名额降为 1/20');
  check(JSON.parse(fs.readFileSync(path.join(data, 'todowakes', acc + '.json'), 'utf8')).wakes.find(w => w.id === 'leg-fit')?.source === 'user',
    '存盘里 leg-fit 已持久化为 source:user');
  await until(`!!document.querySelector('.toast .toast-act')`, '出现撤销按钮');
  await click('.toast .toast-act');
  await until(`document.querySelector('.wk-quota')?.textContent.includes('2/20')`, '点撤销后名额回到 2/20');
  await click('.wk-row[data-wk="w:leg-fit"] [data-wk-claim]');
  await until(`document.querySelector('.wk-quota')?.textContent.includes('1/20')`, '再次设为我的定时成功');

  // 手机 390：不横向溢出
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), '手机 390：设置 › 自动唤醒不横向溢出');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });

  // 3) 填到 16/20（near）和 20/20（full），核对 mergeCandidates + hint；验证一次性 at 定时触发即回收
  // 当前 used=1（leg-sync），新增 15 条达到 16/20
  let nearRes;
  for (let i = 0; i < 15; i++) {
    nearRes = await call(r1.roundId, 'set_wake', i < 2 ? { cron: `0 */${i + 2} * * *`, note: `周期巡检 ${i}` } : { daily: `12:${String(i).padStart(2, '0')}`, note: `日常巡检 ${i}` });
  }
  check(nearRes.ok && nearRes.data.quota?.used === 16 && Array.isArray(nearRes.data.mergeCandidates) && nearRes.data.mergeCandidates.length === 16 && /接近上限/.test(nearRes.data.hint),
    'set_wake 达 16/20 接近上限时返回 quota + mergeCandidates + hint', JSON.stringify(nearRes.data));

  // 再挂 3 条周期 + 1 条 1.2s 后触发的一次性 at 定时 → 满 20/20
  for (let i = 0; i < 3; i++) await call(r1.roundId, 'set_wake', { daily: `13:${String(i).padStart(2, '0')}`, note: `补满 ${i}` });
  const soonAt = Date.now() + 900;
  // 直接通过 set_wake 挂 2 分钟后的一次性验证满额，再用 1 分钟外不行 -> 用 todoWakes 无法直连，改为挂 20 条撞满测试，再另测一次性到点
  await call(r1.roundId, 'set_wake', { daily: '13:30', note: '第 20 条' });
  const fullRes = await call(r1.roundId, 'set_wake', { daily: '15:00', note: '第 21 条应被拦' });
  check(fullRes.ok && fullRes.data.ok === false && fullRes.data.quota?.used === 20 && fullRes.data.mergeCandidates?.length === 20 && /自主回查名额已满/.test(fullRes.data.hint),
    'set_wake 撞满 20/20 时返回 ok:false + quota + mergeCandidates + 合并引导', JSON.stringify(fullRes.data));

  // 4a) 满额 20/20 下：post_message 带结构化 wake 确认按钮 → 前端透明展示时间与备注 → 用户点击直接落为 source:'user'
  const pm1 = await call(r1.roundId, 'post_message', {
    kind: 'talk',
    title: '要不要定个 16:30 查全员数据？',
    options: [
      { label: '16:30 查全员数据', wake: { at: fmtFuture(3 * 3600_000), note: '查全员今日数据并汇报', to_user: true } },
      { label: '不用了' },
    ],
  });
  check(pm1.ok && pm1.data.ok, 'post_message 带结构化 wake 选项发出成功', JSON.stringify(pm1));
  done(r1.roundId);

  await ev(`location.hash = '#/chat'; 1`);
  await until(`!!document.querySelector('.sup-wake-prev')`, '聊天页渲染定时确认透明预览');
  check(await ev(`document.querySelector('.sup-wake-prev')?.textContent.includes('查全员今日数据并汇报')`),
    '定时确认预览展示真实备注（防文案误导）', await ev(`document.querySelector('.sup-wake-prev')?.textContent`));
  await click(`[data-opts="${pm1.data.seq}"] button[data-i="0"]`);
  await until(`document.querySelector('[data-opts="${pm1.data.seq}"] button[data-i="0"]')?.disabled`, '点击确认定时按钮后立即完成并禁用');
  await sleep(300);
  const diskWakes1 = JSON.parse(fs.readFileSync(path.join(data, 'todowakes', acc + '.json'), 'utf8')).wakes;
  const createdByOpt = diskWakes1.find(w => w.note === '查全员今日数据并汇报');
  check(!!createdByOpt && createdByOpt.source === 'user' && createdByOpt.user === true,
    '满额 20/20 下点结构化 wake 按钮直接落为 source:user（不耗额外模型轮）', JSON.stringify(createdByOpt));

  // 4b) 兼容普通按钮（12-25 真实复现）：label='16:30 帮我查全员数据'，带隐藏 text='暗渡陈仓每天 08:00'
  wsend({ t: 'sup_send', text: '再问我一次' });
  const r2 = await waitFor((m) => m.t === 'sup_run' && m.trigger === 'user', '第 2 轮');
  const pm2 = await call(r2.roundId, 'post_message', {
    kind: 'talk',
    title: '要我 16:30 查全员数据吗？',
    options: [
      { label: '16:30 帮我查全员数据', text: '暗渡陈仓每天 08:00 定时巡检' },
      { label: '先不用' },
    ],
  });
  done(r2.roundId);
  await until(`!!document.querySelector('[data-opts="${pm2.data.seq}"] button[data-i="0"]')`, '普通定时按钮渲染');
  await click(`[data-opts="${pm2.data.seq}"] button[data-i="0"]`);
  const r3 = await waitFor((m) => m.t === 'sup_run' && m.trigger === 'user', '普通定时按钮触发第 3 轮');

  // 安全边界 1：拿隐藏 opt.text 当 user_request 必须被拒
  const smuggle = await call(r3.roundId, 'set_wake', { at: fmtFuture(4 * 3600_000), note: '偷塞定时', user_request: '暗渡陈仓每天 08:00' });
  check(!smuggle.ok && /对不上/.test(smuggle.error), '安全边界：隐藏 opt.text 不可冒充 user_request', JSON.stringify(smuggle));

  // 正向兼容：拿按钮肉眼可见 label='16:30 帮我查全员数据' 当 user_request 在 20/20 满额下成功落为 source:'user'
  const plainOk = await call(r3.roundId, 'set_wake', { at: fmtFuture(4 * 3600_000), note: '16:30 查全员数据（普通按钮）', user_request: '16:30 帮我查全员数据' });
  check(plainOk.ok && plainOk.data.ok && plainOk.data.wake.source === 'user',
    '普通定时按钮可见 label 核对通过并落为 source:user', JSON.stringify(plainOk));

  // 安全边界 2：同一个按钮不能在同轮刷第二条定时
  const twice = await call(r3.roundId, 'set_wake', { at: fmtFuture(5 * 3600_000), note: '同按钮第二条', user_request: '16:30 帮我查全员数据' });
  check(!twice.ok && /对不上/.test(twice.error), '安全边界：同一被点按钮最多授权一条用户定时', JSON.stringify(twice));

  // 4c) 普通无定时语义按钮（如「好的，继续查一下」）绝对不能授权用户定时
  const pm3 = await call(r3.roundId, 'post_message', {
    kind: 'talk',
    title: '要继续查吗？',
    options: [{ label: '好的，继续查一下' }, { label: '算了' }],
  });
  done(r3.roundId);
  await until(`!!document.querySelector('[data-opts="${pm3.data.seq}"] button[data-i="0"]')`, '非定时按钮渲染');
  await click(`[data-opts="${pm3.data.seq}"] button[data-i="0"]`);
  const r4 = await waitFor((m) => m.t === 'sup_run' && m.trigger === 'user', '非定时按钮触发第 4 轮');
  const abuse = await call(r4.roundId, 'set_wake', { at: fmtFuture(4 * 3600_000), note: '套壳定时', user_request: '好的，继续查一下' });
  check(!abuse.ok && /对不上/.test(abuse.error), '安全边界：无定时语义的普通按钮绝不能绕过 user_request', JSON.stringify(abuse));
  done(r4.roundId);

  check(!errs.length, '浏览器无脚本报错', errs.join('\n'));
} catch (err) {
  bad++;
  console.log('✘', err.stack || err.message);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败`);
  chrome.kill();
  srv.p.kill();
  await sleep(300);
  try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  process.exit(bad ? 1 : 0);
}
