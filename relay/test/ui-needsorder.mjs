// 真浏览器：「待你处理」的顺序和倒计时（relay/src/needsorder.ts、relay/public/needsorder.js、relay/src/pendingexpiry.ts）。真 relay，模拟电脑。
// 1. 按规矩里的档排：执行 AI 直接问的带时限的有倒计时；同一事项里有急的整组提前；手机、电脑、list_asks 一个顺序
// 2. 换一份规矩，不刷新页面顺序跟着变；没写优先级的用默认顺序，不问模型
// 3. 快到期推一次提醒，过期了标“已过期”、排到最后
// 用法（仓库根目录）：node relay/test/ui-needsorder.mjs relay [截图前缀，默认 needsorder]；加 --shots 只截图不核对（给改之前的版本用）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
const RELAY = process.argv[2] ?? 'relay', NAME = process.argv[3] ?? 'needsorder', SHOTS = process.argv.includes('--shots');
const free = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await free(), dport = await free();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-needsorder-'));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', UASK_TICK_MS: '200', UASK_REMIND_BEFORE_MS: '4000', NEEDS_ORDER_WAIT_MS: '200', NEEDS_ORDER_TICK_MS: '1000' } });
let log = '';
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
let ok = 0, bad = 0, chrome;
const check = (c, name, extra) => { if (SHOTS) return; if (c) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const until = async (fn, what, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(50); } if (SHOTS) return; throw new Error('等不到 ' + what + '\n' + log.slice(-1500)); };
const open = async (role, token) => { const ws = new WebSocket(`ws://127.0.0.1:${port}/${role === 'push' ? 'push-ws?' : 'ws?role=' + role + '&'}token=${token}`), msgs = []; ws.onmessage = (e) => { const m = JSON.parse(e.data); msgs.push(m); ws.on?.(m); }; await new Promise((r) => (ws.onopen = r)); return { ws, msgs, send: (m) => ws.send(JSON.stringify(m)) }; };
try {
  await until(() => fetch(`http://127.0.0.1:${port}/api/version`).then(() => true, () => false), 'relay 启动');
  // 模拟电脑：读规矩、对档照输入里的字答，记下问了几次
  const asked = [];
  const agent = await open('agent', 'agtok-123456');
  agent.ws.on = (m) => {
    if (m.t === 'sup_run') {
      let q; try { q = JSON.parse(m.prompt); } catch {}
      if (!q?.needsOrder) return m.trigger === 'user' ? undefined : agent.send({ t: 'sup_done', roundId: m.roundId, ok: false, text: '' }); // 别的判断都没答上来：问题原样留给用户
      asked.push(q);
      const tiers = (t) => (t.includes('客户') ? ['客户的事', '其他'] : ['验收', '其他']);
      const text = q.items
        ? { items: q.items.map((x) => ({ id: x.id, tier: q.tiers[0].text === '验收' ? (x.kind === 'accept' ? 1 : 2) : /客户/.test(x.title) ? 1 : 2 })) }
        : { from: [1], tiers: tiers(q.rules[0].text), ...(/等得久/.test(q.rules[0].text) ? { same: 'old' } : {}) };
      return agent.send({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify(text) });
    }
    if (m.reqId && m.t !== 'sup_reply') agent.send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  agent.send({ t: 'hello', machine: { id: 'mac', name: '示例电脑' }, projects: [{ id: 'p1', name: '官网改版', path: '/tmp/site', isGit: true }, { id: 'p2', name: '订单系统', path: '/tmp/order', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'manager', 'needs_order'] });
  await sleep(300);
  const { token } = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await open('client', token);
  let n = 0;
  const call = async (m) => { const reqId = 'r' + ++n; web.send({ ...m, reqId }); const r = await until(() => web.msgs.find((x) => x.t === 'reply' && x.reqId === reqId), m.t); if (!r?.ok) throw new Error(m.t + ' ' + r?.error); return r.data; };
  const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
  const push = await open('push', dev.token);
  push.ws.on = (m) => { if (m.t === 'push' || m.t === 'clear') push.send({ t: 'ack', id: m.id }); };
  push.send({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] });

  await call({ t: 'mem_set', text: '# 通用\n- 先说结论\n- 待你处理先放客户的事\n' });
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const make = async (title, project) => { const { task } = await call({ t: 'task_create', title, text: title, projectId: 'mac/' + project, machineId: 'mac' }); return { id: task.id, sid: task.sessionIds[0] }; };
  const end = async (sid, report) => { ev(sid, { kind: 'status', state: 'running' }); ev(sid, { kind: 'report', ...report }); ev(sid, { kind: 'status', state: 'idle' }); await sleep(120); };
  const brief = (recommend) => ({ context: '两种都能做', tradeoffs: ['快', '稳'], recommend, why: '省事' });
  const quote = await make('报价单', 'p2'), banner = await make('首页换图', 'p1'), slot = await make('预约演示时间', 'p1'), pay = await make('支付对账', 'p2');
  await end(quote.sid, { status: 'needs_decision', text: '客户要的报价按哪版发？', options: ['标准版', '优惠版'], brief: brief('标准版') });
  await end(slot.sid, { status: 'needs_decision', text: '演示约哪个时段？名额只留 12 分钟', options: ['上午', '下午'], brief: brief('上午'), expiresInSec: 720 });
  ev(pay.sid, { kind: 'status', state: 'running' });
  ev(pay.sid, { kind: 'user_ask', id: 'acc', ask: 'accept', title: '对账结果看一眼', text: '三笔差异都对上了。', options: ['没问题'] });
  ev(pay.sid, { kind: 'user_ask', id: 'login', ask: 'auth', title: '登录支付后台', text: '在手机上点确认。', options: ['我已登录'], expiresInSec: 420 });
  await sleep(150);
  await end(banner.sid, { status: 'needs_decision', text: '首页用哪张图？', options: ['蓝色', '白色'], brief: brief('蓝色') });
  await sleep(1200);

  chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${path.join(data, 'chrome')}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  const url = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} }, '浏览器');
  const cdp = new WebSocket(url), wait = new Map(), errs = [];
  await new Promise((r) => (cdp.onopen = r));
  let cid = 0;
  cdp.onmessage = (e) => { const m = JSON.parse(e.data); wait.get(m.id)?.(m.result); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description); };
  const cmd = (method, params = {}) => new Promise((r) => { wait.set(++cid, r); cdp.send(JSON.stringify({ id: cid, method, params })); });
  const js = async (x) => (await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result?.value;
  const shot = async (f) => { fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/${NAME}-${f}.png`, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).data, 'base64')); console.log('shot', `out/${NAME}-${f}.png`); };
  await cmd('Runtime.enable'); await cmd('Page.enable');
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('rc_token', ${JSON.stringify(token)})` });
  const show = async (w, h, mobile) => { await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile }); await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/?${w}#/needs` }); await until(() => js(`document.querySelectorAll('.needs-page h2').length >= 4`), '待你处理页'); await js(`document.querySelectorAll('.rn-close,[data-rn-close]').forEach(x => x.click())`); await sleep(900); };
  const groups = () => js(`[...document.querySelectorAll('.needs-page h2 a')].map(a => a.textContent.replace(/^#\\d+\\s*/, '')).join('、')`);
  const cards = () => js(`[...document.querySelectorAll('.needs-page .pcard')].map(c => (c.querySelector('.ua-title, .md-body, .card-md, .pcard-text')?.textContent ?? c.textContent).trim().slice(0, 14)).join(' | ')`);
  const settle = async (want, what) => { await until(async () => (await groups()) === want, what, 6000).catch(() => {}); const g = await groups(); check(g === want, what, g); };

  await show(390, 844, true);
  await settle('报价单、支付对账、预约演示时间、首页换图', '手机：规矩第一档（客户的事）在前，其余快到期的在前');
  check(/登录支付后台.*对账结果/.test(await cards()), '同一事项里急的在前，整组跟着提前', await cards());
  const left = await js(`document.querySelector('[data-dcard="${slot.sid}"] .ua-left')?.textContent`);
  check(/^1[01]:\d\d 后过期$/.test(left ?? ''), '执行 AI 直接问的也有倒计时', left);
  await shot('phone');
  await js(`document.querySelector('.page').scrollTop = 620`); await sleep(300); await shot('phone-2');
  web.send({ t: 'sup_send', text: '现在有哪些在等我' });
  const sec = await until(() => agent.msgs.find((m) => m.t === 'sup_run' && m.trigger === 'user'), 'Awen 轮');
  const list = async () => { const reqId = 'c' + ++n; agent.send({ t: 'sup_call', reqId, roundId: sec.roundId, tool: 'list_asks', args: {} }); return (await until(() => agent.msgs.find((m) => m.t === 'sup_reply' && m.reqId === reqId), 'list_asks'))?.data; };
  const order = (l) => [...new Set((l?.asks ?? []).map((a) => a.task.replace(/^#\d+ /, '')))].join('、');
  if (!SHOTS) { const l = await list(); check(order(l) === await groups() && l.asks.find((a) => a.id === 's:' + slot.sid).expires, 'list_asks 和页面一个顺序，带几点过期', order(l)); }
  await show(1280, 800, false);
  await settle('报价单、支付对账、预约演示时间、首页换图', '电脑：同样的顺序');
  await shot('desk');
  if (!SHOTS) {
    const q0 = asked.length;
    check(asked.filter((q) => q.rules).length === 1, '规矩只读一次', q0);
    await show(390, 844, true); await sleep(2500);
    check(asked.length === q0, '刷新、过一阵都不再问模型', asked.length - q0);
    await call({ t: 'mem_set', text: '# 通用\n- 先说结论\n- 待你处理先放要验收的，同一类等得久的在前\n' });
    await settle('支付对账、预约演示时间、报价单、首页换图', '换一份规矩：不刷新，顺序跟着变');
    check(order(await list()) === await groups(), 'list_asks 也跟着变');
    const q1 = asked.length;
    await call({ t: 'mem_set', text: '# 通用\n- 先说结论\n' });
    await settle('支付对账、预约演示时间、首页换图、报价单', '没写优先级：有时限的在前（快到期的先），其余新的在前');
    check(asked.length === q1, '没写优先级的不问模型');
    // 快到期、过期
    const flash = await make('临时放号', 'p1');
    await end(flash.sid, { status: 'blocked', text: '去前台签到', options: ['我已签到'], expiresInSec: 7 });
    await settle('临时放号、支付对账、预约演示时间、首页换图、报价单', '新来的更急：排到最前');
    const p = await until(() => push.msgs.find((m) => m.t === 'push' && m.tag === 's:' + flash.sid), '到期前的推送');
    check(/^快过期了/.test(p.title) && p.level === 'ask' && /分钟后过期/.test(p.body), '快到期推一次提醒', JSON.stringify(p));
    await settle('支付对账、预约演示时间、首页换图、报价单、临时放号', '过期了：排到最后');
    check((await js(`document.querySelector('[data-dcard="${flash.sid}"] .ua-left')?.textContent`)) === '已过期', '标“已过期”，按钮还在', await js(`document.querySelector('[data-dcard="${flash.sid}"]')?.textContent`));
    check(push.msgs.filter((m) => m.t === 'push' && m.tag === 's:' + flash.sid).length === 1 && push.msgs.some((m) => m.t === 'clear' && m.tag === 's:' + flash.sid), '只提醒一次，过期后清掉通知');
  }
  check(!errs.length, '页面没有脚本报错', errs.join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome?.kill(); relay.kill(); await sleep(300);
fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
process.exit(bad ? 1 : 0);
