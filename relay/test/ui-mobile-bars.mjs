// 真浏览器检查（本机 Chrome，无头）：手机窄屏（360 / 375 / 390）下 Awen 聊天页、待你处理、事项列表的顶栏，
// 以及 Awen 输入框底下那一行（🎤 + 项目 模型 额度圆环 发送）不重叠、不出屏、胶囊不被挤成一两个字；电脑宽度布局不变。
// 用长电脑名、长项目名、长模型名（Gemini）压测。截图写到 out/mobile-bars-*.png
// 用法（在仓库根目录）：node relay/test/ui-mobile-bars.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'mem', 'providers'];
const LONG_PROJ = 'MyGame-Unity-客户端主工程';
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
a.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '林小明的 MacBook Pro 16 寸（公司）' }, projects: [{ id: 'p1', name: LONG_PROJ, path: '/tmp/p1', isGit: true }, { id: 'p2', name: 'errand', path: '/tmp/errand', isGit: true }], running: [], features: FEATURES }));
const H = 3600e3;
a.send(JSON.stringify({ t: 'providers', providers: [
  { id: 'claude', label: 'Claude', ready: true, models: [{ provider: 'claude', source: 'anthropic_oauth', at: 1, models: [{ id: 'claude-opus-5-5', kind: 'text', efforts: ['low', 'medium', 'high', 'max'] }] }] },
  { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', models: [{ provider: 'google', source: 'gemini_cli', at: 1, models: [{ id: 'gemini-4-neon-high', kind: 'text' }] }],
    quota: { at: Date.now(), tier: 'AI Pro', buckets: [{ model: 'gemini-4-neon-high', remaining: 0.74, resetsAt: Date.now() + 3 * H }] } },
] }));
await sleep(300);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
client.send(JSON.stringify({ t: 'set_current_machine', machineId: 'mac' }));
await creply({ t: 'set_supervisor', model: 'gemini-4-neon-high', effort: null });
await sleep(200);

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
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
fs.mkdirSync('out', { recursive: true });
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };

// 页面里量：一组可见元素两两不重叠、都在容器（和屏幕）里、没被滚动容器裁掉
const MEASURE = `
window.__bars = (rootSel, itemSel) => {
  const root = document.querySelector(rootSel);
  if (!root) return { err: 'no ' + rootSel };
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const items = [...root.querySelectorAll(itemSel)].filter(vis).filter((el, _, all) => !all.some((o) => o !== el && o.contains(el)));
  const rr = root.getBoundingClientRect();
  const W = document.documentElement.clientWidth;
  const out = { items: [], overlaps: [], outside: [], clipped: [] };
  const name = (el) => (el.getAttribute('aria-label') || el.title || el.innerText || el.className).replace(/\\s+/g, ' ').trim().slice(0, 24);
  const rects = items.map((el) => [el, el.getBoundingClientRect()]);
  for (const [el, r] of rects) {
    out.items.push({ n: name(el), l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width) });
    if (r.left < Math.max(0, rr.left) - 0.5 || r.right > Math.min(W, rr.right) + 0.5) out.outside.push(name(el));
    // 祖先里有裁切（overflow 不是 visible）的：元素必须完整落在它里面
    for (let p = el.parentElement; p && p !== root.parentElement; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.overflowX !== 'visible') { const pr = p.getBoundingClientRect(); if (r.left < pr.left - 0.5 || r.right > pr.right + 0.5) out.clipped.push(name(el)); break; }
    }
  }
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const [a, x] = rects[i], [b, y] = rects[j];
    const ix = Math.min(x.right, y.right) - Math.max(x.left, y.left), iy = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
    if (ix > 0.5 && iy > 0.5) out.overlaps.push(name(a) + ' × ' + name(b));
  }
  return out;
};
// 文字被省略号截到只剩几个字：可见宽度 / 文字全宽
window.__textFit = (sel) => [...document.querySelectorAll(sel)].filter((el) => el.offsetWidth).map((el) => ({ t: el.textContent.trim(), w: Math.round(el.getBoundingClientRect().width), full: el.scrollWidth }));
1`;
const HEAD_ITEMS = 'button, a, .cur-mchip';
const ROW_ITEMS = 'button, .vc-hold, .opt-pill';

try {
  for (const [w, h] of [[360, 780], [375, 812], [390, 844]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(700);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.setItem('rc_sup_project', ${JSON.stringify(LONG_PROJ)}); location.hash = '#/'; location.reload(); 1`);
    await sleep(2000);
    await js(MEASURE);
    // 顶栏：菜单、当前电脑、🎧、📞、⚙、⋯ 互不重叠
    const hb = await js(`JSON.stringify(__bars('#sup-chat .main-bar', ${JSON.stringify(HEAD_ITEMS)}))`).then(JSON.parse);
    const hn = hb.items?.map((x) => x.n).join(' | ');
    check(hb.items?.length >= 5 && /电脑|MacBook/.test(hn) && hb.items.some((x) => /通话/.test(x.n)), `${w}：Awen 聊天顶栏的按钮都在（${hn}）`, JSON.stringify(hb));
    check(!hb.overlaps?.length && !hb.outside?.length, `${w}：Awen 聊天顶栏不重叠、不出屏`, JSON.stringify({ overlaps: hb.overlaps, outside: hb.outside, items: hb.items }));
    const mchip = await js(`(() => { const c = document.querySelector('#sup-chat .main-bar .cur-mchip'); const r = c.getBoundingClientRect(); return JSON.stringify({ w: Math.round(r.width), text: c.innerText }); })()`).then(JSON.parse);
    check(mchip.w >= 96, `${w}：当前电脑胶囊留得下电脑名（宽 ${mchip.w}px，“${mchip.text.replace(/\s+/g, ' ')}”）`, JSON.stringify(mchip));
    const hbtn = await js(`JSON.stringify([...document.querySelectorAll('#sup-chat .main-bar button')].filter((b) => b.offsetWidth).map((b) => Math.round(Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height))))`).then(JSON.parse);
    check(hbtn.every((x) => x >= 32), `${w}：顶栏按钮触控区够大（${hbtn.join(',')}）`);

    // 输入框底下一行：🎤 + 项目 模型 额度 发送 互不遮挡、不被裁
    const rb = await js(`JSON.stringify(__bars('#sup-chat .composer-row', ${JSON.stringify(ROW_ITEMS)}))`).then(JSON.parse);
    const rn = rb.items?.map((x) => x.n).join(' | ');
    check(!rb.overlaps?.length && !rb.outside?.length && !rb.clipped?.length, `${w}：输入框工具行不重叠、不出框、不被裁（${rn}）`, JSON.stringify(rb));
    const fit = await js(`JSON.stringify(__textFit('#sup-chat .composer-row .opt-pill-t'))`).then(JSON.parse);
    check(fit.length >= 2 && fit.every((x) => x.w >= Math.min(x.full, 44)), `${w}：项目、模型胶囊的字至少露出 3 个以上（${fit.map((x) => `${x.t}:${x.w}/${x.full}`).join('，')}）`, JSON.stringify(fit));
    const sendR = await js(`(() => { const s = document.querySelector('#sup-chat #send-btn').getBoundingClientRect(); const c = document.querySelector('#sup-chat .composer-card').getBoundingClientRect(); return s.right <= c.right && s.width >= 36; })()`);
    check(sendR, `${w}：发送按钮完整在输入框里`);
    const quota = await js(`!!document.querySelector('#sup-chat .composer-row .aq-chip')`);
    check(quota, `${w}：额度圆环还在`);
    await shot(`out/mobile-bars-chat-${w}.png`);

    // 语音模式（按住说话）那一行也不挤
    await js(`document.querySelector('#sup-chat .vc-tog')?.click(); 1`);
    await sleep(300);
    const vb = await js(`JSON.stringify(__bars('#sup-chat .composer-row', ${JSON.stringify(ROW_ITEMS)}))`).then(JSON.parse);
    check(!vb.overlaps?.length && !vb.outside?.length && vb.items.some((x) => /按住/.test(x.n)), `${w}：按住说话模式那一行不重叠`, JSON.stringify(vb));
    await shot(`out/mobile-bars-voice-${w}.png`);
    await js(`document.querySelector('#sup-chat .vc-tog')?.click(); 1`);
    await sleep(200);

    // 待你处理、事项列表的顶栏
    for (const [hash, label] of [['#/needs', 'needs'], ['#/tasks', 'tasks']]) {
      await js(`location.hash = '${hash}'; 1`);
      await sleep(700);
      const b = await js(`JSON.stringify(__bars('#view .main-bar', ${JSON.stringify(HEAD_ITEMS)}))`).then(JSON.parse);
      if (b.err) { check(false, `${w}：${label} 顶栏`, b.err); continue; }
      check(!b.overlaps.length && !b.outside.length, `${w}：${label} 顶栏不重叠、不出屏（${b.items.map((x) => x.n).join(' | ')}）`, JSON.stringify(b));
      await shot(`out/mobile-bars-${label}-${w}.png`);
    }
  }

  // Claude 模型：多一个“思考强度”胶囊，360 宽也放得下
  await creply({ t: 'set_supervisor', model: 'claude-opus-5-5', effort: 'high' });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 2, mobile: true });
  await js(`location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);
  await js(MEASURE);
  const eb = await js(`JSON.stringify(__bars('#sup-chat .composer-row', ${JSON.stringify(ROW_ITEMS)}))`).then(JSON.parse);
  check(eb.items.some((x) => /思考强度/.test(x.n) && x.w >= 34) && !eb.overlaps.length && !eb.outside.length && !eb.clipped.length, `360 Claude：项目、模型、思考强度一行放得下（${eb.items.map((x) => x.n).join(' | ')}）`, JSON.stringify(eb));
  const efit = await js(`JSON.stringify(__textFit('#sup-chat .composer-row .opt-pill-t'))`).then(JSON.parse);
  check(efit.length >= 2 && efit.every((x) => x.w >= Math.min(x.full, 44)), `360 Claude：胶囊的字看得清（${efit.map((x) => `${x.t}:${x.w}/${x.full}`).join('，')}）`, JSON.stringify(efit));
  await shot('out/mobile-bars-chat-360-claude.png');

  // 事项页、执行 AI 会话页（也有 🎤 切换）：360 / 390 宽顶栏和输入行不重叠
  const tc = await creply({ t: 'task_create', title: 'MyGame 新手引导第三关的怪物攻击动作和音效一起调', text: '调一下', projectId: 'mac/p1', machineId: 'mac' });
  const TA = tc.data?.task?.id, TW = tc.data?.task?.sessionIds?.[0];
  await sleep(500);
  if (TW) {
    a.send(JSON.stringify({ t: 'event', sessionId: TW, event: { kind: 'status', state: 'running' } }));
    a.send(JSON.stringify({ t: 'event', sessionId: TW, event: { kind: 'usage', contextTokens: 120000, contextWindow: 200000 } }));
  }
  for (const w of [360, 390]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: 2, mobile: true });
    for (const [hash, label] of [[`#/t/${TA}`, 'task'], [`#/s/${TW}`, 'session']]) {
      await js(`location.hash = '${hash}'; location.reload(); 1`);
      await sleep(2000);
      await js(MEASURE);
      const hb2 = await js(`JSON.stringify(__bars('#view .bar', ${JSON.stringify(HEAD_ITEMS)}))`).then(JSON.parse);
      check(!hb2.err && !hb2.overlaps.length && !hb2.outside.length, `${w} ${label}：顶栏不重叠（${hb2.items?.map((x) => x.n).join(' | ')}）`, JSON.stringify(hb2));
      const rb2 = await js(`JSON.stringify(__bars('#view .composer-row', ${JSON.stringify(ROW_ITEMS + ', .model-pick, .ctx-btn')}))`).then(JSON.parse);
      check(!rb2.err && rb2.items.length >= 3 && !rb2.overlaps.length && !rb2.outside.length && !rb2.clipped.length, `${w} ${label}：输入行不重叠（${rb2.items?.map((x) => x.n).join(' | ')}）`, JSON.stringify(rb2));
      await shot(`out/mobile-bars-${label}-${w}.png`);
    }
  }

  // 电脑宽度：顶栏没有当前电脑胶囊（在左栏/页内），输入行照旧、胶囊带图标、文字不截
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await js(`location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);
  await js(MEASURE);
  const db = await js(`JSON.stringify(__bars('#sup-chat .composer-row', ${JSON.stringify(ROW_ITEMS)}))`).then(JSON.parse);
  check(!db.overlaps.length && !db.outside.length && !db.clipped.length, `电脑：输入框工具行正常（${db.items.map((x) => x.n).join(' | ')}）`, JSON.stringify(db));
  const dfit = await js(`JSON.stringify(__textFit('#sup-chat .composer-row .opt-pill-t'))`).then(JSON.parse);
  check(dfit.every((x) => x.w >= x.full), `电脑：项目、模型胶囊的字完整显示`, JSON.stringify(dfit));
  const dtop = await js(`(() => { const t = document.querySelector('#sup-chat .vc-top'); return !!t && /自动播报/.test(t.innerText) && /语音通话/.test(t.innerText); })()`);
  check(dtop, '电脑：顶部“自动播报 / 语音通话”带文字');
  await shot('out/mobile-bars-desktop.png');
} catch (err) {
  bad++;
  console.log('✘', err.message, log.slice(-1500));
} finally {
  chrome.kill();
  relay.kill();
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
