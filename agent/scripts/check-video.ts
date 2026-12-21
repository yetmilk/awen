// 视频时间线端到端检查（不跑模型、不花钱）：真 relay + 用真 agent 上传 / 分析代码的两台“电脑”（台式机、MacBook，同一台机器上模拟）。
// 走一遍：网页上传视频 → 台式机挑帧、转文字 → 负责 AI 这一轮收到的时间线和帧（按 withImages 拼成模型输入）→ 派给 MacBook 上的工人，
// 时间线和帧整组复制过去。
// 用法（在 agent 目录下）：npx tsx scripts/check-video.ts 视频文件 [输出报告的目录]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import type { SupImage, SupVideo, UploadChunkHeader } from '../../shared/protocol';
import { videoLine } from '../../shared/attachments';
import { onUploadChunk, UPLOAD_DIR } from '../src/upload';
import { withImages } from '../src/supervisor';

const VIDEO = path.resolve(process.argv[2] ?? '');
const OUT = process.argv[3] ? path.resolve(process.argv[3]) : '';
if (!fs.existsSync(VIDEO)) throw new Error('用法：npx tsx scripts/check-video.ts 视频文件 [报告目录]');
const RELAY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../relay');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise<number>((r) => {
  const s = net.createServer();
  s.listen(0, () => {
    const p = (s.address() as net.AddressInfo).port;
    s.close(() => r(p));
  });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'check-video-'));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: RELAY,
  env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) {
  try {
    await fetch(`http://127.0.0.1:${port}/api/version`);
    break;
  } catch {
    await sleep(200);
  }
}

type Msg = Record<string, any>;
/** 一台“电脑”：上传用真的 onUploadChunk（真 ffmpeg / whisper），读文件读真文件 */
async function machine(id: string, name: string, projects: unknown[], features: string[]) {
  const msgs: Msg[] = [];
  const replies = new Map<string, (m: Msg) => void>();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  ws.on('message', async (raw, isBinary) => {
    const buf = raw as Buffer;
    if (isBinary) {
      const len = buf.readUInt32BE(0);
      const h = JSON.parse(buf.subarray(4, 4 + len).toString('utf8')) as UploadChunkHeader;
      try {
        const r = await onUploadChunk(h, buf.subarray(4 + len));
        if (r) {
          msgs.push({ t: 'uploaded', h, r });
          send({ t: 'reply', reqId: h.reqId, ok: true, data: r });
        }
      } catch (err) {
        send({ t: 'reply', reqId: h.reqId, ok: false, error: (err as Error).message });
      }
      return;
    }
    const m = JSON.parse(buf.toString('utf8'));
    msgs.push(m);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    if (m.t === 'read_file') {
      try {
        const f = fs.readFileSync(m.path);
        const body = f.subarray(m.start, m.start + m.length);
        const header = Buffer.from(JSON.stringify({ reqId: m.reqId, size: f.length, start: m.start, mime: 'application/octet-stream' }));
        const len = Buffer.alloc(4);
        len.writeUInt32BE(header.length);
        return ws.send(Buffer.concat([len, header, body]));
      } catch (err) {
        return send({ t: 'reply', reqId: m.reqId, ok: false, error: (err as Error).message });
      }
    }
    if (m.reqId && m.t !== 'sup_run') send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  });
  await new Promise((r) => ws.once('open', r));
  send({ t: 'hello', machine: { id, name }, projects, running: [], features });
  let rq = 0;
  return {
    msgs,
    call: (roundId: string, tool: string, args: unknown) =>
      new Promise<Msg>((r) => {
        const reqId = `${id}${++rq}`;
        replies.set(reqId, r);
        send({ t: 'sup_call', reqId, roundId, tool, args });
      }),
    done: (roundId: string) => send({ t: 'sup_done', roundId, ok: true, text: '' }),
    waitFor: async (pred: (m: Msg) => boolean, what: string, ms = 30_000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const m = msgs.find(pred);
        if (m) {
          msgs.splice(msgs.indexOf(m), 1);
          return m;
        }
        await sleep(50);
      }
      throw new Error(`${name} 等不到 ${what}\n${log.slice(-3000)}`);
    },
  };
}

const FULL = ['upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'evidence', 'claim', 'lead', 'secretary', 'help', 'sup_images', 'video_timeline'];
const chat = { id: 'chat', name: '普通对话', path: os.tmpdir(), isGit: false, chat: true };
const desk = await machine('desk', '台式机', [chat, { id: 'p1', name: 'deskproj', path: os.tmpdir(), isGit: true }], FULL);
const mac = await machine('mac', 'MacBook', [{ ...chat }, { id: 'p2', name: 'macproj', path: os.tmpdir(), isGit: true }], ['upload', 'projects', 'report_status', 'worktree', 'files', 'video_timeline']);

const login = (await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json()) as { token: string };
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
await new Promise((r) => client.once('open', r));
await sleep(200);
const csend = (m: unknown) => client.send(JSON.stringify(m));
const report: string[] = [];
const say = (s: string) => {
  console.log(s);
  report.push(s);
};

try {
  // 1. 网页上传
  const t0 = Date.now();
  const up = await fetch(`http://127.0.0.1:${port}/api/upload?project=desk%2Fchat&name=${encodeURIComponent(path.basename(VIDEO))}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/octet-stream' },
    body: fs.readFileSync(VIDEO),
  });
  const vid = (await up.json()) as Msg;
  say(`## 1. 上传 + 分析：${((Date.now() - t0) / 1000).toFixed(1)} 秒（HTTP ${up.status}）`);
  say(`- 时长 ${vid.duration} 秒，存了 ${vid.frames?.length} 张帧，给模型 ${vid.modelFrames?.length} 张，旁白：${vid.transcript}`);
  say(`- 时间线：${vid.timeline}`);
  if (vid.transcript === 'pending') {
    for (let i = 0; i < 120 && fs.readFileSync(vid.timeline, 'utf8').includes('正在转文字'); i++) await sleep(1000);
    say(`- 转文字后台完成：${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
  }
  const line = videoLine(vid as never);
  say(`- 消息里的附件行：${line}`);

  // 2. 开事项，事项聊天里发视频：负责 AI 这一轮
  csend({ t: 'sup_send', text: '开个事项看看视频里的问题' });
  const sec = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  const ct = await desk.call(sec.roundId, 'create_task', { title: '录屏里的问题', text: '用户会发录屏' });
  desk.done(sec.roundId);
  const T = ct.data?.taskId;
  let lead = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T, '负责 AI 第一轮');
  desk.done(lead.roundId);
  await sleep(300);
  const t1 = Date.now();
  csend({ t: 'lead_send', taskId: T, text: `看这段录屏，帮我找问题\n\n📎 附件：\n${line}` });
  lead = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T && m.trigger === 'user', '负责 AI 用户轮');
  const images = (lead.images ?? []) as SupImage[];
  const videos = (lead.videos ?? []) as SupVideo[];
  const bytes = images.reduce((a, x) => a + (x.data.length * 3) / 4, 0);
  say(`\n## 2. 负责 AI 这一轮（relay 取帧用了 ${((Date.now() - t1) / 1000).toFixed(1)} 秒）`);
  say(`- 带着 ${videos.length} 段时间线、${images.length} 张帧（共 ${(bytes / 1024).toFixed(0)} KB），说明：${JSON.stringify(lead.imageNotes ?? [])}`);
  say(`- 前 3 张帧的标注：${images.slice(0, 3).map((x) => x.label).join(' | ')}`);
  const input = withImages(lead.prompt, images, lead.imageNotes ?? [], videos);
  if (typeof input !== 'string') {
    for await (const m of input) {
      const c = m.message.content as { type: string; text?: string }[];
      say(`- 交给模型：${c.filter((x) => x.type === 'image').length} 张图 + ${c.filter((x) => x.type === 'text').length} 段文字（第一段 ${c[0].text!.length} 字）`);
    }
  }

  // 3. 派给 MacBook 上的工人
  const t2 = Date.now();
  const cw = await desk.call(lead.roundId, 'create_worker', { project: 'macproj', text: `看录屏修问题\n\n📎 附件：\n${line}` });
  const run = await mac.waitFor((m) => m.t === 'run' && m.sessionId === cw.data?.sessionId, '工人开始', 60_000);
  const got = mac.msgs.filter((m) => m.t === 'uploaded');
  const tl = got.find((m) => m.h.name === '时间线.md');
  say(`\n## 3. 派给 MacBook 上的工人（复制用了 ${((Date.now() - t2) / 1000).toFixed(1)} 秒）`);
  say(`- 收到 ${got.length} 个文件（同组文件夹 ${got[0]?.h.group}，不再分析：${got.every((m) => m.h.raw)}）`);
  say(`- 那边的时间线：${tl?.r.path}，存在：${!!tl && fs.existsSync(tl.r.path)}，和原来一样：${!!tl && fs.readFileSync(tl.r.path, 'utf8') === fs.readFileSync(vid.timeline, 'utf8')}`);
  say(`- 工人收到的话：\n\n${run.text}`);
  desk.done(lead.roundId);

  say(`\n## 4. 时间线.md 全文\n\n${fs.readFileSync(vid.timeline, 'utf8')}`);
  if (OUT) {
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'check-video-report.md'), report.join('\n'));
  }
  console.log(`\n（上传目录：${UPLOAD_DIR}）`);
} finally {
  relay.kill();
  client.close();
  await sleep(300);
  fs.rmSync(data, { recursive: true, force: true });
  process.exit(0);
}
