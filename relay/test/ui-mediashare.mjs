// 真浏览器检查（本机 Chrome，无头，手机 390 宽和电脑 1280 宽）：验收视频卡片下的「复制链接」「下载」「分享」（relay/public/mediashare.js）。
// 复制出来的是带域名的完整签名链接（/api/media/…），不带登录令牌；不带登录信息直接请求能拿到视频。
// 截图写到 out/mediashare-*.png。用法（在仓库根目录）：node relay/test/ui-mediashare.mjs relay（要 ffmpeg；CHROME=Chrome 路径）
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-ms-'));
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
const media = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-ms-media-'));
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
send({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'game', path: '/tmp/game', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'deliver'] });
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
  const c = await creply({ t: 'task_create', title: '再做一个新怪物', text: '做撑伞刀客', projectId: 'mac/p1', machineId: 'mac' });
  const A = c.data?.task?.id ?? c.task?.id;
  const W = c.data?.task?.sessionIds?.[0];
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '执行会话开始');
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } });
  send({ t: 'event', sessionId: W, event: { kind: 'deliver', items: [
    { kind: 'image', name: 'art/umbrella_swordsman.png', caption: '撑伞刀客立绘', hash: '1'.repeat(64), size: 1, path: '/snap/image.jpg' },
    { kind: 'video', name: 'out/attack.mov', caption: '攻击动作录屏', hash: '2'.repeat(64), size: 1, path: '/snap/video.mov', poster: '/snap/poster.jpg', play: '/snap/play.mp4', duration: 4, width: 854, height: 480 },
  ] } });
  send({ t: 'event', sessionId: W, event: { kind: 'report', status: 'done', text: '撑伞刀客做好了' } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } });
  await sleep(500);
  const playBytes = files.get('/snap/play.mp4').length;
  const V = `__doc().querySelector('#timeline .dl-item[data-kind=video]')`;
  const btn = (a) => `${V}.querySelector('.ms-act[data-ms=${a}]')`;
  const lastToast = `[...__doc().querySelectorAll('#toasts .toast')].map((t) => t.textContent).join(' | ')`;
  // 剪贴板：包一层记下写进去的内容（真写也照写）
  const hookClip = `(() => { const w = __win(); w.__clip = []; const n = w.navigator.clipboard; const orig = n.writeText.bind(n); n.writeText = (t) => (w.__clip.push(t), orig(t).catch(() => {})); n.write = undefined; return 1; })()`;
  /** 不带任何登录信息直接请求复制出来的链接 */
  const probe = async (u) => { const r = await fetch(u); const b = Buffer.from(await r.arrayBuffer()); return { status: r.status, type: r.headers.get('content-type'), len: b.length }; };

  for (const [name, w, h, mobile] of [['mobile', 390, 844, true], ['desktop', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 });
    await cmd('Browser.grantPermissions', { origin: `http://127.0.0.1:${port}`, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(800);
    await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${A}'; location.reload(); 1`);
    check(await until(`(() => { const b = __doc().querySelector('#timeline .dl-play'); return b && !b.disabled; })()`), `${name}：视频卡片可以点`);
    const acts = await ev(`[...${V}.querySelectorAll('.ms-act')].map((b) => b.textContent.trim())`);
    check(JSON.stringify(acts) === JSON.stringify(mobile ? ['复制链接', '下载', '分享'] : ['复制链接', '下载']), `${name}：按钮是 ${mobile ? '复制链接 / 下载 / 分享' : '复制链接 / 下载（电脑不显示分享）'}`, JSON.stringify(acts));
    check(await ev(`!__doc().querySelector('#timeline .dl-item[data-kind=image] .ms-acts')`), `${name}：图片卡片不加这排按钮`);
    const layout = `(() => { const v = ${V}; const row = v.querySelector('.ms-acts').getBoundingClientRect(); const media = (v.querySelector('video') || v.querySelector('.dl-play')).getBoundingClientRect(); const tl = __doc().querySelector('#timeline').getBoundingClientRect();
      const bs = [...v.querySelectorAll('.ms-act')].map((b) => b.getBoundingClientRect());
      return { below: row.top >= media.bottom - 0.5, inside: bs.every((r) => r.right <= tl.right + 0.5 && r.left >= tl.left - 0.5), oneRow: new Set(bs.map((r) => Math.round(r.top))).size === 1, minH: Math.min(...bs.map((r) => r.height)) }; })()`;
    let L = await ev(layout);
    check(L.below && L.inside && L.oneRow && L.minH >= (mobile ? 34 : 30), `${name}：按钮在视频下面一排、不挡画面、不超出（高 ${L.minH}px）`, JSON.stringify(L));
    await ev(`${V}.scrollIntoView({ block: 'center' }); 1`);
    await sleep(400);
    await shot(`out/mediashare-${name}.png`);

    // 复制链接
    await ev(hookClip);
    await ev(`${btn('copy')}.click(); 1`);
    check(await until(`__win().__clip.length === 1`), `${name}：点“复制链接”写进剪贴板`);
    const link = await ev(`__win().__clip[0]`);
    check(link?.startsWith(`http://127.0.0.1:${port}/api/media/`) && /[?&]s=\d+\./.test(link) && !link.includes(login.token) && !/\/api\/file/.test(link), `${name}：复制的是带域名的完整签名链接，不带登录令牌`, link);
    const exp = Number(/[?&]s=(\d+)\./.exec(link || '')?.[1]);
    check(exp - Date.now() > 23 * 3600_000, `${name}：链接还有将近 24 小时有效`);
    check(await until(`/已复制链接.*24 小时/.test(${lastToast})`), `${name}：提示已复制、24 小时有效`, await ev(lastToast));
    const p = await probe(link);
    check(p.status === 200 && /^video\//.test(p.type) && p.len === playBytes, `${name}：不带登录信息打开复制的链接，拿到整段视频`, JSON.stringify(p));
    if (name === 'mobile') await shot(`out/mediashare-${name}-copied.png`);
    // 剪贴板 API 用不了：退回 execCommand
    await ev(`(() => { const w = __win(); w.navigator.clipboard.writeText = () => Promise.reject(new Error('no')); w.__ex = 0; const d = w.document; const o = d.execCommand.bind(d); d.execCommand = (c) => (c === 'copy' ? (w.__ex++, w.__exText = d.activeElement?.value, true) : o(c)); return 1; })()`);
    await ev(`${btn('copy')}.click(); 1`);
    check(await until(`__win().__ex === 1 && /\\/api\\/media\\//.test(__win().__exText)`), `${name}：剪贴板 API 不能用时退回老办法复制`);

    // 下载（浏览器 / 电脑端：<a download>）
    await ev(`(() => { const w = __win(); w.__dl = []; w.__aclick = w.HTMLAnchorElement.prototype.click; w.HTMLAnchorElement.prototype.click = function () { if (this.download) return void w.__dl.push({ href: this.href, name: this.download }); return w.__aclick.call(this); }; return 1; })()`);
    await ev(`${btn('download')}.click(); 1`);
    check(await until(`__win().__dl.length === 1`), `${name}：点“下载”触发下载`);
    const dl = await ev(`__win().__dl[0]`);
    check(dl?.href?.startsWith(`http://127.0.0.1:${port}/api/media/`) && dl.name === 'attack.mp4', `${name}：下载签名链接，文件名 attack.mp4`, JSON.stringify(dl));
    check(await until(`/已开始下载/.test(${lastToast})`), `${name}：提示已开始下载`);
    await ev(`__win().HTMLAnchorElement.prototype.click = __win().__aclick; 1`);
    // App 里：交给原生 saveFile 存相册
    await ev(`(() => { const w = __win(); w.__saved = null; w.ErrandAndroid = { isApp: true, features: ['saveFile'], saveFile: async (o) => ((w.__saved = o), { folder: 'Movies/Errand', name: 'attack.mp4' }) }; return 1; })()`);
    await ev(`${btn('download')}.click(); 1`);
    check(await until(`__win().__saved && /\\/api\\/media\\//.test(__win().__saved.url) && __win().__saved.name === 'attack.mp4'`), `${name}：App 里交给原生保存视频`);
    check(await until(`/已保存到相册/.test(${lastToast})`), `${name}：提示已保存到相册`);
    // 旧版安卓 App（没有 saveFile）：提示更新
    await ev(`__win().ErrandAndroid = { isApp: true, platform: 'android' }; 1`);
    await ev(`${btn('download')}.click(); 1`);
    check(await until(`/更新 App/.test(${lastToast})`), `${name}：旧版 App 提示先更新`);
    await ev(`delete __win().ErrandAndroid; 1`);

    if (mobile) {
      // 分享：navigator.share 带视频文件
      await ev(`(() => { const w = __win(); w.__sh = []; w.navigator.canShare = (d) => true; w.navigator.share = async (d) => { w.__sh.push({ title: d.title, text: d.text, url: d.url, files: (d.files || []).map((f) => ({ name: f.name, type: f.type, size: f.size })) }); }; return 1; })()`);
      await ev(`${btn('share')}.click(); 1`);
      check(await until(`__win().__sh.length === 1`), `${name}：点“分享”调起系统分享`);
      const sh = await ev(`__win().__sh[0]`);
      check(sh?.files?.length === 1 && sh.files[0].type === 'video/mp4' && sh.files[0].size === playBytes && sh.files[0].name === 'attack.mp4' && /\/api\/media\//.test(sh.text), `${name}：分享带上视频文件和链接`, JSON.stringify(sh));
      check(/攻击动作录屏/.test(sh?.title || ''), `${name}：分享标题带视频说明`);
      // 不能带文件：只分享链接
      await ev(`(() => { const w = __win(); w.__sh = []; w.navigator.canShare = (d) => !d.files; return 1; })()`);
      await ev(`${btn('share')}.click(); 1`);
      check(await until(`__win().__sh.length === 1 && __win().__sh[0].files.length === 0 && /^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/api\\/media\\//.test(__win().__sh[0].url)`), `${name}：不支持带文件时只分享链接`);
      // 拉完文件手势过期（NotAllowedError）：按钮变“点这里分享”，再点一下就分享
      await ev(`(() => { const w = __win(); w.__sh = []; w.__n = 0; w.navigator.canShare = () => true; w.navigator.share = async (d) => { if (w.__n++ === 0) throw new DOMException('no gesture', 'NotAllowedError'); w.__sh.push({ files: (d.files || []).length }); }; return 1; })()`);
      await ev(`${btn('share')}.click(); 1`);
      check(await until(`/点这里分享/.test(${btn('share')}.textContent) && ${btn('share')}.classList.contains('ready')`), `${name}：手势过期时按钮变成“点这里分享”`);
      await shot(`out/mediashare-${name}-ready.png`);
      await ev(`${btn('share')}.click(); 1`);
      check(await until(`__win().__sh.length === 1 && __win().__sh[0].files === 1 && /^分享$/.test(${btn('share')}.textContent.trim())`), `${name}：再点一下带文件分享出去，按钮恢复`);
      // 用户取消分享：不报错
      await ev(`(() => { const w = __win(); w.navigator.canShare = () => true; w.navigator.share = async () => { throw new DOMException('cancel', 'AbortError'); }; return 1; })()`);
      const before = await ev(`__doc().querySelectorAll('#toasts .toast.err').length`);
      await ev(`${btn('share')}.click(); 1`);
      await sleep(1200);
      check((await ev(`__doc().querySelectorAll('#toasts .toast.err').length`)) === before, `${name}：取消分享不弹错误`);
      // 没有 navigator.share：复制链接兜底
      await ev(hookClip);
      await ev(`(() => { const w = __win(); w.navigator.share = undefined; w.navigator.canShare = undefined; return 1; })()`);
      await ev(`${btn('share')}.click(); 1`);
      check(await until(`__win().__clip.length === 1 && /\\/api\\/media\\//.test(__win().__clip[0]) && /已复制链接/.test(${lastToast})`), `${name}：不能分享的环境退回复制链接`);
      // 安卓 App（features 含 share）：交给原生分享（原生下载文件），失败时退回只分享文字
      await ev(`(() => { const w = __win(); w.__ns = []; w.ErrandAndroid = { isApp: true, features: ['saveFile', 'share'], saveFile: async () => ({}), share: async (o) => { w.__ns.push(o); if (o.url) throw new Error('文件太大'); return { mode: 'text' }; } }; return 1; })()`);
      await ev(`${btn('share')}.click(); 1`);
      check(await until(`__win().__ns.length === 2`), `${name}：安卓 App 交给原生分享`);
      const ns = await ev(`__win().__ns`);
      check(/^http:\/\/127\.0\.0\.1:\d+\/api\/media\//.test(ns?.[0]?.url) && ns[0].name === 'attack.mp4' && !ns[1].url && ns[1].text.includes(ns[0].url), `${name}：先带文件分享，拉文件失败退回分享链接文字`, JSON.stringify(ns));
      await ev(`delete __win().ErrandAndroid; 1`);
    }

    // 播放以后按钮还在，在视频下面，不挡控制条
    await ev(`__doc().querySelector('#timeline .dl-play').click(); 1`);
    check(await until(`(() => { const v = ${V}.querySelector('video'); return v && v.readyState >= 2; })()`, 10000), `${name}：视频能播放`);
    L = await ev(layout);
    check(L.below && L.inside && (await ev(`${V}.querySelectorAll('.ms-act').length`)) === (mobile ? 3 : 2), `${name}：播放后按钮还在视频下面`, JSON.stringify(L));
    await sleep(600);
    await ev(`${V}.scrollIntoView({ block: 'center' }); 1`);
    await sleep(300);
    await shot(`out/mediashare-${name}-playing.png`);
  }
  // 安全：分享链接只认 /api/media，私人附件地址（/api/file?token=…）不给
  check(await ev(`(() => { try { __win().awenMediaShare.shareUrl('/api/file?project=a&path=b&token=x'); return false; } catch { return true; } })()`), '拿 /api/file 地址当分享链接会被拒');
  check(await ev(`(() => { try { __win().awenMediaShare.shareUrl('/api/media/x?v=file&s=1.a&token=x'); return false; } catch { return true; } })()`), '带登录令牌的地址会被拒');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(media, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
