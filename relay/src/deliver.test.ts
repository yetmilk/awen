// 工人成品的登记、签名链接、存储上限、过期清理、Range：npx tsx --test src/deliver.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DELIVER_LIMITS, DeliverStore, cleanItem, mediaUrl, serveBlob, signMedia, verifyMedia, viewItem } from './deliver';
import { buildLeadPrompt } from './lead';
import { mediaPaths, workerResult } from './supervisor';
import { parseAttachments } from '../../shared/attachments';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'deliver-'));
const base = { acc: 'a1', sessionId: 's1', machineKey: 'a1/m1', projectId: 'm1/p1', kind: 'image' as const, name: 'out/a.png', path: '/x/a.png' };

test('签名链接：只对这一个文件、这个变体、24 小时内有效', () => {
  const r = { acc: 'a1', id: 'abc' };
  const now = 1_800_000_000_000;
  const sig = signMedia('secret', r, 'file', now);
  assert.ok(verifyMedia('secret', r, 'file', sig, now + 1000));
  assert.ok(!verifyMedia('secret', r, 'file', sig, now + DELIVER_LIMITS.linkMs + 1), '过期');
  assert.ok(!verifyMedia('secret', r, 'poster', sig, now), '换变体');
  assert.ok(!verifyMedia('secret', { acc: 'a1', id: 'abd' }, 'file', sig, now), '换文件');
  assert.ok(!verifyMedia('secret', { acc: 'a2', id: 'abc' }, 'file', sig, now), '换账号');
  assert.ok(!verifyMedia('other', r, 'file', sig, now), '换密钥');
  const [exp, mac] = sig.split('.');
  assert.ok(!verifyMedia('secret', r, 'file', `${Number(exp) + 3600_000}.${mac}`, now), '改过期时间');
  assert.ok(!verifyMedia('secret', r, 'file', '', now));
  assert.match(mediaUrl('secret', r, 'poster', now), /^\/api\/media\/abc\?v=poster&s=\d+\.[\w-]+$/);
});

test('agent 发来的成品：只收绝对路径、类型对的；图片不带视频的字段', () => {
  assert.equal(cleanItem({ kind: 'image', path: 'out/a.png' }), null, '相对路径');
  assert.equal(cleanItem({ kind: 'pdf', path: '/x/a.pdf' }), null);
  assert.equal(cleanItem(null), null);
  const img = cleanItem({ kind: 'image', path: '/x/a.png', name: 'out/a.png', frames: ['/x/f.jpg'], poster: '/x/p.jpg', caption: ' 撑伞刀客 ', hash: 'z' })!;
  assert.equal(img.caption, '撑伞刀客');
  assert.equal(img.frames, undefined);
  assert.equal(img.poster, undefined);
  assert.equal(cleanItem({ kind: 'image', path: '/x/image.gif', still: '/x/still.jpg' })!.still, '/x/still.jpg', '大 GIF 给模型看的静态图');
  assert.equal(cleanItem({ kind: 'image', path: '/x/image.gif', still: 'still.jpg' })!.still, undefined, '相对路径不要');
  assert.equal(cleanItem({ kind: 'video', path: '/x/v.mp4', still: '/x/still.jpg' })!.still, undefined, '视频不带 still');
  assert.equal(img.hash, undefined, 'hash 格式不对就不要');
  const v = cleanItem({ kind: 'video', path: 'C:\\x\\v.mp4', play: 'C:\\x\\play.mp4', poster: 'rel.jpg', duration: 12.345, width: 1280, height: 720, frames: ['C:\\x\\f1.jpg', 3], timeline: 'C:\\x\\时间线.md' })!;
  assert.equal(v.play, 'C:\\x\\play.mp4');
  assert.equal(v.poster, undefined, '相对路径的封面不要');
  assert.equal(v.duration, 12.3);
  assert.deepEqual(v.frames, ['C:\\x\\f1.jpg']);
  assert.deepEqual(viewItem({ ...base, id: 'i', at: 1, kind: 'video', duration: 3, width: 4, height: 2, poster: '/p' }), { id: 'i', kind: 'video', name: 'out/a.png', duration: 3, width: 4, height: 2 });
});

test('登记：同一事项里同样内容只算一次；每小时计数', () => {
  const s = new DeliverStore(tmp());
  const r = s.add({ ...base, taskId: 't1', hash: 'h'.repeat(64), at: Date.now() });
  assert.equal(s.dupe('a1', 't1', 's2', 'h'.repeat(64))?.id, r.id, '同一事项别的工人交了一样的');
  assert.equal(s.dupe('a1', 't2', 's1', 'h'.repeat(64)), undefined);
  assert.equal(s.dupe('a2', 't1', 's1', 'h'.repeat(64)), undefined, '别的账号');
  assert.equal(s.recentCount('a1', 't1', 'sx'), 1);
  assert.equal(s.recentCount('a1', 't1', 'sx', Date.now() + 3600_001), 0);
  s.add({ ...base, sessionId: 'lone', at: Date.now() });
  assert.equal(s.recentCount('a1', undefined, 'lone'), 1, '不属于事项的按会话算');
});

test('副本总量超了：先删最旧的视频，再删最旧的图片；登记留着', () => {
  const dir = tmp();
  const s = new DeliverStore(dir);
  const t0 = Date.now();
  const oldImg = s.add({ ...base, at: t0 - 3000 });
  const oldVid = s.add({ ...base, kind: 'video', at: t0 - 2000 });
  const newVid = s.add({ ...base, kind: 'video', at: t0 - 1000 });
  s.writeBlob(oldImg.id, 'file', Buffer.alloc(100), 'image/png');
  s.writeBlob(oldVid.id, 'poster', Buffer.alloc(100), 'image/jpeg');
  s.writeBlob(oldVid.id, 'file', Buffer.alloc(300), 'video/mp4');
  s.writeBlob(newVid.id, 'file', Buffer.alloc(300), 'video/mp4');
  s.trim(600);
  assert.ok(!s.get(oldVid.id)!.blobs?.file, '最旧的视频先删');
  assert.ok(s.get(oldVid.id)!.evicted, '记下删过（电脑重连时不再取，免得来回挤）');
  assert.ok(s.get(oldVid.id)!.blobs?.poster, '封面还在');
  assert.ok(s.get(newVid.id)!.blobs?.file);
  assert.ok(s.get(oldImg.id)!.blobs?.file);
  s.trim(150);
  assert.ok(!s.get(newVid.id)!.blobs?.file);
  assert.ok(!s.get(oldImg.id)!.blobs?.file, '视频删完还超，删最旧的图片');
  assert.ok(s.totalSize() <= 150);
  assert.equal(s.recs.size, 3, '登记都还在');
  assert.equal(fs.readdirSync(path.join(dir, 'deliverables/files')).length, 1);
  // 重启后读回来
  assert.equal(new DeliverStore(dir).recs.size, 3);
});

test('过期：事项关闭 30 天后删；没关的留着（最多 180 天）；事项没了按登记时间算', () => {
  const s = new DeliverStore(tmp());
  const now = Date.now();
  const open = s.add({ ...base, taskId: 'open', at: now - 100 * 86400_000 });
  const closedOld = s.add({ ...base, taskId: 'closedOld', at: now - 40 * 86400_000 });
  const closedNew = s.add({ ...base, taskId: 'closedNew', at: now - 40 * 86400_000 });
  const ancient = s.add({ ...base, taskId: 'open', at: now - 200 * 86400_000 });
  const gone = s.add({ ...base, taskId: 'gone', at: now - 31 * 86400_000 });
  const noTask = s.add({ ...base, at: now - 31 * 86400_000 });
  s.writeBlob(closedOld.id, 'file', Buffer.from('x'), 'image/png');
  const closed: Record<string, number | undefined> = { open: undefined, closedOld: now - 31 * 86400_000, closedNew: now - 2 * 86400_000, gone: 0 };
  s.prune((_acc, t) => closed[t], now);
  assert.ok(s.get(open.id));
  assert.ok(!s.get(closedOld.id));
  assert.ok(s.get(closedNew.id));
  assert.ok(!s.get(ancient.id));
  assert.ok(!s.get(gone.id));
  assert.ok(s.get(noTask.id), '不属于事项的按 180 天');
  assert.equal(s.totalSize(), 0);
});

test('发副本：支持 Range（拖进度条）、HEAD、越界 416', async () => {
  const dir = tmp();
  const file = path.join(dir, 'v.mp4');
  fs.writeFileSync(file, Buffer.from('0123456789'));
  const srv = http.createServer((req, res) => serveBlob(req, res, { file, size: 10, mime: 'video/mp4' }));
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/`;
  try {
    let r = await fetch(url);
    assert.equal(r.status, 200);
    assert.equal(await r.text(), '0123456789');
    assert.equal(r.headers.get('accept-ranges'), 'bytes');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    r = await fetch(url, { headers: { range: 'bytes=2-4' } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get('content-range'), 'bytes 2-4/10');
    assert.equal(await r.text(), '234');
    r = await fetch(url, { headers: { range: 'bytes=7-' } });
    assert.equal(await r.text(), '789');
    r = await fetch(url, { headers: { range: 'bytes=-3' } });
    assert.equal(await r.text(), '789');
    r = await fetch(url, { headers: { range: 'bytes=20-' } });
    assert.equal(r.status, 416);
    r = await fetch(url, { method: 'HEAD' });
    assert.equal(r.headers.get('content-length'), '10');
  } finally {
    srv.close();
  }
});

test('负责 AI 的输入：工人交的成品写在工人结果和事项聊天里（工人写的内容包在不可信标记里）；没声明的只提示', () => {
  const meta = { id: 's1', title: '做怪物', projectId: 'm/p', state: 'idle', lastSeq: 3 } as never;
  const ev = (seq: number, body: object) => ({ seq, ts: 1, ...body }) as never;
  const w = workerResult(
    {
      meta,
      project: 'game',
      events: [ev(1, { kind: 'user', text: '做' }), ev(2, { kind: 'deliver', items: [{ id: 'x', kind: 'image', name: 'out/刀客.png', caption: '撑伞刀客' }] }), ev(3, { kind: 'text', text: '做好了 `out/刀客.png`' })],
    },
    'N',
  );
  assert.match(w, /交了成品（已自动显示在事项聊天里/);
  assert.match(w, /撑伞刀客/);
  const w2 = workerResult({ meta, project: 'game', events: [ev(1, { kind: 'user', text: '做' }), ev(2, { kind: 'text', text: '预览在 `out/a.mp4` 和 shots/b.png，命令 `ffmpeg -i x.mov`' })] }, 'N');
  assert.match(w2, /没声明为成品，不会自动显示/);
  assert.deepEqual(mediaPaths('预览在 `out/a.mp4` 和 shots/b.png，命令 `ffmpeg -i x.mov`'), ['out/a.mp4', 'shots/b.png'], '命令里的不算');

  const text = '\n\n📎 附件：\n- 图片 `/a/.local/deliverables/d/s-1/image.jpg`（撑伞刀客）';
  assert.equal(parseAttachments(text)[0].path, '/a/.local/deliverables/d/s-1/image.jpg', '附件行能被 roundImages 认出来');
  const prompt = buildLeadPrompt({
    trigger: 'worker', now: 1, tz: 'Asia/Taipei', nonce: 'N',
    task: { id: 't', title: '新怪物', status: 'in_progress', createdAt: 1, sessionIds: [] } as never,
    chat: [ev(5, { kind: 'deliver', items: [{ id: 'x', kind: 'image', name: 'out/刀客.png', caption: '撑伞刀客' }], from: 's1', title: '做怪物', text })],
    userAfter: 0, workers: [], batch: [], relays: [], projects: [], memory: '', answersWorkers: true,
  });
  assert.match(prompt, /工人「.*做怪物.*」交了成品（已显示给用户）/);
  assert.match(prompt, /image\.jpg/);
});
