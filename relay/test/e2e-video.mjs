// 端到端：真 relay + 几台假电脑 + 假网页（不跑模型）。视频时间线：秘书 / 负责 AI 拿到时间线和 ★ 帧（带时间），
// 派给另一台电脑的工人时时间线和所有帧整组复制过去；旧版电脑端（没有 video_timeline）照旧。
// 用法（在仓库根目录）：node relay/test/e2e-video.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-vid-'));
const env = { ...process.env, UPLOAD_REPLY_MS: '3000', UPLOAD_RECONNECT_MS: '1500', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FULL = ['upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'evidence', 'claim', 'lead', 'secretary', 'help', 'sup_images'];
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const NFRAMES = 50;
const fname = (k, t) => `f${String(k).padStart(3, '0')}-00m${t.toFixed(1).padStart(4, '0')}s.jpg`;

/** 假电脑：收上传（视频按 video:'timeline' 做假时间线；group / raw 放进同组文件夹不分析）、按路径读文件 */
async function fakeAgent(id, name, dir, features, projects, files = new Map()) {
  const msgs = [];
  const replies = new Map();
  const ups = new Map();
  let ws;
  /** 上传怎么回：按文件名定（测试断线补发、晚到、不回） */
  const behave = new Map();
  const reply = (m) => ws.send(JSON.stringify(m));
  const timelineOn = features.includes('video_timeline');
  const onmessage = (e) => {
    if (typeof e.data !== 'string') {
      const buf = Buffer.from(e.data);
      const len = buf.readUInt32BE(0);
      const h = JSON.parse(buf.subarray(4, 4 + len).toString());
      const u = ups.get(h.reqId) ?? { parts: [] };
      ups.set(h.reqId, u);
      u.parts.push(buf.subarray(4 + len));
      if (!h.final) return;
      const day = `${dir}/uploads/2026-12-06`;
      const p = timelineOn && h.group ? `${day}/${h.group}/${h.name}` : `${day}/${h.name}`;
      files.set(p, Buffer.concat(u.parts));
      msgs.push({ t: 'uploaded', name: h.name, path: p, h });
      const isVideo = /\.mp4$/.test(h.name);
      const kind = isVideo ? 'video' : /\.(png|jpe?g)$/.test(h.name) ? 'image' : 'other';
      let extra = {};
      if (isVideo && !(timelineOn && h.raw)) {
        const fdir = `${day}/${h.name.replace(/\.mp4$/, '')}-frames`;
        if (timelineOn && h.video === 'timeline') {
          const frames = Array.from({ length: NFRAMES }, (_, k) => `${fdir}/${fname(k + 1, k * 0.5)}`);
          frames.forEach((f, k) => files.set(f, Buffer.concat([JPEG_HEAD, Buffer.from(`frame${k + 1}-of-${name}`)])));
          const timeline = `${fdir}/时间线.md`;
          files.set(timeline, Buffer.from(`# 视频时间线：${h.name}\n\n- 00:01.0–00:03.0 🗣 这里卡住了\n- 00:02.0 ★帧 \`${fname(5, 2)}\`（闪动）\n`));
          extra = { frames, modelFrames: frames.slice(0, 40), timeline, duration: 25, transcript: 'done' };
        } else {
          const frames = [1, 2].map((i) => `${fdir}/frame-0${i}.jpg`);
          frames.forEach((f, i) => files.set(f, Buffer.concat([JPEG_HEAD, Buffer.from(`old${i + 1}-of-${name}`)])));
          extra = { frames, duration: 3 };
        }
      }
      const res = { t: 'reply', reqId: h.reqId, ok: true, data: { path: p, kind, ...extra } };
      const how = behave.get(h.name);
      if (how === 'drop') {
        // 分析时断线：回复先存着，重连、hello 之后补发（和真电脑端的 outbox 一样）
        ws.close();
        setTimeout(async () => { await open(); reply(res); }, 500);
      } else if (how === 'late') setTimeout(() => reply(res), 4000);
      else if (how === 'gone') ws.close();
      else if (how === 'hold') msgs.push({ t: 'held', name: h.name, res });
      else reply(res);
      return;
    }
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    if (m.t === 'read_file') {
      const f = files.get(m.path);
      if (!f) return reply({ t: 'reply', reqId: m.reqId, ok: false, error: `文件不存在：${m.path}` });
      const body = f.subarray(m.start, m.start + m.length);
      const header = Buffer.from(JSON.stringify({ reqId: m.reqId, size: f.length, start: m.start, mime: 'application/octet-stream' }));
      const len = Buffer.alloc(4);
      len.writeUInt32BE(header.length);
      return ws.send(Buffer.concat([len, header, body]));
    }
    if (m.reqId && m.t !== 'sup_run') reply({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  const open = async () => {
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
    ws.binaryType = 'arraybuffer';
    ws.onmessage = onmessage;
    await new Promise((r) => (ws.onopen = r));
    reply({ t: 'hello', machine: { id, name }, projects, running: [], features });
  };
  await open();
  let rq = 0;
  return {
    get ws() { return ws; }, msgs, files, behave, open, reply,
    call: (roundId, tool, args) => new Promise((r) => { const reqId = `${id}${++rq}`; replies.set(reqId, r); reply({ t: 'sup_call', reqId, roundId, tool, args }); }),
    done: (roundId) => reply({ t: 'sup_done', roundId, ok: true, text: '' }),
    waitFor: async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`${name} 等不到 ${what}\n${log.slice(-2000)}`); },
  };
}

const chatProj = { id: 'chat', name: '普通对话', path: '/desk/chat', isGit: false, chat: true };
const desk = await fakeAgent('desk', '台式机', 'D:/rc/agent/.local', [...FULL, 'video_timeline'], [chatProj, { id: 'p1', name: 'deskproj', path: 'D:/code/x', isGit: true }]);
const mac = await fakeAgent('mac', 'MacBook', '/Users/me/rc/agent/.local', ['upload', 'projects', 'report_status', 'worktree', 'files', 'video_timeline'], [{ ...chatProj, path: '/mac/chat' }, { id: 'p2', name: 'macproj', path: '/Users/me/code/y', isGit: true }]);
const oldpc = await fakeAgent('oldpc', '旧笔记本', 'C:/old/agent/.local', ['upload', 'projects', 'report_status', 'worktree', 'files'], [{ ...chatProj, path: '/old/chat' }, { id: 'p3', name: 'oldproj', path: 'C:/code/z', isGit: true }]);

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
// 和网页 app.js / shared/attachments.ts 的 videoLine 一样
const vline = (r) => `- 视频 \`${r.path}\`（时长 ${r.duration} 秒；时间线：\`${r.timeline}\`；${r.frames.length} 张帧；旁白已转文字）`;

try {
  // ---------- 1. 上传视频：relay 要求做时间线，返回时间线、所有帧、★ 帧 ----------
  const vid = await upload('desk/chat', 'clip.mp4', Buffer.from('video-bytes'));
  const upMsg = await desk.waitFor((m) => m.t === 'uploaded' && m.name === 'clip.mp4', '台式机收到视频');
  check(upMsg.h.video === 'timeline', '上传时要求做时间线', JSON.stringify(upMsg.h));
  check(vid.status === 200 && vid.timeline?.endsWith('时间线.md') && vid.frames?.length === NFRAMES && vid.modelFrames?.length === 40, '上传结果带时间线和帧', JSON.stringify(vid).slice(0, 300));
  // relay 在后台把帧先取过去存着
  await sleep(1500);
  const reads = desk.msgs.filter((m) => m.t === 'read_file' && /f\d{3}-/.test(m.path)).length;
  check(reads === NFRAMES, `relay 后台预取了所有帧（${reads} 张）`);

  // ---------- 2. 事项聊天里发视频：负责 AI 拿到时间线和 40 张带时间的帧 ----------
  const up = await upload('desk/chat', 'shot.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png')]));
  const ct = await (async () => {
    csend({ t: 'sup_send', text: '开个事项：看视频里的问题' });
    const sec = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮');
    const r = await desk.call(sec.roundId, 'create_task', { title: '视频问题', text: '用户要发视频' });
    desk.done(sec.roundId);
    return r;
  })();
  check(ct.ok, 'create_task', ct.error);
  const T = ct.data?.taskId;
  let lead = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T, '负责 AI 第一轮');
  desk.done(lead.roundId);
  desk.msgs.length = 0;
  csend({ t: 'lead_send', taskId: T, text: `看这个视频和截图${att([vline(vid), `- 图片 \`${up.path}\``])}` });
  lead = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T && m.trigger === 'user', '负责 AI 用户轮（视频）');
  check(lead.videos?.length === 1 && lead.videos[0].path === vid.path && lead.videos[0].timeline.includes('🗣 这里卡住了'), '负责 AI 拿到时间线内容', JSON.stringify(lead.videos));
  const frameImgs = (lead.images ?? []).filter((x) => x.label);
  check(lead.images?.length === 41 && frameImgs.length === 40, '截图 + 40 张 ★ 帧', `${lead.images?.length} / ${frameImgs.length}`);
  check(frameImgs[2]?.label.includes('视频 `clip.mp4` · 00:01.0') && Buffer.from(frameImgs[2].data, 'base64').subarray(4).toString() === 'frame3-of-台式机', '帧标着视频名和时间、内容对', frameImgs[2]?.label);
  check(!desk.msgs.some((m) => m.t === 'read_file' && /f\d{3}-/.test(m.path)), '帧用 relay 预取的副本，不再找电脑要');
  check(lead.prompt.includes(vid.timeline), '负责 AI 的输入里有时间线路径（派工人时用）');

  // ---------- 3. 派给 MacBook 上的工人：时间线和所有帧整组复制，路径换成那边的 ----------
  const cw = await desk.call(lead.roundId, 'create_worker', { project: 'macproj', machine: 'MacBook', text: `看视频修问题${att([vline(vid)])}` });
  check(cw.ok, 'create_worker 到 MacBook', cw.error);
  const W = cw.data?.sessionId;
  const run = await mac.waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始', 15000);
  const got = mac.msgs.filter((m) => m.t === 'uploaded');
  check(got.length === NFRAMES + 2 && got.every((m) => m.h.group === 'clip-frames' && m.h.raw === true), `MacBook 收到时间线 + ${NFRAMES} 张帧 + 视频，放同一个文件夹、不再分析`, `${got.length} ${JSON.stringify(got[0]?.h)}`);
  const tcopy = got.find((m) => m.name === '时间线.md');
  const vcopy = got.find((m) => m.name === 'clip.mp4');
  check(tcopy?.path === '/Users/me/rc/agent/.local/uploads/2026-12-06/clip-frames/时间线.md' && mac.files.get(tcopy.path)?.toString().includes('这里卡住了'), '时间线复制过去，内容一样');
  check(mac.files.has('/Users/me/rc/agent/.local/uploads/2026-12-06/clip-frames/f005-00m02.0s.jpg'), '帧文件名不变，和时间线在同一个文件夹');
  check(run.text.includes(tcopy.path) && run.text.includes(vcopy.path) && !run.text.includes('D:/rc') && !run.text.includes('系统说明'), '工人收到的路径都换成 MacBook 上的', run.text);
  desk.done(lead.roundId);

  // ---------- 4. 派给旧版电脑：照旧复制视频（那边自己截关键帧），时间线说明带不过去 ----------
  lead = await (async () => {
    csend({ t: 'lead_send', taskId: T, text: `也让旧笔记本看看${att([vline(vid)])}` });
    return desk.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T && m.trigger === 'user', '负责 AI 用户轮（旧电脑）');
  })();
  const cw2 = await desk.call(lead.roundId, 'create_worker', { project: 'oldproj', machine: '旧笔记本', text: `看视频${att([vline(vid)])}` });
  check(cw2.ok, 'create_worker 到旧笔记本', cw2.error);
  const run2 = await oldpc.waitFor((m) => m.t === 'run' && m.sessionId === cw2.data?.sessionId, '旧电脑工人开始', 15000);
  const oldGot = oldpc.msgs.filter((m) => m.t === 'uploaded');
  check(oldGot.length === 1 && oldGot[0].name === 'clip.mp4' && !oldGot[0].h.group, '旧电脑只收到视频（照旧方式）', JSON.stringify(oldGot.map((m) => m.name)));
  check(run2.text.includes(oldGot[0]?.path) && run2.text.includes('旧版本，收不了视频时间线'), '工人那边有说明', run2.text);
  desk.done(lead.roundId);

  // ---------- 4b. 上传可靠性：断线补发、手机断了查进度、晚到的结果、电脑一直不回来 ----------
  const H = { authorization: `Bearer ${login.token}`, 'content-type': 'application/octet-stream' };
  const post = (name, uid, signal) => fetch(`http://127.0.0.1:${port}/api/upload?project=desk%2Fchat&name=${name}&uid=${uid}`, { method: 'POST', headers: H, body: Buffer.from(`bytes-of-${name}`), signal });
  const status = async (uid) => { const r = await fetch(`http://127.0.0.1:${port}/api/upload/status?uid=${uid}`, { headers: H }); return { code: r.status, ...(await r.json()) }; };
  check((await status('nosuchupload1')).code === 404, '没有这次上传：查进度 404');

  desk.behave.set('drop.mp4', 'drop');
  const t0 = Date.now();
  const dr = await post('drop.mp4', 'uid-drop-0001');
  const drj = await dr.json();
  check(dr.status === 200 && drj.timeline && Date.now() - t0 < 3000, `分析时电脑断线：重连补发后马上拿到结果（${Date.now() - t0} ms）`, JSON.stringify(drj).slice(0, 200));
  check((await status('uid-drop-0001')).state === 'done', '查进度：done');

  desk.behave.set('hold.mp4', 'hold');
  const ac = new AbortController();
  const hp = post('hold.mp4', 'uid-hold-0001', ac.signal).catch(() => 'aborted');
  const held = await desk.waitFor((m) => m.t === 'held' && m.name === 'hold.mp4', '电脑收到 hold.mp4');
  ac.abort();
  check((await hp) === 'aborted', '手机那边请求断了');
  const s1 = await status('uid-hold-0001');
  check(s1.state === 'analyzing' && s1.machineOnline === true && s1.analyzingMs >= 0, '查进度：还在分析、电脑在线', JSON.stringify(s1));
  desk.reply(held.res);
  await sleep(200);
  const s2 = await status('uid-hold-0001');
  check(s2.state === 'done' && s2.result?.timeline, '请求断了以后电脑的结果照样记下，查进度拿到', JSON.stringify(s2).slice(0, 200));
  const before = desk.msgs.filter((m) => m.t === 'uploaded').length;
  const again = await post('hold.mp4', 'uid-hold-0001');
  const againJ = await again.json();
  check(again.status === 200 && againJ.path === s2.result.path && desk.msgs.filter((m) => m.t === 'uploaded').length === before, '同一个 uid 重传：直接给结果，不再传给电脑');

  desk.behave.set('late.mp4', 'late');
  const lr = await post('late.mp4', 'uid-late-0001');
  check(lr.status === 502 && /超时/.test((await lr.json()).error), '电脑 3 秒没回：请求超时');
  await sleep(1500);
  const s3 = await status('uid-late-0001');
  check(s3.state === 'done' && s3.result?.timeline, '超时以后晚到的结果也记下，查进度拿到', JSON.stringify(s3).slice(0, 200));

  desk.behave.set('gone.mp4', 'gone');
  const t1 = Date.now();
  const gr = await post('gone.mp4', 'uid-gone-0001');
  const grj = await gr.json();
  check(gr.status === 502 && /断开/.test(grj.error) && Date.now() - t1 < 3500, `电脑断线一直没回来：等 1.5 秒后失败（${Date.now() - t1} ms）`, JSON.stringify(grj));
  check((await status('uid-gone-0001')).state === 'error', '查进度：error');
  await desk.open();
  await sleep(300);
  // ---------- 5. 跑负责 AI 的电脑是旧版（有 sup_images、没有 video_timeline）：照旧每段视频看 3 张 ----------
  desk.ws.close();
  await sleep(300);
  const deskOld = await fakeAgent('desk', '台式机', 'D:/rc/agent/.local', FULL, [chatProj, { id: 'p1', name: 'deskproj', path: 'D:/code/x', isGit: true }], desk.files);
  await sleep(300);
  csend({ t: 'lead_send', taskId: T, text: `再看${att([vline(vid)])}` });
  lead = await deskOld.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T && m.trigger === 'user', '旧版负责 AI 轮');
  check(!lead.videos && lead.images?.length === 3 && lead.images.every((x) => vid.modelFrames.includes(x.path)), '旧版电脑端：不带时间线，照旧 3 张帧', JSON.stringify({ v: lead.videos, n: lead.images?.length }));
  deskOld.done(lead.roundId);

  // ---------- 6. relay 重启后登记还在 ----------
  relay.kill();
  await sleep(500);
  const idx = JSON.parse(fs.readFileSync(path.join(data, 'uploads', 'index.json'), 'utf8'));
  const rec = idx.find((r) => r.path === vid.path);
  check(rec?.timeline === vid.timeline && rec.frames?.length === NFRAMES && rec.modelFrames?.length === 40 && Object.values(rec.copies ?? {}).includes(vcopy.path), '视频登记（时间线、帧、复制记录）保存到磁盘', JSON.stringify(rec).slice(0, 300));
  const macVid = idx.find((r) => r.path === vcopy.path);
  check(macVid?.timeline === tcopy.path && macVid.frames?.length === NFRAMES, 'MacBook 上的视频副本也记着它的时间线和帧');
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
