// 端到端：真 relay + 两台假电脑 + 假网页（不跑模型）。工人（在 MacBook 上）交成品图片 / 视频 →
// 事项聊天出卡片、负责 AI（在台式机上）这一轮看得到、签名链接能看能拖、电脑关机后看 relay 的副本、重复的不再显示、
// 负责 AI 把成品转给台式机上的工人时文件会复制过去（和“秘书能完整看视频”的附件机制兼容）。
// 用法（在仓库根目录）：node relay/test/e2e-deliver.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-dl-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', DELIVER_RETRY_MS: '200' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FULL = ['upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'evidence', 'claim', 'lead', 'secretary', 'help', 'sup_images', 'video_timeline'];
const MIME = { jpg: 'image/jpeg', png: 'image/png', mp4: 'video/mp4', md: 'text/markdown' };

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
      const u = uploads.get(h.reqId) ?? { parts: [] };
      uploads.set(h.reqId, u);
      u.parts.push(buf.subarray(4 + len));
      if (h.final) {
        const p = `${dir}/uploads/2026-12-06/${h.group ? `${h.group}/` : ''}${h.name}`;
        files.set(p, Buffer.concat(u.parts));
        msgs.push({ t: 'uploaded', name: h.name, path: p });
        reply({ t: 'reply', reqId: h.reqId, ok: true, data: { path: p, kind: /\.mp4$/.test(h.name) ? 'video' : /\.(png|jpe?g)$/.test(h.name) ? 'image' : 'other' } });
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
      const header = Buffer.from(JSON.stringify({ reqId: m.reqId, size: f.length, start: m.start, mime: MIME[m.path.split('.').pop()] }));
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
    event: (sessionId, event) => reply({ t: 'event', sessionId, event }),
    call: (roundId, tool, args) => new Promise((r) => { const reqId = `${id}${++rq}`; replies.set(reqId, r); reply({ t: 'sup_call', reqId, roundId, tool, args }); }),
    done: (roundId) => reply({ t: 'sup_done', roundId, ok: true, text: '' }),
    waitFor: async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`${name} 等不到 ${what}\n${log.slice(-2000)}`); },
  };
}

const chatProj = { id: 'chat', name: '普通对话', path: '/desk/chat', isGit: false, chat: true };
const desk = await fakeAgent('desk', '台式机', 'D:/rc/agent/.local', FULL, [chatProj, { id: 'p1', name: 'deskproj', path: 'D:/code/x', isGit: true }]);
const macProjects = [{ ...chatProj, path: '/mac/chat' }, { id: 'p2', name: 'game', path: '/Users/me/code/game', isGit: true }];
const mac = await fakeAgent('mac', 'MacBook', '/Users/me/rc/agent/.local', [...FULL.filter((f) => f !== 'supervisor' && f !== 'lead' && f !== 'secretary'), 'deliver'], macProjects);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const cwait = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = cmsgs.find(pred); if (m) { cmsgs.splice(cmsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`网页等不到 ${what}\n${log.slice(-2000)}`); };
const api = async (p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const get = (u, headers = {}) => fetch(`http://127.0.0.1:${port}${u}`, { headers });

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('umbrella-swordsman-preview')]);
const SNAP = '/Users/me/rc/agent/.local/deliverables/2026-12-06/w1-aaaaaaaaaaaa';
const VSNAP = '/Users/me/rc/agent/.local/deliverables/2026-12-06/w1-bbbbbbbbbbbb';
const FR = `${VSNAP}/video-frames`;
const MP4 = Buffer.concat([Buffer.from('....ftypisom'), Buffer.alloc(3000, 7)]);
mac.files.set(`${SNAP}/image.jpg`, JPEG);
mac.files.set(`${VSNAP}/poster.jpg`, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('poster')]));
mac.files.set(`${VSNAP}/video.webm`, Buffer.from('webm-original'));
mac.files.set(`${FR}/f001-00m00.5s.jpg`, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('frame1')]));
mac.files.set(`${FR}/f002-00m02.0s.jpg`, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('frame2')]));
mac.files.set(`${FR}/时间线.md`, Buffer.from('# 时间线\n- 00:00.5 开始'));
const H1 = '1'.repeat(64), H2 = '2'.repeat(64);
const imgItem = { kind: 'image', name: 'out/umbrella.png', caption: '撑伞刀客预览', hash: H1, size: 9000, path: `${SNAP}/image.jpg` };
const vidItem = {
  kind: 'video', name: 'out/attack.webm', caption: '攻击动作录屏', hash: H2, size: 50000, path: `${VSNAP}/video.webm`, poster: `${VSNAP}/poster.jpg`, play: `${VSNAP}/play.mp4`,
  duration: 3, width: 640, height: 360, frames: [`${FR}/f001-00m00.5s.jpg`, `${FR}/f002-00m02.0s.jpg`], modelFrames: [`${FR}/f001-00m00.5s.jpg`, `${FR}/f002-00m02.0s.jpg`], timeline: `${FR}/时间线.md`, transcript: 'no_audio',
};

try {
  // ---------- 准备：秘书开事项，负责 AI 派工人到 MacBook ----------
  csend({ t: 'sup_send', text: '再做一个新怪物：撑伞刀客' });
  const sec = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮');
  const ct = await desk.call(sec.roundId, 'create_task', { title: '再做一个新怪物', text: '撑伞刀客' });
  const T = ct.data?.taskId;
  desk.done(sec.roundId);
  let lead = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T, '负责 AI 第一轮');
  const cw = await desk.call(lead.roundId, 'create_worker', { project: 'game', machine: 'MacBook', text: '做撑伞刀客，做完交预览' });
  check(cw.ok, '负责 AI 在 MacBook 上开工人', cw.error);
  const W = cw.data?.sessionId;
  desk.done(lead.roundId);
  await mac.waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  const leadId = (await cwait((m) => m.t === 'tasks' && m.tasks.some((t) => t.id === T && t.leadId), '事项列表')).tasks.find((t) => t.id === T).leadId;

  // ---------- 1. 工人交成品：事项聊天出卡片（只有 id，不带电脑上的路径） ----------
  cmsgs.length = 0;
  mac.event(W, { kind: 'status', state: 'running' });
  mac.event(W, { kind: 'deliver', items: [imgItem, vidItem, { kind: 'image', path: 'relative/x.png' }] });
  mac.event(W, { kind: 'report', status: 'done', text: '撑伞刀客做好了' });
  const card = await cwait((m) => m.t === 'events' && m.sessionId === leadId && m.events.some((e) => e.kind === 'deliver'), '事项聊天的成品卡片');
  const ce = card.events.find((e) => e.kind === 'deliver');
  check(ce.items.length === 2 && ce.items.every((x) => x.id && !x.path && !x.poster && !x.play), '卡片两件，只有 id（相对路径那件不收）', JSON.stringify(ce.items));
  check(ce.from === W && ce.items[0].caption === '撑伞刀客预览' && ce.items[1].duration === 3 && ce.items[1].width === 640, '卡片带工人、说明、视频时长和大小');
  const we = await cwait((m) => m.t === 'events' && m.sessionId === W && m.events.some((e) => e.kind === 'deliver'), '工人会话里的成品');
  check(we.events.find((e) => e.kind === 'deliver').items.every((x) => x.id && !x.path), '工人会话里也只存 id');
  const [imgId, vidId] = ce.items.map((x) => x.id);

  // ---------- 2. 工人这一轮结束：负责 AI 这一轮看得到图片和视频的帧、时间线 ----------
  mac.event(W, { kind: 'status', state: 'idle' });
  lead = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T && m.trigger === 'worker', '负责 AI 工人结果轮', 8000);
  const imgs = lead.images ?? [];
  check(imgs.some((x) => Buffer.from(x.data, 'base64').equals(JPEG)), '负责 AI（在台式机）看到了 MacBook 上工人交的图片', JSON.stringify(imgs.map((x) => x.path)) + JSON.stringify(lead.imageNotes));
  check(imgs.filter((x) => x.path.startsWith(FR)).length === 2 && imgs.some((x) => /00:02\.0/.test(x.label ?? '')), '视频的帧带时间给负责 AI 看', JSON.stringify(imgs.map((x) => x.label)));
  check(lead.videos?.[0]?.timeline.includes('时间线'), '视频时间线也带上了');
  check(/交了成品（已自动显示在事项聊天里/.test(lead.prompt) && lead.prompt.includes('撑伞刀客预览'), '负责 AI 的输入里写着工人交了成品');
  // 负责 AI 把成品转给台式机上的工人：文件复制过去（已登记成附件）
  const atts = lead.prompt.match(/- 图片 `[^`]+image\.jpg`/)?.[0];
  check(!!atts, '负责 AI 的输入里有成品的附件行');
  const cw2 = await desk.call(lead.roundId, 'create_worker', { project: 'deskproj', text: `照这个图改配色\n\n📎 附件：\n${atts}` });
  const copied = await desk.waitFor((m) => m.t === 'uploaded' && m.name === 'image.jpg', '台式机收到成品图');
  check(desk.files.get(copied.path)?.equals(JPEG), '转给别的电脑上的工人：成品图复制过去了');
  const run2 = await desk.waitFor((m) => m.t === 'run' && m.sessionId === cw2.data?.sessionId, '台式机工人开始');
  check(run2.text.includes(copied.path) && !run2.text.includes(SNAP), '工人收到的路径换成了台式机上的');
  desk.done(lead.roundId);
  // 下一轮不再重复带同样的成品
  csend({ t: 'lead_send', taskId: T, text: '好的' });
  lead = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T && m.trigger === 'user', '负责 AI 用户轮');
  check(!(lead.images ?? []).some((x) => x.path.startsWith(SNAP) || x.path.startsWith(FR)), '看过的成品下一轮不再带');
  desk.done(lead.roundId);

  // ---------- 3. 签名链接 ----------
  const signed = await api('/api/media/sign', { ids: [imgId, vidId, 'nope'] });
  const U = signed.urls;
  check(U?.[imgId]?.file && U?.[vidId]?.poster && !U.nope, '要到看图链接（不认识的 id 不给）', JSON.stringify(signed));
  check(!U[imgId].file.includes(login.token), '链接里没有登录令牌');
  let r = await get(U[imgId].file);
  check(r.status === 200 && Buffer.from(await r.arrayBuffer()).equals(JPEG) && r.headers.get('content-type') === 'image/jpeg', '能看图片');
  r = await get(U[imgId].file.replace(/s=(\d+)\./, (m0, e) => `s=${Number(e) + 1000}.`));
  check(r.status === 403, '改了过期时间不行');
  r = await get(U[imgId].file.replace('v=file', 'v=poster'));
  check(r.status === 403, '换变体不行');
  r = await get(`/api/media/${vidId}?v=file&s=${U[imgId].file.split('s=')[1]}`);
  check(r.status === 403, '拿别的文件的签名不行');
  r = await get(`/api/media/${imgId}?v=file`);
  check(r.status === 403, '没签名不行');
  r = await fetch(`http://127.0.0.1:${port}/api/media/sign`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"ids":[]}' });
  check(r.status === 401, '要链接必须登录');
  r = await get(U[vidId].poster);
  check(r.status === 200 && (await r.text()).includes('poster'), '视频封面');

  // ---------- 4. 视频：电脑还在压缩 → 202；压好了能拖进度条；relay 取到副本 ----------
  r = await get(U[vidId].file, { range: 'bytes=0-0' });
  check(r.status === 202 && (await r.json()).preparing === 0, '压缩版还没好：网页显示正在处理');
  mac.files.set(`${VSNAP}/play.mp4`, MP4);
  r = await get(U[vidId].file, { range: 'bytes=100-199' });
  check(r.status === 206 && r.headers.get('content-range') === `bytes 100-199/${MP4.length}` && Buffer.from(await r.arrayBuffer()).equals(MP4.subarray(100, 200)), '压好后能拖进度条（Range）');
  for (let i = 0; i < 40; i++) { if (fs.existsSync(path.join(data, 'deliverables/files', `${vidId}-file`))) break; await sleep(100); }
  check(fs.readFileSync(path.join(data, 'deliverables/files', `${vidId}-file`)).equals(MP4), 'relay 存了视频压缩版');

  // ---------- 5. 电脑关机后照样能看（relay 的副本） ----------
  mac.ws.close();
  await sleep(300);
  r = await get(U[vidId].file, { range: 'bytes=0-9' });
  check(r.status === 206 && Buffer.from(await r.arrayBuffer()).equals(MP4.subarray(0, 10)), 'MacBook 关机后视频还能播');
  r = await get(U[imgId].file);
  check(r.status === 200 && Buffer.from(await r.arrayBuffer()).equals(JPEG), 'MacBook 关机后图片还能看');

  // ---------- 6. 重复交的不再显示；relay 重启后登记还在 ----------
  const mac2 = await fakeAgent('mac', 'MacBook', '/Users/me/rc/agent/.local', [...FULL, 'deliver'], macProjects, mac.files);
  await sleep(300);
  cmsgs.length = 0;
  mac2.event(W, { kind: 'status', state: 'running' });
  mac2.event(W, { kind: 'deliver', items: [imgItem] });
  const again = await cwait((m) => m.t === 'events' && m.sessionId === W && m.events.some((e) => e.kind === 'deliver'), '工人会话里的重复成品');
  check(again.events.find((e) => e.kind === 'deliver').items[0].id === imgId, '重复交的用原来那件');
  await sleep(300);
  check(!cmsgs.some((m) => m.t === 'events' && m.sessionId === leadId && m.events.some((e) => e.kind === 'deliver')), '事项聊天里不再出卡片');
  mac2.event(W, { kind: 'status', state: 'idle' });
  relay.kill();
  await sleep(500);
  const idx = JSON.parse(fs.readFileSync(path.join(data, 'deliverables', 'index.json'), 'utf8'));
  check(idx.length === 2 && idx.find((x) => x.id === imgId)?.blobs?.file && idx.find((x) => x.id === vidId)?.blobs?.poster, '登记和副本记录保存到磁盘', JSON.stringify(idx).slice(0, 300));
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
