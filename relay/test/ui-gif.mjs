// 真浏览器检查（本机 Chrome，无头，手机 390 宽和电脑 1280 宽）：GIF 动图在事项聊天里直接动。
// - 工人交的 GIF：卡片里的图和点开的大图都是原 GIF（多帧），负责 AI 看的是第一帧的静态图（still）；
// - 用户发的 GIF：上传前不被压成 JPEG，消息里的缩略图也是原 GIF。
// 截图写到 out/gif-*.png。用法（在仓库根目录）：node relay/test/ui-gif.mjs relay（要 ffmpeg 生成测试 GIF；CHROME=Chrome 路径）
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-gif-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', DELIVER_RETRY_MS: '200' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 测试素材：一张 6 帧的 GIF 动图、它的第一帧（still.jpg）
const media = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-gif-media-'));
const ff = process.env.FFMPEG_PATH || 'ffmpeg';
const mk = (args) => { const r = spawnSync(ff, ['-y', '-loglevel', 'error', ...args]); if (r.status !== 0) throw new Error(r.stderr.toString()); };
mk(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=5', '-frames:v', '6', path.join(media, 'image.gif')]);
mk(['-i', path.join(media, 'image.gif'), '-frames:v', '1', path.join(media, 'still.jpg')]);
const GIF = fs.readFileSync(path.join(media, 'image.gif'));
const SNAP = '/Users/me/rc/agent/.local/deliverables/2026-12-06/w1-gggggggggggg';
const files = new Map([[`${SNAP}/image.gif`, GIF], [`${SNAP}/still.jpg`, fs.readFileSync(path.join(media, 'still.jpg'))]]);
const MIME = { jpg: 'image/jpeg', gif: 'image/gif' };

const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.binaryType = 'arraybuffer';
const replies = new Map();
const ups = new Map();
const send = (m) => agent.send(JSON.stringify(m));
agent.onmessage = (e) => {
  if (typeof e.data !== 'string') {
    // 网页上传的文件：收齐了存起来
    const buf = Buffer.from(e.data);
    const len = buf.readUInt32BE(0);
    const h = JSON.parse(buf.subarray(4, 4 + len).toString());
    const u = ups.get(h.reqId) ?? [];
    ups.set(h.reqId, u);
    u.push(buf.subarray(4 + len));
    if (h.final) {
      const p = `/tmp/chat/.uploads/${h.name}`;
      files.set(p, Buffer.concat(u));
      agentMsgs.push({ t: 'uploaded', name: h.name, path: p });
      send({ t: 'reply', reqId: h.reqId, ok: true, data: { path: p, kind: 'image' } });
    }
    return;
  }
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
send({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'chat', name: '普通对话', path: '/tmp/chat', isGit: false, chat: true }, { id: 'p1', name: 'game', path: '/tmp/game', isGit: true }], running: [], features: ['sup_images', 'upload', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'deliver'] });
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
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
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
/** 在页面里取一个链接，看它是不是多帧的 GIF（浏览器自己解码，帧数 > 1 才会动） */
const gifInfo = (urlExpr) => ev(`(async () => {
  const r = await fetch(${urlExpr});
  const type = r.headers.get('content-type');
  const d = new ImageDecoder({ data: await r.arrayBuffer(), type: 'image/gif' });
  await d.tracks.ready;
  return { type, frames: d.tracks.selectedTrack.frameCount, animated: d.tracks.selectedTrack.animated };
})().catch((e) => ({ err: String(e) }))`);
fs.mkdirSync('out', { recursive: true });
try {
  const c = await creply({ t: 'task_create', title: '做一个待机动画', lead: true, text: '撑伞刀客待机动画' });
  const A = c.data?.task?.id ?? c.task?.id;
  let r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  const cw = await call(r.roundId, 'create_worker', { project: 'game', text: '做待机动画' });
  const W = cw.data?.sessionId;
  done(r.roundId);
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } });
  send({ t: 'event', sessionId: W, event: { kind: 'deliver', items: [
    { kind: 'image', name: 'out/idle.gif', caption: '待机动画', hash: '3'.repeat(64), size: 5 * 1024 * 1024, path: `${SNAP}/image.gif`, still: `${SNAP}/still.jpg` },
  ] } });
  send({ t: 'event', sessionId: W, event: { kind: 'report', status: 'done', text: '待机动画做好了' } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } });
  r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'worker', '工人结果轮');
  const imgs = r.images ?? [];
  check(imgs.length === 1 && imgs[0].mediaType === 'image/jpeg' && imgs[0].path === `${SNAP}/still.jpg`, '负责 AI 看的是第一帧的静态图（大 GIF 模型看不了）', JSON.stringify(imgs.map((x) => [x.path, x.mediaType])) + JSON.stringify(r.imageNotes));
  check(r.prompt.includes(`- 图片 \`${SNAP}/still.jpg\``) && !r.prompt.includes('image.gif'), '负责 AI 输入里的附件行是静态图');
  done(r.roundId);

  // 用户在事项聊天里发 GIF：网页上传（走 shrinkImage）后原样到电脑上
  for (const [name, w, h, mobile] of [['mobile', 390, 844, true], ['desktop', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(800);
    await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${A}'; location.reload(); 1`);
    check(await until(`(() => { const i = __doc().querySelector('.task-page .dl-item img.dl-img'); return i && i.complete && i.naturalWidth === 320; })()`), `${name}：工人交的 GIF 显示出来了`);
    const card = await gifInfo(`__doc().querySelector('.task-page .dl-item img.dl-img').src`);
    check(card.type === 'image/gif' && card.frames === 6, `${name}：卡片里的图是原 GIF（6 帧，会动）`, JSON.stringify(card));
    check(await ev(`(() => { const a = __doc().querySelector('.task-page .dl-item a.dl-open'); return a.href === a.querySelector('img').src; })()`), `${name}：点开的大图也是同一个 GIF`);
    await ev(`__doc().querySelector('.task-page .dl-item').scrollIntoView({ block: 'center' }); 1`);
    await sleep(300);
    await shot(`out/gif-${name}-deliver.png`);

    if (name === 'mobile') {
      // shrinkImage 不碰 GIF；用页面自己的上传函数把 GIF 传上去
      const same = await ev(`(async () => { const f = new File([new Uint8Array(${JSON.stringify([...GIF])})], 'idle.gif', { type: 'image/gif' }); return (await shrinkImage(f)) === f; })()`);
      check(same, '上传前 GIF 不被压成 JPEG');
      const up = await (await fetch(`http://127.0.0.1:${port}/api/upload?project=${encodeURIComponent('mac/chat')}&name=user.gif`, { method: 'POST', headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/octet-stream' }, body: GIF })).json();
      check(up.path?.endsWith('user.gif') && files.get(up.path)?.equals(GIF), '上传到电脑上的是原 GIF', JSON.stringify(up));
      client.send(JSON.stringify({ t: 'lead_send', taskId: A, text: `参考这个动作\n\n📎 附件：\n- 图片 \`${up.path}\`` }));
      const lr = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'user', '用户轮');
      done(lr.roundId);
      globalThis.userGif = up.path;
    }
    check(await until(`(() => { const i = __doc().querySelector('.task-page .msg-atts img.att-img'); return i && i.complete && i.naturalWidth === 320; })()`), `${name}：用户发的 GIF 显示出来了`);
    const mine = await gifInfo(`__doc().querySelector('.task-page .msg-atts img.att-img').src`);
    check(mine.frames === 6, `${name}：用户发的 GIF 缩略图是原动图（6 帧）`, JSON.stringify(mine));
    const big = await gifInfo(`__doc().querySelector('.task-page .msg-atts a.media').href`);
    check(big.frames === 6, `${name}：点开的大图也是动图`, JSON.stringify(big));
    await ev(`__doc().querySelector('.task-page .msg-atts').scrollIntoView({ block: 'center' }); 1`);
    await sleep(300);
    await shot(`out/gif-${name}-user.png`);
  }
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(media, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
