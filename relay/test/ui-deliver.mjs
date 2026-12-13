// 真浏览器检查（本机 Chrome，无头，手机 390 宽和电脑 1280 宽）：工人交的成品在事项聊天和工人会话里显示，图片加载出来、视频点了能播放。
// 截图写到 out/deliver-*.png。用法（在仓库根目录）：node relay/test/ui-deliver.mjs relay（要 ffmpeg 生成测试图片 / 视频；CHROME=Chrome 路径）
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-dl-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', DELIVER_RETRY_MS: '200' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 测试素材：一张图（竖的，像角色立绘）、一段 H.264 视频（压缩版）和它的封面
const media = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-dl-media-'));
const ff = process.env.FFMPEG_PATH || 'ffmpeg';
const mk = (args) => { const r = spawnSync(ff, ['-y', '-loglevel', 'error', ...args]); if (r.status !== 0) throw new Error(r.stderr.toString()); };
mk(['-f', 'lavfi', '-i', 'testsrc2=size=600x900:rate=1', '-frames:v', '1', path.join(media, 'image.jpg')]);
mk(['-f', 'lavfi', '-i', 'testsrc2=size=854x480:rate=25:duration=4', '-f', 'lavfi', '-i', 'sine=f=440:d=4', '-c:v', 'libx264', '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', path.join(media, 'play.mp4')]);
mk(['-f', 'lavfi', '-i', 'testsrc2=size=854x480:rate=1', '-frames:v', '1', path.join(media, 'poster.jpg')]);
const files = new Map(['image.jpg', 'play.mp4', 'poster.jpg'].map((f) => [`/snap/${f}`, fs.readFileSync(path.join(media, f))]));
const MIME = { jpg: 'image/jpeg', mp4: 'video/mp4' };

const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.binaryType = 'arraybuffer';
const replies = new Map();
const send = (m) => agent.send(JSON.stringify(m));
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.t === 'read_file') {
    const f = files.get(m.path);
    if (!f) return send({ t: 'reply', reqId: m.reqId, ok: false, error: `文件不存在：${m.path}` });
    const header = Buffer.from(JSON.stringify({ reqId: m.reqId, size: f.length, start: m.start, mime: MIME[m.path.split('.').pop()] }));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(header.length);
    return agent.send(Buffer.concat([len, header, f.subarray(m.start, m.start + m.length)]));
  }
  if (m.reqId && m.t !== 'sup_run') send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
};
await new Promise((r) => (agent.onopen = r));
send({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'game', path: '/tmp/game', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'deliver'] });
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); send({ t: 'sup_call', reqId, roundId, tool, args }); });
const done = (roundId) => send({ t: 'sup_done', roundId, ok: true, text: '' });
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
// 电脑上事项和工人在右侧分栏（iframe，public/panel.js）里：__doc() / __win() 指向分栏里那份，手机上就是本页
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: "var __pf = () => { const f = document.querySelector('#tpanel iframe'); return f && document.body.classList.contains('has-panel') ? f : null; }, __doc = () => __pf()?.contentDocument ?? document, __win = () => __pf()?.contentWindow ?? window; " + expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const until = async (expr, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(200); } return false; };
fs.mkdirSync('out', { recursive: true });
try {
  const c = await creply({ t: 'task_create', title: '再做一个新怪物', lead: true, text: '撑伞刀客' });
  const A = c.data?.task?.id ?? c.task?.id;
  let r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  await call(r.roundId, 'say', { text: '我让工人先做撑伞刀客的立绘和攻击动作，做好了会直接给你看。' });
  const cw = await call(r.roundId, 'create_worker', { project: 'game', text: '做撑伞刀客' });
  const W = cw.data?.sessionId;
  done(r.roundId);
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } });
  send({ t: 'event', sessionId: W, event: { kind: 'text', text: '撑伞刀客做好了：立绘和攻击动作。' } });
  send({ t: 'event', sessionId: W, event: { kind: 'deliver', items: [
    { kind: 'image', name: 'art/umbrella_swordsman.png', caption: '撑伞刀客立绘', hash: '1'.repeat(64), size: 1, path: '/snap/image.jpg' },
    { kind: 'video', name: 'out/attack.mov', caption: '攻击动作录屏', hash: '2'.repeat(64), size: 1, path: '/snap/video.mov', poster: '/snap/poster.jpg', play: '/snap/play.mp4', duration: 4, width: 854, height: 480 },
  ] } });
  send({ t: 'event', sessionId: W, event: { kind: 'report', status: 'done', text: '撑伞刀客做好了' } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } });
  r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'worker', '工人结果轮');
  await call(r.roundId, 'say', { text: '立绘和攻击动作都做好了，我看了比例和动作没问题。你看看要不要改配色？' });
  done(r.roundId);
  await sleep(500);

  for (const [name, w, h, mobile] of [['mobile', 390, 844, true], ['desktop', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 }); // 手机：触屏（hover: none / pointer: coarse）
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(800);
    await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${A}'; location.reload(); 1`);
    check(await until(`__doc().querySelectorAll('.task-page .dl-item').length === 2`), `${name}：事项聊天里有两件成品`);
    check(await until(`(() => { const i = __doc().querySelector('.task-page .dl-item img.dl-img'); return i && i.complete && i.naturalWidth === 600; })()`), `${name}：图片加载出来了`);
    check(await ev(`!__doc().querySelector('.task-page .dl-item img').src.includes(${JSON.stringify(login.token)})`), `${name}：图片链接里没有登录令牌`);
    check(await ev(`(() => { const f = __doc().querySelector('.task-page .dl-item'); const p = __doc().querySelector('.task-page'); return f.getBoundingClientRect().right <= p.getBoundingClientRect().right + 1; })()`), `${name}：卡片没有超出屏幕宽度`);
    check(await until(`(() => { const b = __doc().querySelector('.task-page .dl-play'); return b && !b.disabled && /poster/.test(b.style.backgroundImage); })()`), `${name}：视频显示封面、可以点`);
    await ev(`__doc().querySelector('.task-page .dl-item[data-kind=video]').scrollIntoView({ block: 'center' }); 1`);
    await sleep(500);
    await shot(`out/deliver-${name}-task.png`);
    await ev(`__doc().querySelector('.task-page .dl-play').click(); 1`);
    const played = await until(`(() => { const v = __doc().querySelector('.task-page .dl-item video'); return v && v.readyState >= 2 && v.currentTime > 0.3; })()`, 10000);
    check(played, `${name}：点了视频能播放`, await ev(`(() => { const v = __doc().querySelector('.task-page .dl-item video'); return v ? JSON.stringify({ rs: v.readyState, t: v.currentTime, err: v.error?.code }) : __doc().querySelector('.task-page .dl-item[data-kind=video]')?.innerText; })()`));
    check(await ev(`(() => { const v = __doc().querySelector('.task-page .dl-item video'); v.currentTime = 3; return new Promise((ok) => setTimeout(() => ok(v.currentTime >= 2.9), 800)); })()`), `${name}：能拖进度条`);
    await shot(`out/deliver-${name}-playing.png`);
    // 工人会话里也有同样的卡片
    await ev(`location.hash = '#/s/${W}'; 1`);
    check(await until(`(() => { const i = __doc().querySelector('#timeline .dl-item img'); return i && i.naturalWidth === 600; })()`), `${name}：工人会话里也能看`);
    if (name === 'mobile') await shot(`out/deliver-${name}-worker.png`);
    // 点图片：当前页全屏查看器（不开新页）；返回只关查看器，不离开会话；关闭按钮也清掉那条历史记录
    const hash0 = await ev('location.hash');
    await ev(`__doc().querySelector('#timeline .dl-item img').click(); 1`);
    check(await until(`!!document.querySelector('.iv.in') && window.awenImageViewer.isOpen() && history.state?.iv === 1`), `${name}：点图片打开查看器`);
    check(await ev(`(() => { const r = document.querySelector('.iv-img').getBoundingClientRect(); return r.width <= innerWidth + 1 && r.height <= innerHeight + 1 && r.width > 0; })()`), `${name}：图片按屏幕大小完整显示`);
    check(await ev(`(() => { const r = document.querySelector('.iv-close').getBoundingClientRect(); return r.width >= 44 && r.right <= innerWidth && r.top >= 0; })()`), `${name}：右上角有关闭按钮`);
    if (name === 'mobile') await shot(`out/deliver-${name}-viewer.png`);
    // 保存原图：浏览器里用 <a download> 下载原图地址；安卓 App（有 saveFile）交给原生
    check(await ev(`(() => { const b = document.querySelector('.iv-save'); const r = b?.getBoundingClientRect(); return !!r && r.width >= 44 && r.right <= innerWidth && r.top >= 0; })()`), `${name}：有“保存”按钮`);
    await ev(`window.__dl = []; window.__aclick = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) return void __dl.push({ href: this.href, name: this.download }); return __aclick.call(this); }; document.querySelector('.iv-save').click(); 1`);
    check(await until(`window.__dl.length === 1`), `${name}：点保存触发下载`);
    const dl = await ev(`(async () => { const d = __dl[0]; const r = await fetch(d.href); return { same: d.href === document.querySelector('.iv-img').src, ok: r.ok, type: r.headers.get('content-type'), name: d.name }; })()`);
    check(dl?.same && dl.ok && /^image\//.test(dl.type) && /\.jpg$/.test(dl.name), `${name}：下载的是这张图（能取到、是图片、有文件名）`, JSON.stringify(dl));
    check(await until(`/已下载/.test(document.querySelector('.iv-save').textContent)`), `${name}：按钮提示已下载`);
    await sleep(2200); // 按钮恢复
    await ev(`HTMLAnchorElement.prototype.click = __aclick; window.__saved = null; window.ErrandAndroid = { isApp: true, features: ['saveFile'], saveFile: async (o) => ((window.__saved = o), { name: 'x.jpg' }) }; document.querySelector('.iv-save').click(); 1`);
    check(await until(`window.__saved && window.__saved.url === document.querySelector('.iv-img').src && /已保存/.test(document.querySelector('.iv-save').textContent)`), `${name}：安卓 App 里交给原生 saveFile 保存原图`);
    check(await until(`/已保存到相册/.test(document.querySelector('.iv-tip')?.textContent || '')`), `${name}：保存成功提示保存位置`);
    await sleep(2200);
    // 原生保存失败：提示原因
    await ev(`window.ErrandAndroid = { isApp: true, features: ['saveFile'], saveFile: async () => { throw new Error('没有存储权限'); } }; document.querySelector('.iv-save').click(); 1`);
    check(await until(`/保存失败：没有存储权限/.test(document.querySelector('.iv-tip')?.textContent || '') && document.querySelector('.iv-tip').classList.contains('err')`), `${name}：保存失败提示原因`);
    await sleep(2200);
    // 旧版 App（没有 saveFile，WebView 不处理 <a download>）：不能假装“已下载”，提示先更新 App
    await ev(`window.__dl = []; HTMLAnchorElement.prototype.click = function () { if (this.download) return void __dl.push(this.href); return __aclick.call(this); }; window.ErrandAndroid = { isApp: true, platform: 'android', version: '1.0' }; document.querySelector('.iv-save').click(); 1`);
    check(await until(`/更新 App/.test(document.querySelector('.iv-tip')?.textContent || '') && !/已下载/.test(document.querySelector('.iv-save').textContent) && __dl.length === 0`), `${name}：旧版 App 里提示先更新 App`);
    await ev(`HTMLAnchorElement.prototype.click = __aclick; 1`);
    await ev(`delete window.ErrandAndroid; 1`);
    await ev('history.back(); 1');
    check(await until(`!window.awenImageViewer.isOpen() && !document.querySelector('.iv')`), `${name}：返回键只关查看器`);
    check((await ev('location.hash')) === hash0 && (await ev(`!!__doc().querySelector('#timeline .dl-item img')`)), `${name}：关查看器后还在工人会话`);
    await ev(`__doc().querySelector('#timeline .dl-item img').click(); 1`);
    await until(`window.awenImageViewer.isOpen()`);
    await ev(`document.querySelector('.iv-close').click(); 1`);
    check(await until(`!window.awenImageViewer.isOpen() && !history.state?.iv`), `${name}：关闭按钮关掉并清掉历史记录`);
    check((await ev('location.hash')) === hash0, `${name}：关闭按钮后还在工人会话`);
    // 同一条消息里多张图：左右滑 / 箭头 / 方向键切换，保存的是当前这张
    await ev(`(() => { const u = (c) => { const k = document.createElement('canvas'); k.width = 300; k.height = 400; const x = k.getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 300, 400); return k.toDataURL('image/png'); };
      window.__multi = ['#c33', '#3a3', '#33c'].map(u);
      __doc().querySelector('#timeline').insertAdjacentHTML('beforeend', '<div class="msg assistant" id="multi">' + __multi.map((s) => '<figure class="media"><a href="' + s + '" target="_blank"><img src="' + s + '" style="width:60px"></a></figure>').join('') + '</div>');
      __doc().querySelector('#multi').scrollIntoView(); return 1; })()`);
    await ev(`__doc().querySelectorAll('#multi img')[1].click(); 1`);
    check(await until(`window.awenImageViewer.isOpen() && document.querySelector('.iv-count')?.textContent === '2 / 3' && document.querySelector('.iv-img').src === __multi[1]`), `${name}：多张图从点的那张开始，显示 2 / 3`);
    const navVisible = await ev(`getComputedStyle(document.querySelector('.iv-next')).display !== 'none'`);
    check(navVisible === !mobile, `${name}：左右箭头${mobile ? '触屏不显示' : '电脑上显示'}`);
    if (!mobile) {
      await ev(`document.querySelector('.iv-next').click(); 1`);
      check(await until(`document.querySelector('.iv-count').textContent === '3 / 3' && document.querySelector('.iv-img').src === __multi[2] && document.querySelector('.iv-next').disabled`), `${name}：点右箭头到下一张，最后一张右箭头不能点`);
      await ev(`document.querySelector('.iv').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); 1`);
      check(await until(`document.querySelector('.iv-count').textContent === '2 / 3'`), `${name}：方向键 ← 回到上一张`);
      await sleep(300);
      await shot(`out/deliver-${name}-viewer-multi.png`);
    } else {
      const swipe = async (x0, x1) => {
        const y = 420;
        await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] });
        for (let k = 1; k <= 6; k++) await cmd('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + ((x1 - x0) * k) / 6, y }] });
        await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await sleep(400);
      };
      await swipe(320, 80);
      check(await until(`document.querySelector('.iv-count').textContent === '3 / 3' && document.querySelector('.iv-img').src === __multi[2]`), `${name}：左滑到下一张`);
      await swipe(320, 80);
      check(await ev(`document.querySelector('.iv-count').textContent === '3 / 3' && window.awenImageViewer.isOpen()`), `${name}：最后一张再左滑不动`);
      await swipe(80, 320);
      await swipe(80, 320);
      check(await until(`document.querySelector('.iv-count').textContent === '1 / 3' && document.querySelector('.iv-img').src === __multi[0]`), `${name}：右滑两次回到第一张`);
      await sleep(400);
      check(await ev(`(() => { const r = document.querySelector('.iv-img').getBoundingClientRect(); return Math.abs(r.left + r.width / 2 - innerWidth / 2) < 3; })()`), `${name}：切换后图片回到正中`);
      await shot(`out/deliver-${name}-viewer-multi.png`);
    }
    await ev(`window.__saved = null; window.ErrandAndroid = { isApp: true, features: ['saveFile'], saveFile: async (o) => ((window.__saved = o), {}) }; document.querySelector('.iv-save').click(); 1`);
    check(await until(`window.__saved && window.__saved.url === document.querySelector('.iv-img').src`), `${name}：保存的是当前这张`);
    await ev(`delete window.ErrandAndroid; document.querySelector('.iv-close').click(); 1`);
    check(await until(`!window.awenImageViewer.isOpen() && !history.state?.iv`), `${name}：多图查看器能关掉`);
    await ev(`__doc().querySelector('#multi').remove(); 1`);
  }
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(media, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
