// 端到端：真 relay + 两台假电脑 + 假网页（不跑模型）。秘书能看到用户发的图片；事项开在另一台电脑上时，执行会话能拿到附件（复制过去、路径换成那边的）。
// 用法（在仓库根目录）：node relay/test/e2e-images.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-img-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FULL = ['upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'evidence', 'claim', 'secretary'];

/** 假电脑：收上传（存在内存里，回一个“电脑上的路径”）、按路径读文件 */
async function fakeAgent(id, name, dir, features, projects, files = new Map()) {
  const msgs = [];
  const replies = new Map();
  const uploads = new Map();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  ws.binaryType = 'arraybuffer';
  const reply = (m) => ws.send(JSON.stringify(m));
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') {
      const buf = Buffer.from(e.data);
      const len = buf.readUInt32BE(0);
      const h = JSON.parse(buf.subarray(4, 4 + len).toString());
      const body = buf.subarray(4 + len);
      const u = uploads.get(h.reqId) ?? { parts: [] };
      uploads.set(h.reqId, u);
      u.parts.push(body);
      if (h.final) {
        const p = `${dir}/uploads/2026-12-06/${h.name}`;
        files.set(p, Buffer.concat(u.parts));
        const isVideo = /\.mp4$/.test(h.name);
        const frames = isVideo ? [1, 2].map((i) => `${dir}/uploads/2026-12-06/${h.name}-frames/frame-0${i}.jpg`) : undefined;
        frames?.forEach((f, i) => files.set(f, Buffer.concat([JPEG_HEAD, Buffer.from(`frame${i + 1}-of-${name}`)])));
        msgs.push({ t: 'uploaded', name: h.name, path: p });
        reply({ t: 'reply', reqId: h.reqId, ok: true, data: { path: p, kind: isVideo ? 'video' : /\.(png|jpe?g)$/.test(h.name) ? 'image' : 'other', ...(frames ? { frames, duration: 3 } : {}) } });
      }
      return;
    }
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    if (m.t === 'read_file') {
      const f = files.get(m.path);
      if (!f) return reply({ t: 'reply', reqId: m.reqId, ok: false, error: `文件不存在：${m.path}` });
      const body = f.subarray(m.start, m.start + m.length);
      const header = Buffer.from(JSON.stringify({ reqId: m.reqId, size: f.length, start: m.start, mime: 'image/jpeg' }));
      const len = Buffer.alloc(4);
      len.writeUInt32BE(header.length);
      return ws.send(Buffer.concat([len, header, body]));
    }
    if (m.reqId && m.t !== 'sup_run') reply({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise((r) => (ws.onopen = r));
  reply({ t: 'hello', machine: { id, name }, projects, running: [], features });
  let rq = 0;
  return {
    ws, msgs, files,
    call: (roundId, tool, args) => new Promise((r) => { const reqId = `${id}${++rq}`; replies.set(reqId, r); reply({ t: 'sup_call', reqId, roundId, tool, args }); }),
    done: (roundId) => reply({ t: 'sup_done', roundId, ok: true, text: '' }),
    waitFor: async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`${name} 等不到 ${what}\n${log.slice(-2000)}`); },
  };
}

const chatProj = { id: 'chat', name: '普通对话', path: '/desk/chat', isGit: false, chat: true };
const desk = await fakeAgent('desk', '台式机', 'D:/rc/agent/.local', [...FULL, 'sup_images'], [chatProj, { id: 'p1', name: 'deskproj', path: 'D:/code/x', isGit: true }]);
const mac = await fakeAgent('mac', 'MacBook', '/Users/me/rc/agent/.local', ['upload', 'projects', 'report_status', 'worktree', 'files'], [{ ...chatProj, path: '/mac/chat' }, { id: 'p2', name: 'macproj', path: '/Users/me/code/y', isGit: true }]);

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const upload = async (project, name, bytes) => {
  const r = await fetch(`http://127.0.0.1:${port}/api/upload?project=${encodeURIComponent(project)}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/octet-stream' }, body: bytes });
  return { status: r.status, ...(await r.json()) };
};
const att = (lines) => `\n\n📎 附件：\n${lines.join('\n')}`;
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-screenshot-bytes')]);

try {
  // ---------- 1. 秘书聊天里发图片：秘书这一轮直接带上图片 ----------
  const up = await upload('desk/chat', 'shot.png', PNG);
  check(up.status === 200 && up.path?.startsWith('D:/rc'), '图片上传到台式机', JSON.stringify(up));
  csend({ t: 'sup_send', text: `帮我看看这个报错，修一下${att([`- 图片 \`${up.path}\``])}` });
  let sec = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 用户轮');
  check(sec.images?.length === 1 && Buffer.from(sec.images[0].data, 'base64').equals(PNG) && sec.images[0].mediaType === 'image/png' && sec.images[0].path === up.path, 'Awen 这一轮带着图片内容', JSON.stringify(sec.images?.map((x) => x.path)));

  // ---------- 2. 秘书把事项开在 MacBook 上：附件复制过去、路径换成那边的 ----------
  const ct = await desk.call(sec.roundId, 'create_task', { title: '修报错', text: `修截图里的报错${att([`- 图片 \`${up.path}\``])}`, project: 'macproj', machine: 'MacBook' });
  check(ct.ok, 'create_task 到 MacBook', ct.error);
  const T = ct.data?.taskId;
  desk.done(sec.roundId);
  const copied = await mac.waitFor((m) => m.t === 'uploaded', 'MacBook 收到附件');
  check(mac.files.get(copied.path)?.equals(PNG), 'MacBook 收到的附件内容一样');
  const run = await mac.waitFor((m) => m.t === 'run', '执行会话开始');
  const W = run.sessionId;
  check(run.text.includes(copied.path) && !run.text.includes(up.path), '执行会话收到的路径换成了 MacBook 上的', run.text);
  const idle = () => { mac.ws.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } })); mac.ws.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } })); };
  idle();
  await sleep(300);

  /** 你在秘书聊天里说一句，秘书原样转给事项（转过去的是你的原话，附件跟着走） */
  const relayVia = async (text) => {
    csend({ t: 'sup_send', text });
    const r = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', `秘书轮（${text.slice(0, 10)}）`);
    const rt = await desk.call(r.roundId, 'relay_to_task', { taskId: T, text });
    desk.done(r.roundId);
    return [r, rt];
  };

  // ---------- 3. 再转同一个附件：不重复复制 ----------
  await relayVia(`再看一眼${att([`- 图片 \`${up.path}\``])}`);
  const run2 = await mac.waitFor((m) => m.t === 'run' && m.sessionId === W, '执行会话第二轮');
  check(run2.text.includes(copied.path), '还是换成 MacBook 上那份', run2.text);
  check(!mac.msgs.some((m) => m.t === 'uploaded'), '复制过的不再复制');
  idle();
  await sleep(300);

  // ---------- 4. 秘书 relay_to_task：秘书这一轮带着新图片；转过去的附件复制到 MacBook ----------
  // 扩展名是 .png、内容其实是 JPEG（有的手机这样存）：按内容报格式
  const J2 = Buffer.concat([JPEG_HEAD, Buffer.from('jpeg-two')]);
  const up2 = await upload('desk/chat', 'second.png', J2);
  csend({ t: 'sup_send', text: `把这张图也告诉修报错那件事${att([`- 图片 \`${up2.path}\``])}` });
  sec = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 第二轮');
  check(sec.images?.length === 1 && sec.images[0].path === up2.path, 'Awen 第二轮只带这一轮的新图片');
  check(sec.images?.[0]?.mediaType === 'image/jpeg', '格式按文件内容认（.png 里其实是 JPEG）', sec.images?.[0]?.mediaType);
  const rt = await desk.call(sec.roundId, 'relay_to_task', { taskId: T, text: `用户又发了一张图，看看${att([`- 图片 \`${up2.path}\``])}` });
  check(rt.ok, 'relay_to_task', rt.error);
  desk.done(sec.roundId);
  const copied2 = await mac.waitFor((m) => m.t === 'uploaded' && m.name === 'second.png', 'MacBook 收到第二张图');
  check(mac.files.get(copied2.path)?.equals(J2), '第二张图复制到 MacBook');
  const run3 = await mac.waitFor((m) => m.t === 'run' && m.sessionId === W, '执行会话第三轮');
  check(run3.text.includes(copied2.path) && !run3.text.includes(up2.path), '转过去的话里路径换成了 MacBook 上的', run3.text);
  idle();
  await sleep(300);

  // ---------- 5. 转视频：视频带过去，关键帧路径换成那边新截的 ----------
  const vid = await upload('desk/chat', 'clip.mp4', Buffer.from('video-bytes'));
  check(vid.frames?.length === 2, '视频上传带关键帧');
  await relayVia(`看视频 ${vid.path}，关键帧 ${vid.frames[0]}`);
  // 关键帧先复制（小，复制得快），视频随后
  const vcopy = await mac.waitFor((m) => m.t === 'uploaded' && m.name === 'clip.mp4', 'MacBook 收到视频');
  check(vcopy.path.startsWith('/Users/me') && mac.files.get(vcopy.path)?.toString() === 'video-bytes', '视频复制到 MacBook');
  const fcopy = await mac.waitFor((m) => m.t === 'uploaded' && m.name === 'frame-01.jpg', 'MacBook 收到关键帧');
  const vrun = await mac.waitFor((m) => m.t === 'run' && m.sessionId === W && m.text.includes('看视频'), '执行会话收到视频消息');
  check(vrun.text.includes(`看视频 ${vcopy.path}，`) && vrun.text.includes(`关键帧 ${fcopy.path}`) && !vrun.text.includes('D:/rc'), '视频和关键帧路径都换成了 MacBook 上的', vrun.text);
  idle();
  await sleep(300);

  // ---------- 6. 不是上传过的路径不会去读 ----------
  csend({ t: 'sup_send', text: `看这个${att(['- 图片 `D:/secret/passwords.png`'])}` });
  sec = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书轮（没登记的路径）');
  check(!sec.images && sec.imageNotes?.some((n) => n.includes('passwords.png')), '没登记的路径不读，只说明', JSON.stringify(sec.imageNotes));
  check(!desk.msgs.some((m) => m.t === 'read_file' && m.path.includes('secret')), '没有去电脑上读它');
  desk.done(sec.roundId);

  // ---------- 7. 旧版电脑端（没有 sup_images）：秘书轮不带图片，照常跑 ----------
  desk.ws.close();
  await sleep(300);
  const old = await fakeAgent('desk', '台式机', 'D:/rc/agent/.local', FULL, [chatProj, { id: 'p1', name: 'deskproj', path: 'D:/code/x', isGit: true }], desk.files);
  await sleep(300);
  csend({ t: 'sup_send', text: `再看${att([`- 图片 \`${up.path}\``])}` });
  const osec = await old.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '旧版电脑端的秘书轮');
  check(!('images' in osec) && !('imageNotes' in osec) && osec.prompt.includes(up.path), '旧版电脑端不带图片，路径照旧在输入里');
  old.done(osec.roundId);

  // ---------- 8. relay 重启后登记还在 ----------
  relay.kill();
  await sleep(500);
  const idx = JSON.parse(fs.readFileSync(path.join(data, 'uploads', 'index.json'), 'utf8'));
  check(idx.some((r) => r.path === up.path && r.blob && Object.values(r.copies ?? {}).includes(copied.path)), '登记（含副本、复制记录）保存到磁盘', JSON.stringify(idx.find((r) => r.path === up.path)));
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
