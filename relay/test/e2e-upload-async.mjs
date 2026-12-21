// 端到端：上传“收完就回”（relay/src/upstage.ts）。真 relay + 假电脑（支持 upload_dest），假网页（不跑模型）。
// - 手机传完马上拿到电脑上的保存路径（不等电脑存好 / 分析完）；
// - 消息发给电脑之前等附件转完：工人开始一轮、秘书一轮都在附件到了以后；视频的附件行补上时间线；
// - 转失败自动重试，最后还是失败就在消息里写明；等附件时点停止就不发了；
// - relay 重启：收完的文件接着转；旧版电脑端（没有 upload_dest）照旧等电脑存好再回；
// - 日志：[upload] done mode=async|sync … 一行一次。
// 用法（在仓库根目录）：node relay/test/e2e-upload-async.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-upasync-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', STAGE_MAX_TRIES: '2', STAGE_BACKOFF_MS: '100', UPLOAD_RECONNECT_MS: '1500', UPLOAD_REPLY_MS: '3000' };
let relay;
let log = '';
const startRelay = async () => {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
await startRelay();

const FULL = ['upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'evidence', 'claim', 'lead', 'secretary', 'help', 'sup_images', 'video_timeline'];
const UPDIR = 'D:\\rc\\agent\\.local\\uploads';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png-body')]);

/** 假电脑：收上传分段（按 dest 存）；回复先扣着，测试里放行（hold），或者回失败（fail） */
async function fakeAgent(id, name, features, uploadDir) {
  const msgs = [];
  const ups = new Map();
  const held = [];
  const files = new Map();
  let ws;
  const mode = { hold: true, fail: new Set() };
  const reply = (m) => ws.send(JSON.stringify(m));
  const onmessage = (e) => {
    if (typeof e.data !== 'string') {
      const buf = Buffer.from(e.data);
      const len = buf.readUInt32BE(0);
      const h = JSON.parse(buf.subarray(4, 4 + len).toString());
      const u = ups.get(h.reqId) ?? { parts: [] };
      ups.set(h.reqId, u);
      u.parts.push(buf.subarray(4 + len));
      msgs.push({ t: 'chunk', h, n: buf.length - 4 - len });
      if (!h.final) return;
      const p = h.dest ? `${uploadDir}\\${h.dest.replace(/\//g, '\\')}` : `${uploadDir}\\2026-12-13\\${h.name}`;
      const isVideo = /\.mp4$/.test(h.name);
      const extra = isVideo ? { duration: 12, frames: [`${p.replace(/\.mp4$/, '')}-frames\\f001-00m00.0s.jpg`], modelFrames: [`${p.replace(/\.mp4$/, '')}-frames\\f001-00m00.0s.jpg`], timeline: `${p.replace(/\.mp4$/, '')}-frames\\时间线.md`, transcript: 'done' } : {};
      const res = mode.fail.has(h.name)
        ? { t: 'reply', reqId: h.reqId, ok: false, error: '电脑磁盘满了' }
        : { t: 'reply', reqId: h.reqId, ok: true, data: { path: p, kind: isVideo ? 'video' : 'image', ...extra, ms: { analyze: 800 } } };
      if (!mode.fail.has(h.name)) files.set(p, Buffer.concat(u.parts));
      msgs.push({ t: 'uploaded', name: h.name, path: p, h });
      if (mode.hold && !mode.fail.has(h.name)) held.push({ name: h.name, res });
      else reply(res);
      return;
    }
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (m.t === 'read_file') {
      const f = files.get(m.path) ?? Buffer.from('frame');
      const header = Buffer.from(JSON.stringify({ reqId: m.reqId, size: f.length, start: m.start, mime: 'application/octet-stream' }));
      const len = Buffer.alloc(4);
      len.writeUInt32BE(header.length);
      return ws.send(Buffer.concat([len, header, f.subarray(m.start, m.start + m.length)]));
    }
    if (m.reqId && m.t !== 'sup_run' && m.t !== 'sup_reply') reply({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  const open = async () => {
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
    ws.binaryType = 'arraybuffer';
    ws.onmessage = onmessage;
    await new Promise((r) => (ws.onopen = r));
    reply({ t: 'hello', machine: { id, name }, projects: [{ id: 'chat', name: '普通对话', path: '/c', isGit: false, chat: true }, ...[1, 2, 3, 4, 5, 6].map((i) => ({ id: `p${i}`, name: `proj${i}`, path: `D:/code/x${i}`, isGit: false }))], running: [], features, ...(uploadDir ? { uploadDir } : {}) });
  };
  await open();
  return {
    get ws() { return ws; }, msgs, held, mode, files, open, reply,
    release: (name) => { const i = held.findIndex((x) => x.name === name); if (i >= 0) reply(held.splice(i, 1)[0].res); return i >= 0; },
    has: (pred) => msgs.some(pred),
    waitFor: async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) return m; await sleep(20); } throw new Error(`${name} 等不到 ${what}\n${log.slice(-2500)}`); },
  };
}

let desk = await fakeAgent('desk', '台式机', [...FULL, 'upload_dest'], UPDIR);
const oldpc = await fakeAgent('old', '旧电脑', ['upload', 'projects', 'report_status', 'files', 'video_timeline']);
oldpc.mode.hold = false;

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
let client;
const cmsgs = [];
const connectClient = async () => {
  client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
  await new Promise((r) => (client.onopen = r));
  await sleep(200);
};
await connectClient();
const csend = (m) => client.send(JSON.stringify(m));
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 200; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const upload = async (project, name, bytes, uid) => {
  const t0 = Date.now();
  const r = await fetch(`http://127.0.0.1:${port}/api/upload?project=${encodeURIComponent(project)}&name=${encodeURIComponent(name)}${uid ? `&uid=${uid}` : ''}`, { method: 'POST', headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/octet-stream' }, body: bytes });
  return { status: r.status, ms: Date.now() - t0, ...(await r.json()) };
};
const att = (lines) => `\n\n📎 附件：\n${lines.join('\n')}`;
const runOf = (sid) => (m) => m.t === 'run' && m.sessionId === sid;

try {
  // ---------- 1. 图片：收完就回，路径是电脑上的（relay 定的） ----------
  const img = await upload('desk/p1', 'shot 1.png', PNG);
  check(img.status === 200 && img.pending === true && img.kind === 'image', '图片上传马上返回（pending）', JSON.stringify(img));
  check(/^D:\\rc\\agent\\\.local\\uploads\\\d{4}-\d\d-\d\d\\\d{6}-\w{8}-shot_1\.png$/.test(img.path ?? ''), '路径照电脑的上传目录算（Windows 分隔符）', img.path);
  const ch = await desk.waitFor((m) => m.t === 'uploaded' && m.name === 'shot 1.png', '电脑收到图片');
  check(ch.path === img.path && ch.h.dest && !ch.h.dest.includes('\\'), '电脑按 dest 存到同一个路径', ch.h.dest);
  check(desk.held.length === 1, '电脑的回复还扣着（模拟慢）');

  // ---------- 2. 开工人：附件没到电脑前不发 run，到了才发 ----------
  const cs = await creply({ t: 'create_session', projectId: 'desk/p1', text: `看这张图${att([`- 图片 \`${img.path}\``])}` });
  check(cs.ok, '开会话', cs.error);
  const W = cs.data.session.id;
  await sleep(600);
  check(!desk.has(runOf(W)), '附件还没转完：工人还没开始');
  desk.release('shot 1.png');
  const run = await desk.waitFor(runOf(W), '附件转完后工人开始');
  check(run.text.includes(img.path) && !run.text.includes('系统说明'), '工人收到的消息里是这个路径', run.text);
  check(/\[upload\] done mode=async uid=\S+ kind=image size=0\.00MB machine="台式机" recv=\S+ ready=\S+ push=\S+ xfer=\S+ analyze=0\.8s total=\S+ tries=1/.test(log), '日志：一行 done mode=async，分段用时', log.split('\n').filter((l) => l.includes('[upload]')).join('\n'));
  check(/\[upload\] gate waited=\S+ n=1/.test(log), '日志：记下消息等附件等了多久');

  // ---------- 3. 视频：附件行先写“正在分析”，发给电脑时补上时间线 ----------
  const vid = await upload('desk/p1', 'clip.mp4', Buffer.alloc(2.5 * 1024 * 1024, 1));
  check(vid.status === 200 && vid.pending && vid.kind === 'video' && !vid.timeline, '视频马上返回（还没有时间线）', JSON.stringify(vid));
  await desk.waitFor((m) => m.t === 'uploaded' && m.name === 'clip.mp4', '电脑收完视频');
  const chunks = desk.msgs.filter((m) => m.t === 'chunk' && m.h.name === 'clip.mp4');
  check(chunks.length === 3 && chunks.every((c, i) => c.h.offset === i * 1024 * 1024) && chunks[2].h.final, '分三段转给电脑，offset 连续', JSON.stringify(chunks.map((c) => c.h.offset)));
  const cs2 = await creply({ t: 'create_session', projectId: 'desk/p2', text: `看视频${att([`- 视频 \`${vid.path}\`（正在分析）`])}` });
  const W2 = cs2.data.session.id;
  await sleep(400);
  check(!desk.has(runOf(W2)), '视频还在分析：工人还没开始');
  desk.release('clip.mp4');
  const run2 = await desk.waitFor(runOf(W2), '视频分析完工人开始');
  check(run2.text.includes(`- 视频 \`${vid.path}\`（时长 12 秒；时间线：\`${vid.path.replace(/\.mp4$/, '')}-frames\\时间线.md\`；1 张帧；旁白已转文字）`) && !run2.text.includes('正在分析'), '附件行补上了时间线', run2.text);

  // ---------- 4. 秘书：这一轮等附件到了再开，图片直接用 relay 存的那份 ----------
  const img2 = await upload('desk/chat', 'b.png', PNG);
  csend({ t: 'sup_send', text: `看看这个${att([`- 图片 \`${img2.path}\``])}` });
  await sleep(600);
  check(!desk.has((m) => m.t === 'sup_run' && m.trigger === 'user'), '附件没到：Awen 这一轮还没开');
  desk.release('b.png');
  const sec = await desk.waitFor((m) => m.t === 'sup_run' && m.trigger === 'user', 'Awen 一轮');
  check(sec.images?.length === 1 && Buffer.from(sec.images[0].data, 'base64').equals(PNG), 'Awen 拿到图片（relay 存的副本）', JSON.stringify(sec.images?.map((x) => x.path)));
  desk.reply({ t: 'sup_done', roundId: sec.roundId, ok: true, text: '' });

  // ---------- 5. 电脑一直存不了：重试 2 次后放弃，消息里写明 ----------
  desk.mode.fail.add('bad.png');
  const bimg = await upload('desk/p1', 'bad.png', PNG);
  check(bimg.status === 200 && bimg.pending, '上传照样马上返回');
  const cs3 = await creply({ t: 'create_session', projectId: 'desk/p3', text: `看${att([`- 图片 \`${bimg.path}\``])}` });
  const run3 = await desk.waitFor(runOf(cs3.data.session.id), '放弃后照样发消息', 10000);
  check(run3.text.includes('系统说明：这些附件读不到，请告诉用户重新上传') && run3.text.includes('电脑磁盘满了'), '消息里写明附件没传到', run3.text);
  check(desk.msgs.filter((m) => m.t === 'uploaded' && m.name === 'bad.png').length === 2, '重试了一次（共 2 次）');
  check(/\[upload\] retry uid=\S+ try=1/.test(log) && /\[upload\] fail mode=async .*tries=2 stage=agent err="电脑磁盘满了"/.test(log), '日志：retry / fail 各一行');

  // ---------- 6. 等附件的时候点停止：不发了 ----------
  const simg = await upload('desk/p1', 'stop.png', PNG);
  const cs4 = await creply({ t: 'create_session', projectId: 'desk/p4', text: `看${att([`- 图片 \`${simg.path}\``])}` });
  const W4 = cs4.data.session.id;
  await sleep(200);
  csend({ t: 'stop', sessionId: W4 });
  await sleep(300);
  desk.release('stop.png');
  await sleep(500);
  check(!desk.has(runOf(W4)), '停止后附件到了也不发');
  // 停了以后再发一条（也带着还在转的附件）：只发新的这条，旧的不会冒出来
  const simg2 = await upload('desk/p1', 'stop2.png', PNG);
  csend({ t: 'send', sessionId: W4, text: `换这张${att([`- 图片 \`${simg2.path}\``])}` });
  await sleep(400);
  check(!desk.has(runOf(W4)), '新的一条也在等附件');
  desk.release('stop2.png');
  const run4 = await desk.waitFor(runOf(W4), '停止后再发的那条');
  await sleep(300);
  check(run4.text.includes(simg2.path) && !run4.text.includes(simg.path) && desk.msgs.filter(runOf(W4)).length === 1, '只发了新的那条', run4.text);

  // ---------- 7. relay 重启：收完、还没转成的接着转，之后发消息照常 ----------
  const rimg = await upload('desk/p1', 'restart.png', PNG);
  await desk.waitFor((m) => m.t === 'uploaded' && m.name === 'restart.png', '重启前电脑收到一次');
  // 重启时还有一条消息在等附件：重启后电脑连上，附件到了照样发出
  const gimg = await upload('desk/p1', 'gated.png', PNG);
  const csG = await creply({ t: 'create_session', projectId: 'desk/p6', text: `等附件的消息${att([`- 图片 \`${gimg.path}\``])}` });
  const WG = csG.data.session.id;
  await sleep(300);
  check(!desk.has(runOf(WG)), '重启前：这条在等附件');
  desk.held.length = 0; // 这几次的回复丢了（relay 重启）
  relay.kill();
  await sleep(500);
  const n0 = desk.msgs.filter((m) => m.t === 'uploaded' && m.name === 'restart.png').length;
  await startRelay();
  desk.mode.hold = false;
  await desk.open();
  await oldpc.open();
  await connectClient();
  await desk.waitFor((m) => m.t === 'uploaded' && m.name === 'restart.png' && desk.msgs.filter((x) => x.t === 'uploaded' && x.name === 'restart.png').length > n0, 'relay 重启后接着转', 8000);
  check(/\[upload\] relay 重启：接着把 2 个上传转给电脑/.test(log), '日志：重启后接着转');
  const runG = await desk.waitFor(runOf(WG), '重启前在等附件的消息，重启后发出', 20000);
  check(runG.text.includes(gimg.path) && !runG.text.includes('系统说明'), '重启前在等附件的消息没丢：附件到了就发出', runG.text);
  await sleep(300);
  const cs5 = await creply({ t: 'create_session', projectId: 'desk/p5', text: `看${att([`- 图片 \`${rimg.path}\``])}` });
  const run5 = await desk.waitFor(runOf(cs5.data.session.id), '重启后发消息');
  check(run5.text.includes(rimg.path) && !run5.text.includes('系统说明'), '重启后附件到了，消息照常');

  // ---------- 8. 旧版电脑端（没有 upload_dest）：照旧等电脑存好再回，日志 mode=sync ----------
  const old = await upload('old/p1', 'o.png', PNG);
  check(old.status === 200 && !old.pending && /o\.png$/.test(old.path ?? ''), '旧版电脑端：等电脑回复，结果不是 pending', JSON.stringify(old));
  check(/\[upload\] done mode=sync uid=\S+ kind=image .*machine="旧电脑" recv=\S+ ready=\S+/.test(log), '日志：done mode=sync');

  // ---------- 9. 续传：收了一半手机断了，查进度拿到 received，从那里接着传；位置不对 409 ----------
  {
    const http = await import('node:http');
    const full = Buffer.alloc(3 * 1024 * 1024 + 123);
    for (let i = 0; i < full.length; i++) full[i] = i % 251;
    const uid = 'uid-resume-0001';
    const q = `project=desk%2Fp6&name=big.mp4&uid=${uid}&total=${full.length}`;
    // 只发前 1.5MB 就断开
    await new Promise((resolve) => {
      const rq = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/upload?${q}`, headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/octet-stream', 'content-length': full.length } });
      rq.on('error', () => resolve());
      rq.write(full.subarray(0, 1.5 * 1024 * 1024), () => setTimeout(() => { rq.destroy(); resolve(); }, 300));
    });
    await sleep(300);
    const st = await (await fetch(`http://127.0.0.1:${port}/api/upload/status?uid=${uid}`, { headers: { authorization: `Bearer ${login.token}` } })).json();
    check(st.state === 'partial' && st.received > 0 && st.received <= 1.5 * 1024 * 1024, `断了以后查进度：partial，已收 ${st.received} 字节`, JSON.stringify(st));
    const wrong = await fetch(`http://127.0.0.1:${port}/api/upload?${q}&offset=5`, { method: 'POST', headers: { authorization: `Bearer ${login.token}` }, body: Buffer.from('x') });
    const wj = await wrong.json();
    check(wrong.status === 409 && wj.received === st.received, '续传位置不对：409，告诉手机该从哪传', JSON.stringify(wj));
    const r2 = await fetch(`http://127.0.0.1:${port}/api/upload?${q}&offset=${st.received}`, { method: 'POST', headers: { authorization: `Bearer ${login.token}` }, body: full.subarray(st.received) });
    const j2 = await r2.json();
    check(r2.status === 200 && j2.pending && /big\.mp4$/.test(j2.path), '续传剩下的：完成', JSON.stringify(j2));
    const got = await desk.waitFor((m) => m.t === 'uploaded' && m.name === 'big.mp4', '电脑收到续传的视频');
    check(desk.files.get(got.path)?.equals(full), '电脑收到的内容和原文件一模一样');
    check(/\[upload\] partial uid=uid-resume-0001/.test(log) && /\[upload\] resume-recv uid=uid-resume-0001/.test(log), '日志：partial / resume-recv');
    const legacy = await fetch(`http://127.0.0.1:${port}/api/upload?project=old%2Fp1&name=l.png&uid=uid-legacy-001&offset=10`, { method: 'POST', headers: { authorization: `Bearer ${login.token}` }, body: Buffer.from('x') });
    check(legacy.status === 409 && (await legacy.json()).received === 0, '没有可续的（旧版电脑端走老路）：409 received=0，手机从头传');
  }

  // ---------- 10. 上传请求不受 Node 5 分钟整体时限：服务器设置 ----------
  check(!/requestTimeout/.test(log), '（启动无报错）');
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
