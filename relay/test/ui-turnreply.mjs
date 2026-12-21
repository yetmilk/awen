// node relay/test/ui-turnreply.mjs relay — 一轮只显示一段回复（public/turnreply.js）。模拟电脑，不连接模型。
// 用 #221「可以了吗」那一轮的原文和事件顺序，过真实 relay：直接发 / 排队 / 插话 × Claude / Codex × 手机 / 电脑。
// 截图写到 out/turnreply-*.png（SHOT=before 时写成 out/turnreply-before-*.png，拿旧版 relay 目录跑可以看到改之前的样子）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 模拟电脑
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject_now'];
const agentMsgs = [];
const mkAgent = async (id, name, proj) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: proj, name: proj, path: `/tmp/${proj}`, isGit: true }], running: [], features: FEATURES }));
  return a;
};
const mac = await mkAgent('mac', '家里Mac', 'game');
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (a, sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 0;
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const debugPort = parseInt(fs.readFileSync(path.join(prof, "DevToolsActivePort"), "utf8"), 10); const l = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const PRE = '可以，现在就能关：右上角“⋯” → “关闭事项”。这边没有任何东西在跑，也没有要等的。\n\n如果你已经点过但没关上，或者菜单里找不到这一项，把当时的提示或截图发给我，我来查原因。';
const REP = '可以关闭了，工作全部完成，没有在跑或在等的东西。点右上角“⋯”→“关闭事项”；如果点了关不上，发截图给我查';
const POST = '可以，现在就能关：点右上角“⋯”，选“关闭事项”。\n\n如果点了没关上，或者菜单里没有这一项，截个图发给我，我来查。';
const TOOL = 'mcp__errand__report_status';
let n = 0;
/** 一轮的事件（和 seq 197–208 一样的顺序）。Codex 没有 report_status 工具调用，声明之后也没有文字 */
const play = (W, engine, { pre = PRE, status = 'done', rep = REP, post = POST, end = true, goalDone = false } = {}) => {
  const id = 'r' + ++n;
  if (pre) ev(mac, W, { kind: 'text', text: pre });
  if (engine === 'claude') ev(mac, W, { kind: 'tool', id, name: TOOL, input: {} });
  ev(mac, W, { kind: 'report', status, text: rep, goalDone, ...(status === 'needs_decision' ? { options: ['甲', '乙'] } : {}) });
  if (engine === 'claude') {
    ev(mac, W, { kind: 'tool_result', id, ok: true, output: '已记录' });
    if (post) ev(mac, W, { kind: 'text', text: post });
  }
  if (!end) return;
  ev(mac, W, { kind: 'result', ok: true, durationMs: 8000, turns: 2, summary: engine === 'codex' ? rep : post ?? '' });
  ev(mac, W, { kind: 'status', state: 'idle' });
};
fs.mkdirSync('out', { recursive: true });
const shot = async (f) => fs.writeFileSync(`out/turnreply-${process.env.SHOT ? process.env.SHOT + '-' : ''}${f}.png`, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
try {
  for (const [name, w, h, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 820, false]]) for (const engine of ['claude', 'codex']) {
    let turn = 0;
    const start = (W) => {
      ev(mac, W, { kind: 'status', state: 'running' });
      turn++;
      ev(mac, W, { kind: 'init', claudeSessionId: W, ...(engine === 'codex'
        ? { model: 'gpt-6.3-astra', claudeAccountId: 'codex', steerTurnId: 'turn-' + turn }
        : { model: 'claude-sonnet-4-6' }) });
    };
    const tag = `${name} ${engine} `;
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(700);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/new'; location.reload(); 1`);
    const page = (expr) => js(`(() => { const d = [...document.querySelectorAll('iframe')].map(f=>f.contentDocument).find(d=>d?.querySelector('#nt-text,#s-title')) || document;
      const q = sel => d.querySelector(sel); const vis = sel => [...d.querySelectorAll(sel)].filter(e => e.getClientRects().length); return ${expr} })()`);
    const expect = async (expr, desc) => {
      for (let i = 0; i < 60; i++) { if (await page(expr)) return check(true, tag + desc); await sleep(100); }
      check(false, tag + desc, await page("q('#timeline')?.innerText.slice(-700)"));
    };
    // 最后一条用户消息之后，看得见的回复（每段带一个“复制”）
    const replies = "vis('#timeline > .msg').slice(vis('#timeline > .msg').findLastIndex(e => e.matches('.user')) + 1).map(e => e.querySelector('.md-body').innerText.replace(/\\s+/g, ''))";
    const want = (engine === 'codex' ? REP : POST).replace(/\s+/g, '');
    const one = (t = want) => `(r => r.length === 1 && r[0] === ${JSON.stringify(t.replace(/\s+/g, ''))})(${replies})`;
    const send = (id, text, btn) => page(`(() => { const el = q('${id}'); el.value = '${text}'; el.dispatchEvent(new Event('input', { bubbles: true })); q('${btn}').click(); return true; })()`);
    const run = (W) => waitFor((x) => x.t === 'run' && (!W || x.sessionId === W), 'run');

    // 1. 直接发（截图里的情况）
    await expect("!!q('#nt-project')?.value", '已选项目');
    await send('#nt-text', '现在能关了吗', '#nt-send');
    const W = (await run()).sessionId;
    start(W);
    const first = '可以关了，工作都已完成并上线。';
    play(W, engine, { pre: '', rep: first, post: first, goalDone: true });
    await expect(one(first), '第一轮只有一段回复');
    await expect("q('#s-pill')?.textContent.includes('已关闭') && !q('.close-ask')", '第一轮结束：整件事做完直接收尾关闭');
    await send('#msg', '可以了吗', '#send-btn');
    await run(W);
    start(W);
    play(W, engine, { end: false });
    await expect(`vis('#timeline > .user').at(-1).innerText.includes('可以了吗') && ${one()}`, '直接发：还没出结果时也只有一段');
    ev(mac, W, { kind: 'result', ok: true, durationMs: 8000, turns: 2, summary: POST });
    ev(mac, W, { kind: 'status', state: 'idle' });
    await expect(`${one()} && vis('.run-toggle').at(-1).innerText.includes('8 秒')`, '直接发：一段回复，过程标明耗时');
    await shot(`${mobile ? 'phone' : 'desktop'}-${engine}`);
    await page("(vis('.run-toggle').at(-1).click(), 1)");
    check(await page(`${replies}.includes(${JSON.stringify(PRE.replace(/\s+/g, ''))}) && ${replies}.includes(${JSON.stringify(REP.replace(/\s+/g, ''))})`), tag + '展开过程：声明前的话和状态声明都在，没丢');
    await page("(vis('.run-toggle').at(-1).click(), 1)");

    // 2. 排队：运行中发，这一轮结束后自动另起一轮
    await send('#msg', '先做第一件', '#send-btn');
    await run(W);
    start(W);
    await expect("q('#timeline .msg.user:last-of-type, #working') && q('#s-pill') && !q('#s-pill').textContent.includes('已关闭') && !q('.close-ask')", '运行中');
    await send('#msg', '排队的问题', '#send-btn');
    await expect("q('#timeline .queue-item [data-action=queue-now]')", '运行中发的消息先排队，可立即发送');
    play(W, engine);
    await run(W);
    start(W);
    play(W, engine);
    await expect(`vis('#timeline > .user').at(-1).innerText.includes('排队的问题') && ${one()}`, '排队：另起的一轮只有一段回复');

    // 3. 插话：同一轮里送达，前后各一段，只有一个 result
    await send('#msg', '先做第二件', '#send-btn');
    await run(W);
    start(W);
    ev(mac, W, { kind: 'text', text: '开始做第二件' });
    await expect("vis('#timeline > .progress').at(-1)?.innerText.includes('开始做第二件')", '第二件在做');
    await send('#msg', '插话的问题', '#send-btn');
    await expect("q('#timeline .queue-item [data-action=queue-now]')", '插话的问题先排队');
    await page("(q('#timeline .queue-item [data-action=queue-now]').click(), 1)");
    await expect("q('#timeline .queue-sending')", '点立即发送后等待回执');
    const inj = await waitFor((x) => x.t === 'inject' && x.sessionId === W, 'inject');
    check(inj.text === '插话的问题' && (engine !== 'codex' || inj.steerTurnId === 'turn-' + turn), tag + '插话发给当前轮');
    check(await page("!q('#timeline .now-tag')"), tag + '没收到回执前不标送达');
    ev(mac, W, { kind: 'inject', id: inj.id, ok: true });
    play(W, engine);
    await expect(`vis('#timeline > .user').at(-1).querySelector('.now-tag') && ${one()}`, '插话：只有一段回复');
    check(await page("vis('#timeline > .msg').some(e => e.innerText.includes('开始做第二件'))"), tag + '插话前说的话还在原处');

    // 4. 不丢信息：只有声明；声明后只有占位；卡住时声明和正文各一处
    const ask = async (text, opt) => { await expect("q('#s-pill') && !q('#working')", '空闲'); await send('#msg', text, '#send-btn'); await run(W); start(W); play(W, engine, opt); };
    await ask('只有声明', { pre: '', post: null });
    await expect(`vis('#timeline > .user').at(-1).innerText.includes('只有声明') && ${one(REP)}`, '只有状态声明：照样看到结论');
    if (engine === 'claude') {
      for (const [k, t] of [['空白占位', '<br>'], ['英文占位', 'Done.']]) {
        await ask(k, { post: t });
        await expect(`vis('#timeline > .user').at(-1).innerText.includes('${k}') && ${one(REP)}`, k + '不会盖掉结论');
      }
      await ask('关掉吧', { status: 'blocked' });
      await expect(`vis('#timeline > .user').at(-1).innerText.includes('关掉吧') && vis('#pending-box').length === 1 && q('#pending-box').innerText.includes('要你动手') && !vis('.report.r-blocked').length && ${one()}`, '卡住：一张待处理卡片和一段回复');
      // 后台任务叫醒的一轮（没有新的用户消息）：不动上一轮的回复
      start(W);
      ev(mac, W, { kind: 'tool', id: 'bg' + ++n, name: 'Bash', input: { command: 'cat log' } });
      play(W, engine, { pre: '', rep: '后台测试跑完了，全部通过', post: '后台测试跑完了，全部通过，没有失败。' });
      await expect(`(r => r.length === 2 && r[0] === ${JSON.stringify(want)} && r[1].includes('没有失败'))(${replies})`, '后台叫醒的一轮：上一轮回复还在，新的一段单独显示');
    }
    const before = await page("vis('#timeline > .msg').map(e => e.innerText).join('|')");
    await cmd('Page.reload');
    await sleep(800);
    await expect(`vis('#timeline > .msg').map(e => e.innerText).join('|') === ${JSON.stringify(before)}`, '刷新后一样');
    check(await page("!q('#pagecheck-bar') && !document.querySelector('#pagecheck-bar')"), tag + '页面加载完整');
  }
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close();
await sleep(400);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
