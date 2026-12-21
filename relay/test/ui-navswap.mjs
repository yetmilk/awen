// 真浏览器检查（本机 Chrome，无头）：同级切换不整页推入，只淡入内容；进出层级照旧滑动（navanim.js navSibling / navSwapFade）。
// 用户 12-21：点顶上“聊天 | 待你处理 | 待办/备忘录”整页从右边推进来很突兀，所有同级 / 同页切换都要改。
// 手机 390 宽：三个标签来回切 → 没有 View Transition、顶栏和标签条位置不变、内容有淡入；设置里平级分类之间也不滑；进设置 / 返回照旧滑。
// 电脑 1280 宽：左栏 Awen / 待你处理 / 待办 / 全部事项之间切换没有整页滑动。
// 录屏：RECORD=1 时把手机上的切换录成 out/navswap-phone.mp4（要 ffmpeg）。
// 用法（在仓库根目录）：node relay/test/ui-navswap.mjs relay（CHROME=Chrome 路径，默认 macOS 的 Google Chrome）
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-navswap-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', AUTO_UPDATE_AGENTS: '0' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'mygame', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject'] }));
await sleep(300);
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errs = []; const frames = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
  if (m.method === 'Page.screencastFrame') { frames.push({ t: m.params.metadata.timestamp, d: m.params.data }); cmd('Page.screencastFrameAck', { sessionId: m.params.sessionId }); }
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } return false; };

// 记下每次换页：View Transition 的方向、内容区有没有淡入动画；顶栏 / 标签条每帧的位置
const SPY = `(() => {
  window.__vts = []; window.__fades = 0;
  if (!window.__spied) {
    window.__spied = 1;
    const o = document.startViewTransition?.bind(document);
    if (o) document.startViewTransition = (cb) => { __vts.push(document.documentElement.dataset.nav || ''); return o(cb); };
    const a = Element.prototype.animate;
    Element.prototype.animate = function (k, opt) { if (this.closest?.('#view') && Array.isArray(k) && k[0]?.opacity === 0 && !k[0].transform) __fades++; return a.call(this, k, opt); };
  }
  window.__samp = (ms) => new Promise((r) => { const out = []; const t0 = performance.now(); const f = () => {
    const box = (s) => { const b = document.querySelector(s)?.getBoundingClientRect(); return b ? [b.top, b.left, b.width].map(Math.round).join('/') : ''; };
    out.push({ bar: box('#view .main-bar'), seg: box('#view .ask-seg'), nav: document.documentElement.dataset.nav || '' });
    if (performance.now() - t0 < ms) requestAnimationFrame(f); else r(out); }; f(); });
  return 1; })()`;
const reset = () => ev(`window.__vts = []; window.__fades = 0; 1`);

try {
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2500);
  check(await until(`!!document.querySelector('.ask-seg [data-asktab="todo"]')`), '手机首页顶上有 聊天 | 待你处理 | 待办/备忘录');
  await ev(SPY);
  if (process.env.RECORD) await cmd('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 });

  // 1. 三个标签来回切
  const bar0 = await ev(`(() => { const b = document.querySelector('#view .main-bar').getBoundingClientRect(); return [b.top, b.left, b.width].map(Math.round).join('/'); })()`);
  const seg0 = await ev(`(() => { const b = document.querySelector('#view .ask-seg').getBoundingClientRect(); return [b.top, b.left, b.width].map(Math.round).join('/'); })()`);
  for (const [to, h] of [['needs', '#/needs'], ['todo', '#/todo'], ['chat', '#/'], ['todo', '#/todo'], ['needs', '#/needs'], ['chat', '#/']]) {
    await reset();
    const p = ev('window.__samp(500)');
    await ev(`document.querySelector('.ask-seg [data-asktab="${to}"]').click(); 1`);
    const s = await p;
    const here = await ev(`(location.hash || '#/') === '${h}' && document.querySelector('.ask-seg a.on')?.dataset.asktab === '${to}'`);
    check(here, `点“${to}”：换到 ${h}`);
    check((await ev('__vts.length')) === 0 && s.every((x) => !x.nav), `点“${to}”：没有整页滑动`, await ev('JSON.stringify(__vts)'));
    check(s.every((x) => x.bar === bar0) && s.every((x) => x.seg === seg0), `点“${to}”：顶栏、标签条一直原地不动`, [...new Set(s.map((x) => x.bar + ' ' + x.seg))].join(' | '));
    check((await ev('__fades')) > 0, `点“${to}”：下面的内容淡入`);
    await sleep(500);
    if (to === 'needs' && !fs.existsSync('out/navswap-phone-needs.png')) await shot('out/navswap-phone-needs.png');
  }
  if (process.env.RECORD) await cmd('Page.stopScreencast');

  // 2. 进设置（层级）照旧前进滑动；设置里平级分类不滑；返回照旧返回滑动
  await reset();
  await ev(`document.querySelector('#view [data-action=settings]').click(); 1`);
  await until(`location.hash === '#/settings'`); await sleep(600);
  check((await ev('JSON.stringify(__vts)')) === '["forward"]', '进设置：照旧前进滑动（层级进出不变）', await ev('JSON.stringify(__vts)'));
  const sub = await ev(`(() => { const a = [...document.querySelectorAll('#view a[href^="#/settings/"]')].map((x) => x.getAttribute('href')); return a; })()`);
  console.log('· 设置子页', JSON.stringify(sub));
  await reset();
  await ev(`location.hash = '#/settings/models'; 1`); await sleep(700);
  const sib = await ev(`(() => { const r = { name: 'settings', sub: 'models', id: '' }; const o = [...document.querySelectorAll('#view a[href^="#/settings/"]')].map((x) => x.getAttribute('href')); return o; })()`);
  // 找一个和 models 同一级的设置页
  const peer = await ev(`(() => { const p = settingsParent('models', ''); const all = ${JSON.stringify(sub)}; return all.find((h) => { const q = h.replace(/^#\\/settings\\//, '').split('/'); return q[0] !== 'models' && settingsParent(q[0], decodeURIComponent(q[1] ?? '')) === p; }) ?? null; })()`);
  console.log('· 和模型账号同级的设置页', peer, sib?.length);
  if (peer) {
    await reset();
    await ev(`history.replaceState(history.state, '', ${JSON.stringify(peer)}); dispatchEvent(new HashChangeEvent('hashchange')); 1`);
    await sleep(600);
    check((await ev('__vts.length')) === 0 && (await ev('__fades')) > 0, `设置里平级换分类（模型账号 → ${peer}）：不滑，只淡入`, await ev('JSON.stringify(__vts)'));
  }
  await reset();
  await ev(`document.querySelector('#view .bar .back')?.click(); 1`); await sleep(700);
  check((await ev('JSON.stringify(__vts)')) === '["back"]', '设置子页返回：照旧返回滑动', await ev('JSON.stringify(__vts)'));

  // 3. 电脑 1280 宽：左栏同级入口之间
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await ev(`location.hash = '#/'; location.reload(); 1`);
  await sleep(2500);
  await ev(SPY);
  for (const sel of ['.side-link.ask-side', '.side-link.td-side', 'a.side-home[href="#/tasks"]', '.side-link.ask-side', '.side-link.td-side']) {
    const has = await ev(`!!document.querySelector('${sel}')`);
    if (!has) { check(false, `电脑左栏有 ${sel}`); continue; }
    await reset();
    await ev(`document.querySelector('${sel}').click(); 1`); await sleep(600);
    check((await ev('__vts.length')) === 0, `电脑：点左栏 ${sel} 没有整页滑动`, await ev('JSON.stringify(__vts)'));
  }
  await shot('out/navswap-desk-todo.png');
  check(!errs.length, '没有脚本报错', JSON.stringify(errs));
} catch (e) {
  bad++; console.log('✘ 出错', e);
} finally {
  if (process.env.RECORD && frames.length > 2) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navswap-frames-'));
    const t0 = frames[0].t; let list = '';
    frames.forEach((f, i) => { fs.writeFileSync(path.join(dir, `${i}.jpg`), Buffer.from(f.d, 'base64')); const next = frames[i + 1]; list += `file '${dir}/${i}.jpg'\nduration ${next ? Math.max(0.001, next.t - f.t).toFixed(3) : 0.5}\n`; });
    list += `file '${dir}/${frames.length - 1}.jpg'\n`;
    fs.writeFileSync(path.join(dir, 'list.txt'), list);
    fs.mkdirSync('out', { recursive: true });
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-vf', 'scale=390:-2,fps=30', '-pix_fmt', 'yuv420p', 'out/navswap-phone.mp4']);
    console.log(r.status === 0 ? `录屏 out/navswap-phone.mp4（${frames.length} 帧，${(frames.at(-1).t - t0).toFixed(1)} 秒）` : 'ffmpeg 失败 ' + r.stderr);
  }
  console.log(`\n${ok} 通过，${bad} 失败`);
  try { cdp.close(); } catch {}
  chrome.kill(); relay.kill(); try { agent.close(); } catch {}
  fs.rmSync(data, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
}
