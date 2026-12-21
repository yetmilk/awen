// 真浏览器检查（本机 Chrome，无头）：秘书聊天顶上的事项看板——按 relay 算的状态分组（已停 / 等你 / 在干活 / 在等条件 / 观察中 / 做完）、“新”标记、点了进事项；
// 秘书不再定时发“事项进展”汇总消息。截图写到 out/board-*.png
// 用法（在仓库根目录）：node relay/test/ui-board.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const CLOCK_MS = 8 * 60_000;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100',
  SECRETARY_REPORT_MS: '700', SECRETARY_REPORT_CHECK_MS: '100',
  // 看板状态：阈值用真实的（负责 AI 5 分钟没接着做算已停），把时钟往后拨 8 分钟模拟“事项建好、负责 AI 停了 8 分钟”；网页里的时钟也拨一样多
  TASK_STATE_TEST_CLOCK_MS: String(CLOCK_MS), TASK_STATE_TICK_MS: '200', STALL_TICK_MS: '3600000',
};
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent（新版：有 report）
const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
  else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'report'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const newTask = async (title, fn) => {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id, `负责 AI ${title} 第一轮`);
  if (fn) await fn(r.roundId);
  done(r.roundId);
  await sleep(150);
  return id;
};

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
fs.mkdirSync('out', { recursive: true });
// 网页里的“现在”也往后拨 8 分钟（和 relay 一致：看板上的“已等 / 多久没动作”按真实场景显示）
await cmd('Page.enable');
await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const D = Date, off = ${CLOCK_MS}; class FD extends D { constructor(...a) { a.length ? super(...a) : super(D.now() + off); } static now() { return D.now() + off; } } globalThis.Date = FD; })();` });

try {
  const A = await newTask('登录页改版', async (rid) => {
    await call(rid, 'update_status', { text: '首页样式改好了，在等你定按钮颜色。' });
    await call(rid, 'say', { text: '登录按钮用**蓝色**还是**黑色**？我建议黑色，和整体风格更搭。', awaitUser: true, brief: '登录按钮用蓝色还是黑色？', options: ['黑色（推荐）', '蓝色'] });
  });
  const B = await newTask('支付对接', async (rid) => {
    await call(rid, 'update_status', { text: '支付回调写好了，测试环境要用的商户密钥还没有。' });
    await call(rid, 'ask_for_help', { text: '要测试环境的支付商户密钥，谁能给一下' });
  });
  const C = await newTask('日志清理', async (rid) => {
    await call(rid, 'update_status', { text: '旧日志的清理脚本写好了，正在测试环境跑一遍。跑完看磁盘占用降了多少，再决定要不要加定时任务；之后还要补文档。' });
  });
  const E = await newTask('排行榜周榜', async (rid) => {
    await call(rid, 'update_status', { text: '周榜接口改好了，工人在补测试。' });
  });
  const D = await newTask('推送提醒文案', async (rid) => {
    await call(rid, 'mark_done', { result: '推送文案改好了，已合并上线' });
  });
  await sleep(2000);
  const st = async () => JSON.parse(await ev(`JSON.stringify((() => {
    const b = document.querySelector('#board');
    return { shown: !!b && !b.hidden, open: !!b?.querySelector('.board-body'), bar: b?.querySelector('.board-bar')?.innerText.replace(/\\s+/g, ' ') ?? '', ask: !!b?.querySelector('.board-bar.has-ask .bpill'), since: b?.querySelector('.board-since')?.innerText ?? '',
      groups: [...(b?.querySelectorAll('.bgroup') ?? [])].map((g) => ({ k: [...g.classList].find((c) => c.startsWith('t-')), open: g.classList.contains('open'), head: g.querySelector('.bgroup-head').innerText.replace(/\\s+/g, ' '), fresh: !!g.querySelector('.bgroup-head .bnew'),
        rows: [...g.querySelectorAll('.brow')].map((r) => ({ t: r.querySelector('.brow-t')?.innerText, line: r.querySelector('.brow-line')?.innerText ?? '', isNew: r.classList.contains('new'), h: r.getBoundingClientRect().height })) })),
      top: b ? b.getBoundingClientRect().top : -1, h: b ? b.getBoundingClientRect().height : 0, vh: innerHeight, emoji: /[\\u{1F300}-\\u{1FAFF}\\u2600-\\u27BF]/u.test(b?.innerText ?? '') };
  })())`) || '{}');
  const toggle = () => ev(`document.querySelector('.board-bar').click(); 1`);
  for (const [name, w, h, mobile] of [['mobile', 390, 844, true], ['desktop', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(800);
    await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.removeItem('errand.board.seen'); location.hash = '#/'; location.reload(); 1`);
    await sleep(2500);
    let s = await st();
    check(s.shown && !s.open, `${name}：Awen 聊天顶上有看板，默认折叠`, JSON.stringify(s));
    check(s.h <= 44, `${name}：折叠时只是薄薄一条`, s.h);
    check(/1 件等你/.test(s.bar) && s.ask, `${name}：有等你回答时折叠条上醒目提示`, s.bar);
    check(!/新/.test(s.bar), `${name}：第一次打开不标变化`, s.bar);
    check(!s.emoji, `${name}：看板里没有 emoji`, s.bar);
    if (name === 'mobile') {
      // 负责 AI 更新了“日志清理”的现状：折叠条上“1 件有变化”
      csend({ t: 'lead_send', taskId: C, text: '跑完了吗' });
      const lr = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === C, '日志清理 第二轮').catch(() => null);
      if (lr) { await call(lr.roundId, 'update_status', { text: '清理脚本在测试环境跑完了，磁盘占用从 82% 降到 41%。下一步加每天凌晨的定时任务。' }); done(lr.roundId); }
      await sleep(800);
      s = await st();
      check(/1 新/.test(s.bar) && !s.open, `${name}：折叠条上“1 新”，不自动展开`, s.bar);
      await shot(`out/board-mobile-collapsed.png`);
    }
    await toggle();
    await sleep(300);
    s = await st();
    check(s.open, `${name}：点了展开`);
    check(s.h <= s.vh * 0.5 + 1, `${name}：展开后最多半屏`, `${s.h} / ${s.vh}`);
    // 负责 AI 标了做完的“推送提醒文案”已经自动关闭，不在看板上（没有“做完待关闭”组）
    check(JSON.stringify(s.groups?.map((g) => g.k)) === JSON.stringify(['t-stopped', 't-ask', 't-waiting']), `${name}：分组顺序 已停 / 等你 / 在等条件（做完的自动关闭了，不在看板上）`, JSON.stringify(s.groups));
    check(JSON.stringify(s.groups?.map((g) => g.open)) === JSON.stringify([true, true, false]), `${name}：已停、等你默认展开，在等折叠成一行数字`, JSON.stringify(s.groups));
    check(/已停\s*2/.test(s.bar) && !(await ev(`!!document.querySelector('.board-bar .bpill.stop')`)), `${name}：折叠条上已停是普通的色点 + 数字（不加醒目标签）`, s.bar);
    check(s.groups?.[1]?.rows?.[0]?.t === '登录页改版' && s.groups[1].rows[0].line === '登录按钮用蓝色还是黑色？', `${name}：等你那一行是标题 + 一句人话`, JSON.stringify(s.groups?.[1]));
    // 已停原因里的时长和判定一致：不少于 5 分钟的阈值（模拟过了 8 分钟）
    check(s.groups?.[0]?.rows?.length && s.groups[0].rows.every((r) => { const m = /负责 AI (\d+) 分钟没有动作/.exec(r.line); return m && +m[1] >= 5; }), `${name}：已停写明原因，时长不少于阈值（负责 AI 8 分钟没有动作）`, JSON.stringify(s.groups?.[0]));
    check(/在等条件 1/.test(s.groups?.[2]?.head ?? '') && !s.groups?.[3], `${name}：折叠的组一行数字`, JSON.stringify(s.groups?.slice(2)));
    if (name === 'mobile') {
      check(/距你上次看：1 件有变化/.test(s.since), `${name}：展开后顶上“距你上次看：1 件有变化”`, s.since);
      const row = s.groups?.[0]?.rows?.find((x) => x.t === '日志清理');
      check(row?.isNew, `${name}：“日志清理”带“新”小圆点`, JSON.stringify(s.groups?.[0]));
      await ev(`document.querySelector('.bgroup.t-waiting .bgroup-head').click(); 1`);
      await sleep(300);
      s = await st();
      check(/求助了，等 Awen 接手/.test(s.groups?.[2]?.rows?.[0]?.line ?? ''), `${name}：求助没人接：在等条件（等 Awen 接手）`, JSON.stringify(s.groups?.[2]));
      check(!(await ev(`!!document.querySelector('.brow-more')`)), `${name}：没有“⋯看全文”按钮`);
      await shot(`out/board-mobile-open.png`);
      await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
      await sleep(300);
      await shot(`out/board-mobile-dark.png`);
      await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
      // 聊天滚动，看板还在顶上
      const top0 = s.top;
      await ev(`(() => { const tl = document.querySelector('#timeline'); tl.scrollTop = 0; return 1; })()`);
      await sleep(200);
      check((await st()).top === top0, `${name}：看板钉在顶上（不随聊天滚动）`);
      // 重新打开：默认折叠，看过的不再标变化
      await ev(`location.reload(); 1`);
      await sleep(2500);
      s = await st();
      check(!s.open && !/新/.test(s.bar), `${name}：重新打开默认折叠，看过后“新”消失`, s.bar);
      await toggle();
      await sleep(300);
      // 点一行进那个事项；回来时看板还是展开的（这次打开期间记住）
      await ev(`document.querySelector('.bgroup.t-ask .brow').click(); 1`);
      await sleep(1200);
      check(await ev(`location.hash`) === `#/t/${A}`, `${name}：点一行进那个事项`, await ev(`location.hash`));
      await ev(`history.back(); 1`);
      await sleep(1200);
      check((await st()).open, `${name}：回到 Awen 聊天，看板还是展开的`);
      csend({ t: 'heartbeat', visible: true });
      await sleep(1500);
      check(!agentMsgs.some((m) => m.t === 'sup_run' && m.trigger === 'report'), `${name}：Awen 不再跑定时汇报轮`);
      const sup = await ev(`JSON.stringify([...(S.events.get(S.supervisor.id) ?? [])].filter((e) => e.kind === 'sup_msg' && e.report).length)`);
      check(sup === '0', `${name}：Awen 聊天里没有“事项进展”汇报消息`, sup);
    } else {
      await shot(`out/board-desktop.png`);
    }
  }
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
