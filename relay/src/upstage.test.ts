// 上传收完就回（upstage.ts）：边收边转、重试、晚到的回复、消息投递前等附件、relay 重启后接着转、日志格式
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { UploadChunkHeader, UploadResult } from '../../shared/protocol';
import { STAGE_CHUNK, UploadStage, destFor, safeUploadName, type StageCfg, type StageDeps } from './upstage';

const CFG: StageCfg = { replyMs: 2000, reconnectMs: 300, maxTries: 3, giveUpMs: 60_000, backoffMs: [20, 40], totalMax: 1024 ** 3, diskReserve: 0 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// upstage 的退避定时器是 unref 的（线上不拖住进程）；测试里没有别的东西撑着事件循环，Linux 上会被判成“promise 永远等不到”整文件取消
const keepAlive = setInterval(() => {}, 1000);
test.after(() => clearInterval(keepAlive));

interface Sent {
  h: UploadChunkHeader;
  body: Buffer;
}

function fake(over: Partial<StageDeps> = {}) {
  const sent: Sent[] = [];
  const logs: string[] = [];
  const done: UploadResult[] = [];
  let online = true;
  const deps: StageDeps = {
    async sendChunk(_k, h, body) {
      if (!online) throw new Error('不在线');
      sent.push({ h, body });
    },
    isOnline: () => online,
    machineName: () => '台式机',
    onDone: (_s, r) => void done.push(r),
    log: (l) => void logs.push(l),
    ...over,
  };
  return { deps, sent, logs, done, setOnline: (v: boolean) => (online = v) };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'upstage-'));
const base = (o: Partial<Parameters<UploadStage['begin']>[0]> = {}) => ({
  acc: 'a1',
  uid: 'uid-12345678',
  name: 'clip.mp4',
  kind: 'video' as const,
  machineKey: 'a1\0desk',
  projectId: 'desk/chat',
  path: 'D:\\rc\\agent\\.local\\uploads\\2026-12-13\\101530-12345678-clip.mp4',
  dest: '2026-12-13/101530-12345678-clip.mp4',
  ...o,
});
async function until(cond: () => boolean, ms = 3000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('等不到');
    await sleep(5);
  }
}

test('destFor：Windows 和 mac 的路径、按账号时区的日期、文件名只留安全字符', () => {
  const now = Date.parse('2026-12-13T02:15:30Z');
  const w = destFor('D:\\Projects\\awen\\agent\\.local\\uploads', 'IMG 1(2).JPG', 'mxabc-12345678', now, 'Asia/Shanghai');
  assert.equal(w.dest, '2026-12-13/101530-12345678-IMG_1_2_.jpg');
  assert.equal(w.path, 'D:\\Projects\\awen\\agent\\.local\\uploads\\2026-12-13\\101530-12345678-IMG_1_2_.jpg');
  const m = destFor('/Users/me/errand/agent/.local/uploads', '视频.mp4', 'u1-abcdefgh', now, 'America/Los_Angeles');
  assert.equal(m.path, '/Users/me/errand/agent/.local/uploads/2026-12-12/181530-abcdefgh-视频.mp4');
  assert.equal(safeUploadName('../../etc/passwd'), 'passwd');
});

test('边收边转：每段 1MB、offset 连续、最后一段 final，带 dest；电脑回复后 ready，记一行 done 日志', async () => {
  const f = fake();
  const st = new UploadStage(tmp(), f.deps, CFG);
  const s = st.begin(base());
  const data = Buffer.alloc(Math.round(STAGE_CHUNK * 2.5), 7);
  for (let i = 0; i < data.length; i += 300_000) st.append(s, data.subarray(i, i + 300_000));
  await until(() => f.sent.length === 2); // 收的同时已经转出去两段（没等收完）
  assert.equal(f.sent[0].h.final, false);
  st.finish(s);
  await until(() => f.sent.length === 3);
  assert.deepEqual(f.sent.map((x) => x.h.offset), [0, STAGE_CHUNK, STAGE_CHUNK * 2]);
  assert.equal(f.sent[2].h.final, true);
  assert.equal(f.sent[2].h.dest, '2026-12-13/101530-12345678-clip.mp4');
  assert.equal(Buffer.concat(f.sent.map((x) => x.body)).equals(data), true);
  assert.equal(s.state, 'analyzing');
  const reqId = f.sent[2].h.reqId;
  assert.equal(st.onReply('a1\0desk', reqId, true, { path: s.path, kind: 'video', timeline: 'x/时间线.md', frames: ['f1'], ms: { analyze: 1200 } }), true);
  const r = await s.ready;
  assert.equal(r.timeline, 'x/时间线.md');
  assert.equal(r.ms, undefined);
  assert.equal(f.done.length, 1);
  assert.equal(fs.existsSync(s.file), false, '转完删掉暂存文件');
  const line = f.logs.find((l) => l.startsWith('[upload] done mode=async'))!;
  assert.match(line, /uid=uid-12345678 kind=video size=2\.50MB machine="台式机" recv=\S+s ready=\S+s push=\S+s xfer=\S+s analyze=1\.2s total=\S+s tries=1/);
});

test('空文件也能转（一段空的 final）', async () => {
  const f = fake();
  const st = new UploadStage(tmp(), f.deps, CFG);
  const s = st.begin(base({ name: 'a.txt', kind: 'other' }));
  st.finish(s);
  await until(() => f.sent.length === 1);
  assert.equal(f.sent[0].h.final, true);
  assert.equal(f.sent[0].body.length, 0);
});

test('电脑不在线：等它上线再转；电脑回失败：重试（新的 reqId，从头发）', async () => {
  const f = fake();
  f.setOnline(false);
  const st = new UploadStage(tmp(), f.deps, CFG);
  const s = st.begin(base({ kind: 'image', name: 'a.png' }));
  st.append(s, Buffer.from('png-bytes'));
  st.finish(s);
  await sleep(50);
  assert.equal(f.sent.length, 0);
  f.setOnline(true);
  await until(() => f.sent.length === 1, 3000);
  st.onReply('a1\0desk', f.sent[0].h.reqId, false, undefined, '磁盘满了');
  await until(() => f.sent.length === 2);
  assert.notEqual(f.sent[1].h.reqId, f.sent[0].h.reqId);
  assert.equal(f.sent[1].h.offset, 0);
  st.onReply('a1\0desk', f.sent[1].h.reqId, true, { path: s.path, kind: 'image' });
  await s.ready;
  assert.equal(s.tries, 2);
  assert.ok(f.logs.some((l) => /\[upload\] retry uid=\S+ try=1 .*磁盘满了/.test(l)));
});

test('电脑断开太久没回复：重试；上一次的回复晚到也算数', async () => {
  const f = fake();
  const st = new UploadStage(tmp(), f.deps, CFG);
  const s = st.begin(base({ kind: 'image', name: 'a.png' }));
  st.append(s, Buffer.from('x'));
  st.finish(s);
  await until(() => f.sent.length === 1);
  f.setOnline(false);
  // 离线从首次轮询才开始计时，等检测到断线后再恢复，避免和轮询计时器竞争。
  await until(() => f.logs.some(line => line.includes('[upload] retry') && line.includes('断开了')));
  f.setOnline(true);
  await until(() => f.sent.length === 2, 3000);
  // 第一次的回复（电脑重连后补发）先到
  st.onReply('a1\0desk', f.sent[0].h.reqId, true, { path: s.path, kind: 'image' });
  const r = await s.ready;
  assert.equal(r.path, s.path);
  assert.equal(s.state, 'done');
});

test('一直失败：试够次数就放弃，记 fail 日志；手机没传完：不发 final', async () => {
  const f = fake({
    async sendChunk() {
      throw new Error('连接断开');
    },
  });
  const st = new UploadStage(tmp(), f.deps, CFG);
  const s = st.begin(base());
  st.append(s, Buffer.from('v'));
  st.finish(s);
  await assert.rejects(s.ready, /连接断开/);
  assert.equal(s.state, 'failed');
  assert.ok(f.logs.some((l) => /^\[upload\] fail mode=async .* tries=\d+ stage=push err="连接断开"/.test(l)));

  const g = fake();
  const st2 = new UploadStage(tmp(), g.deps, CFG);
  const s2 = st2.begin(base());
  st2.append(s2, Buffer.alloc(STAGE_CHUNK + 10));
  await until(() => g.sent.length === 1);
  st2.abort(s2, '上传中断');
  await assert.rejects(s2.ready, /手机上传没收完/);
  await sleep(50);
  assert.equal(g.sent.some((x) => x.h.final), false);
  assert.ok(g.logs.some((l) => /fail mode=async .*stage=recv/.test(l)));
});

test('settle：消息里的附件还在转就等，转完再发；失败的写明；已转完的不等', async () => {
  const f = fake();
  const st = new UploadStage(tmp(), f.deps, CFG);
  const s = st.begin(base({ kind: 'image', name: 'a.png', path: '/up/a.png' }));
  st.append(s, Buffer.from('x'));
  st.finish(s);
  const text = '看图\n\n📎 附件：\n- 图片 `/up/a.png`';
  assert.equal(st.busy('a1', text), true);
  assert.equal(st.busy('a2', text), false, '别的账号的不算');
  let settled = false;
  const p = st.settle('a1', text).then((t) => ((settled = true), t));
  await until(() => f.sent.length === 1);
  await sleep(30);
  assert.equal(settled, false, '还没转完不放行');
  st.onReply('a1\0desk', f.sent[0].h.reqId, true, { path: '/up/a.png', kind: 'image' });
  assert.equal(await p, text);
  assert.equal(st.busy('a1', text), false);

  const g = fake({
    async sendChunk() {
      throw new Error('电脑磁盘满了');
    },
  });
  const st2 = new UploadStage(tmp(), g.deps, CFG);
  const s2 = st2.begin(base({ kind: 'image', name: 'b.png', path: '/up/b.png' }));
  st2.finish(s2);
  const out = await st2.settle('a1', '看\n\n📎 附件：\n- 图片 `/up/b.png`');
  assert.match(out, /系统说明：这些附件读不到，请告诉用户重新上传：`\/up\/b\.png`（没能传到电脑：电脑磁盘满了）/);
  assert.equal(await st2.settle('a1', out), out, '再 settle 一次不重复加说明');
});

test('relay 重启：收完没转成的接着转；没收完的删掉', async () => {
  const dir = tmp();
  const f = fake();
  f.setOnline(false);
  const st = new UploadStage(dir, f.deps, CFG);
  const s = st.begin(base({ kind: 'image', name: 'a.png', path: '/up/a.png' }));
  st.append(s, Buffer.from('hello'));
  st.finish(s);
  const half = st.begin(base({ uid: 'uid-half0000', path: '/up/h.mp4' }));
  st.append(half, Buffer.from('half'));
  // “重启”：新的实例读磁盘上的清单
  const g = fake();
  const st2 = new UploadStage(dir, g.deps, CFG);
  assert.equal(st2.resume(), 1);
  assert.equal(fs.existsSync(half.file), false, '没收完的暂存文件删掉');
  await until(() => g.sent.length === 1);
  assert.equal(g.sent[0].body.toString(), 'hello');
  assert.equal(g.sent[0].h.dest, s.dest);
  assert.equal(st2.busy('a1', '- 图片 `/up/a.png`\n📎 附件：'), true);
  st2.onReply('a1\0desk', g.sent[0].h.reqId, true, { path: '/up/a.png', kind: 'image' });
  await st2.get('a1', '/up/a.png')!.ready;
  assert.ok(g.logs.some((l) => l.startsWith('[upload] resume uid=uid-12345678')));
});

test('canStage：超过暂存上限就不暂存（走老路）', () => {
  const st = new UploadStage(tmp(), fake().deps, { ...CFG, totalMax: 100 });
  assert.equal(st.canStage(50), true);
  assert.equal(st.canStage(200), false);
});

test('手机还没传完时转给电脑失败（电脑等不到下一段把半个文件扔了）：不算次数，收完再转', async () => {
  let n = 0;
  const f = fake({
    async sendChunk(_k, h) {
      n++;
      if (h.offset > 0 && n < 4) throw new Error('上传数据不完整');
    },
  });
  const st = new UploadStage(tmp(), f.deps, { ...CFG, maxTries: 1 });
  const s = st.begin(base());
  st.append(s, Buffer.alloc(STAGE_CHUNK * 2 + 5));
  await until(() => f.logs.some((l) => /try=0 wait=recv/.test(l)), 4000);
  assert.equal(s.state === 'failed', false, '还在收：不放弃');
  st.finish(s);
  await until(() => s.state === 'analyzing', 6000);
  assert.ok(s.tries >= 2, '收完前失败过、收完又转了一次');
});

test('旧的那次转发晚到的失败回复：不打断现在这次', async () => {
  const f = fake();
  const st = new UploadStage(tmp(), f.deps, CFG);
  const s = st.begin(base({ kind: 'image', name: 'a.png' }));
  st.append(s, Buffer.from('x'));
  st.finish(s);
  await until(() => f.sent.length === 1);
  st.onReply('a1\0desk', f.sent[0].h.reqId, false, undefined, '失败一次');
  await until(() => f.sent.length === 2);
  st.onReply('a1\0desk', f.sent[0].h.reqId, false, undefined, '晚到的旧失败');
  await sleep(50);
  assert.equal(s.state, 'analyzing');
  st.onReply('a1\0desk', f.sent[1].h.reqId, true, { path: s.path, kind: 'image' });
  await s.ready;
  assert.equal(s.tries, 2);
});

test('等附件的消息记在磁盘上：记号对得上才取走，重启后还在', () => {
  const dir = tmp();
  const st = new UploadStage(dir, fake().deps, CFG);
  const t1 = st.gateAdd('s1', 'hello', 'user');
  assert.equal(st.gateHas('s1', t1), true);
  const t2 = st.gateAdd('s1', 'hello again');
  assert.equal(st.gateHas('s1', t1), false, '新的一条顶掉旧的');
  assert.equal(st.gateTake('s1', t1), false);
  const st2 = new UploadStage(dir, fake().deps, CFG);
  st2.resume();
  assert.deepEqual(st2.gates().map((g) => [g.sid, g.tok, g.text]), [['s1', t2, 'hello again']]);
  assert.equal(st2.gateTake('s1'), true);
  assert.equal(new UploadStage(dir, fake().deps, CFG).gates().length, 0);
});
