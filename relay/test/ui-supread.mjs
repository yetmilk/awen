// 真浏览器检查（本机 Chrome，无头）：秘书消息的已读 / 未读（relay/public/supread.js，微信式）。
// 手机：在「事项」页时秘书来了消息 → 「秘书」入口红色数字；长按出“全部标为已读”；打开聊天 = 读到最新（relay 记下，别的设备清零）、
// 第一条新消息前“以下为新消息”、右上“↑ N 条新消息”点了跳过去。电脑：左栏「秘书」数字、右下角新消息卡片、右键菜单、悬停 ✓ 全部已读、
// 别的设备读了这里跟着清零。截图：out/supread-*.png
// 用法（在仓库根目录）：node relay/test/ui-supread.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'done_mark'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); let seen = 0; while (Date.now() - t0 < ms) { const m = agentMsgs.slice(seen).find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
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


const supOf = () => [...cmsgs].reverse().map((m) => (m.t === 'supervisor' || m.t === 'state' ? m.supervisor : null)).find(Boolean);
const waitSup = async (pred, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const s = supOf(); if (s && pred(s)) return s; await sleep(30); } throw new Error(`等不到 supervisor：${what}，现在 ${JSON.stringify(supOf() && { readSeq: supOf().readSeq, unread: supOf().unread })}`); };
/** 别的设备（假网页）上说一句，秘书回几条 */
async function secSays(text, lines) {
  csend({ t: 'sup_send', text });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', `Awen 轮（${text}）`);
  for (const [title, detail] of lines) { const r = await call(sec.roundId, 'post_message', { title, ...(detail ? { detail } : {}) }); if (!r.ok) throw new Error('post_message ' + r.error); }
  done(sec.roundId);
  await sleep(600);
}
const LONG = Array.from({ length: 6 }, (_, i) => `${i + 1}. 这是第 ${i + 1} 行比较长的说明，用来把消息撑高，让分隔线跑到屏幕上面去`).join('\n');
const badge = (sel) => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); return b && b.getClientRects().length && !b.hidden ? b.textContent : ''; })()`);
const visible = (sel) => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); return !!b && !b.hidden && b.getClientRects().length > 0; })()`);
async function longPress(sel) {
  await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); const r = e.getBoundingClientRect(); e.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 10, clientY: r.top + 10, button: 0, pointerType: 'touch' })); return 1; })()`);
  await sleep(700);
  await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); e.click(); return 1; })()`);
  await sleep(200);
}
try {
  await cmd('Runtime.enable');
  await cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
  const errs = [];
  cdp.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); });
  // ===== 手机：先在「事项」页 =====
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/tasks'; location.reload(); 1`);
  await sleep(2000);
  await secSays('早上好', [['早，先说下今天的情况'], ['#1 还在跑测试', LONG]]);
  await secSays('还有呢', Array.from({ length: 6 }, (_, i) => [`第 ${i + 3} 条消息`, LONG]));
  const s0 = await waitSup((s) => s.unread === 8, '8 条未读');
  check(await badge('.dr-btn .sup-n') === '8', '手机「Awen」入口显示红色 8', await badge('.dr-btn .sup-n'));
  await shot('out/supread-phone-badge.png');
  // 长按入口：菜单里有“全部标为已读”，松手不跳页
  await ev(`document.querySelector('.dr-btn').click(); 1`);
  await sleep(450);
  await longPress('#side [data-sup-ent]');
  check(await visible('#sup-entmenu') && /全部标为已读（8 条）/.test(await ev(`document.querySelector('#sup-entmenu').textContent`)), '长按「Awen」出菜单：全部标为已读（8 条）');
  check(await ev(`location.hash`) === '#/tasks', '长按松手不跳到 Awen 聊天', await ev(`location.hash`));
  await shot('out/supread-phone-menu.png');
  await ev(`document.body.click(); 1`);
  await sleep(200);
  check(!(await visible('#sup-entmenu')), '点别处菜单收起');
  // 打开秘书聊天：先滚到第一条没读的（“以下为新消息”在顶上），看到了的才算读；没看到的带红点，“↓ N 条未读”
  await ev(`document.querySelector('#side [data-sup-ent]').click(); 1`);
  await sleep(1500);
  const s1 = await waitSup((s) => s.unread > 0 && s.unread < 8, '打开聊天后读掉看到的几条');
  check(s1.readSeq > s0.readSeq && s1.readSeq < s0.lastSeq, '打开 Awen 聊天：只读到看到的那条（relay 记下）', JSON.stringify({ readSeq: s1.readSeq, unread: s1.unread, last: s0.lastSeq }));
  const div = await ev(`(() => { const d = document.getElementById('sup-newline'); const n = d && d.nextElementSibling; const t = document.getElementById('timeline').getBoundingClientRect(); const r = d?.getBoundingClientRect(); return d ? { text: d.textContent, next: n?.textContent.slice(0, 40), top: r.top >= t.top - 2 && r.bottom <= t.bottom } : null; })()`);
  check(div && div.text === '以下为新消息' && /早，先说下今天的情况/.test(div.next), '第一条新消息前插“以下为新消息”', JSON.stringify(div));
  check(div?.top, '打开时滚到第一条没读的（分隔线在屏幕上）', JSON.stringify(div));
  const dots = await ev(`document.querySelectorAll('#timeline > .sup-msg.sup-unread:not([data-read])').length`);
  check(dots > 0 && dots < 8, '没看到的消息带红点', dots);
  check(await visible('.sup-newpill') && /^↓ ?\d+ 条未读$/.test(await ev(`document.querySelector('.sup-newpill').textContent`)), '下面浮条“↓ N 条未读”', await ev(`document.querySelector('.sup-newpill')?.outerHTML`));
  check(await badge('.dr-btn .sup-n') === String(s1.unread), '☰ 上是还没看到的条数', await badge('.dr-btn .sup-n'));
  check((await ev(`document.querySelector('.sup-newpill').textContent`)).match(/\d+/)?.[0] === (await badge('.dr-btn .sup-n')), '手机 ☰ 上的数字和箭头上的条数一样');
  await shot('out/supread-phone-open.png');
  // 一路点浮条往下看：全看完 = 读到最新
  for (let i = 0; i < 10 && (await visible('.sup-newpill')); i++) {
    await ev(`document.querySelector('.sup-newpill').click(); 1`);
    await sleep(700);
  }
  await ev(`(() => { const t = document.getElementById('timeline'); t.scrollTop = t.scrollHeight; return 1; })()`);
  await sleep(800);
  const s2 = await waitSup((s) => s.unread === 0, '看完后清零');
  check(s2.readSeq === s0.lastSeq && !(await visible('.sup-newpill')), '往下看完：读到最新，浮条收起', JSON.stringify({ readSeq: s2.readSeq, last: s0.lastSeq }));
  await shot('out/supread-phone-divider.png');
  // 开着聊天时来的新消息：直接算读（不加分隔线、入口不亮）
  await secSays('嗯', [['收到']]);
  await waitSup((s) => s.unread === 0 && s.readSeq === s.lastSeq, '开着聊天时来的也读掉');
  check(await ev(`document.querySelectorAll('#sup-newline').length`) === 1, '分隔线只有一条');
  // 离开再回来：没有新消息就不再有分隔线
  await ev(`location.hash = '#/tasks'; 1`);
  await sleep(800);
  await secSays('再来两条', [['第十二条'], ['第十三条']]);
  await waitSup((s) => s.unread === 2, '2 条未读');
  check(await badge('.dr-btn .sup-n') === '2', '回到事项页：入口显示 2');
  await ev(`document.querySelector('.dr-btn').click(); 1`);
  await sleep(450);
  await longPress('#side [data-sup-ent]');
  await ev(`document.querySelector('[data-sup-menu="all"]').click(); 1`);
  await waitSup((s) => s.unread === 0, '全部标为已读');
  await sleep(200);
  check(await badge('.dr-btn .sup-n') === '', '菜单里“全部标为已读”：入口数字消失、relay 清零');
  await ev(`location.hash = '#/'; 1`);
  await sleep(1200);
  check(await ev(`!document.getElementById('sup-newline')`), '都读过了再打开：没有分隔线');

  // ===== 电脑：左栏「秘书」 =====
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await ev(`location.hash = '#/tasks'; location.reload(); 1`);
  await sleep(2200);
  await secSays('电脑上看看', [['#1 做完了，结果在卡片上'], ['另外 #2 在等你回答']]);
  await waitSup((s) => s.unread === 2, '电脑：2 条未读');
  check(await badge('#side .side-link[data-sup-ent] .sup-n') === '2', '电脑左栏「Awen」显示红色 2', await badge('#side .side-link[data-sup-ent] .sup-n'));
  check(await visible('#sup-notify') && /另外 #2 在等你回答/.test(await ev(`document.getElementById('sup-notify').textContent`)), '不在 Awen 页：右下角弹新消息卡片');
  await shot('out/supread-desk-badge.png');
  // 右键入口出菜单
  await ev(`(() => { const e = document.querySelector('#side .side-link[data-sup-ent]'); const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 10 })); return 1; })()`);
  await sleep(200);
  check(await visible('#sup-entmenu'), '右键「Awen」出菜单');
  await ev(`document.body.click(); 1`);
  // 悬停 ✓：全部已读
  check(await ev(`!document.querySelector('#side .sup-allread').hidden`), '有未读时有 ✓（悬停显示）');
  await ev(`document.querySelector('#side .sup-allread').click(); 1`);
  await waitSup((s) => s.unread === 0, '✓ 全部已读');
  await sleep(200);
  check(await badge('#side .side-link[data-sup-ent] .sup-n') === '' && (await ev(`location.hash`)) === '#/tasks', '点 ✓：数字消失、不跳页');
  // 别的设备读了：这里的数字跟着消失
  await secSays('又一条', [['手机上会读掉这条']]);
  await sleep(300);
  check(await badge('#side .side-link[data-sup-ent] .sup-n') === '1', '电脑左栏显示 1');
  const last = supOf().lastSeq;
  csend({ t: 'sup_read', seq: last });
  await sleep(600);
  check(await badge('#side .side-link[data-sup-ent] .sup-n') === '', '别的设备读了：电脑上的数字跟着消失');
  // 在电脑上打开秘书聊天
  await secSays('最后', [['最后一条']]);
  await ev(`(() => { const e = document.querySelector('#side .side-link[data-sup-ent]'); e.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); e.click(); return 1; })()`);
  await sleep(1500);
  await waitSup((s) => s.unread === 0, '电脑上打开聊天清零（一屏放得下）');
  check(await ev(`!!document.getElementById('sup-newline')`), '电脑上打开聊天：有“以下为新消息”');
  await shot('out/supread-desk-open.png');
  // 窗口不在前面（在用别的窗口）：开着聊天也不算读，消息滚上去了留着红点；回来点“↑ N 条未读”跳过去
  await ev(`document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); 1`);
  await secSays('切走了', Array.from({ length: 5 }, (_, i) => [`切走时第 ${i + 1} 条`, LONG]));
  await ev(`(() => { const t = document.getElementById('timeline'); t.scrollTop = t.scrollHeight; t.dispatchEvent(new Event('scroll')); return 1; })()`);
  await sleep(500);
  const away = await waitSup((s) => s.unread >= 5, '窗口不在前面：不算读');
  check(away.unread >= 5 && (await badge('#side .side-link[data-sup-ent] .sup-n')) !== '', '窗口不在前面：新消息不算读，左栏有数字', JSON.stringify({ unread: away.unread }));
  await ev(`delete document.hasFocus; window.dispatchEvent(new Event('focus')); 1`);
  await sleep(300);
  check((await waitSup((s) => s.unread >= 5, '切回窗口、还没动鼠标')).unread >= 5, '切回窗口但还没动鼠标：还不算读');
  await ev(`document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); 1`); // 人回来了，动了一下鼠标
  await sleep(600);
  const pillTxt = await ev(`(() => { const p = document.querySelector('.sup-newpill'); return p && !p.hidden ? p.textContent : ''; })()`);
  check(/^↑ ?\d+ 条未读$/.test(pillTxt), '回到窗口：上面有“↑ N 条未读”箭头', pillTxt);
  const sideN = await badge('#side .side-link[data-sup-ent] .sup-n');
  check(pillTxt.match(/\d+/)?.[0] === sideN, '左栏数字和箭头上的条数一样', JSON.stringify({ pillTxt, sideN }));
  await shot('out/supread-desk-uparrow.png');
  for (let i = 0; i < 10 && (await visible('.sup-newpill')); i++) {
    await ev(`document.querySelector('.sup-newpill').click(); 1`);
    await sleep(700);
  }
  await waitSup((s) => s.unread === 0, '点箭头一路看完');
  check(!(await visible('.sup-newpill')), '点箭头跳过去看完：读到最新、箭头收起');
  // 窗口在前面，但人走开了（2 分钟没动鼠标键盘，比如拿手机看 Awen）：电脑不替你读，手机上照样有未读
  await ev(`window.dispatchEvent(new Event('blur')); 1`); // 测试里用 blur 把“上次动过”清零，焦点仍在（无头浏览器模拟焦点）
  await secSays('人走开了', Array.from({ length: 3 }, (_, i) => [`人不在电脑前第 ${i + 1} 条`, LONG]));
  await ev(`(() => { const t = document.getElementById('timeline'); t.scrollTop = t.scrollHeight; t.dispatchEvent(new Event('scroll')); return 1; })()`);
  await sleep(500);
  const idle = await waitSup((s) => s.unread >= 3, '人不在电脑前：不算读');
  check(idle.unread >= 3, '窗口在前面但人不在（没动鼠标键盘）：电脑不把新消息算读', JSON.stringify({ unread: idle.unread }));
  await ev(`document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); 1`);
  await sleep(600);
  const backN = Number(await badge('#side .side-link[data-sup-ent] .sup-n'));
  const backPill = await ev(`document.querySelector('.sup-newpill')?.textContent ?? ''`);
  check(backN > 0 && backN < idle.unread && /^[↑↓] ?\d+ 条未读$/.test(backPill) && backPill.includes(String(backN)), '回来动一下鼠标：屏幕上的算读，没露出来的留着“N 条未读”箭头', JSON.stringify({ backN, backPill }));
  check(!errs.length, "页面没有脚本报错", errs.join("\n---\n"));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
