// 附件解析、上传登记的测试：npx tsx --test src/images.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ATT_MARK, attachmentBlock, clipKeepingAttachments, clock, frameName, frameTime, imagePaths, missingAttachments, parseAttachments, sniffImage, spread, videoLine } from '../../shared/attachments';
import { UploadStore, mentions, replacePaths } from './uploads';

const msg = `看看这个${ATT_MARK}
- 图片 \`D:\\work\\app\\agent\\.local\\uploads\\2026-12-06\\101010-shot.jpg\`
- 视频 \`/u/clip.mp4\`（时长 8 秒；关键帧：\`/u/f1.jpg\`、\`/u/f2.jpg\`、\`/u/f3.jpg\`、\`/u/f4.jpg\`）
- 文件 \`/u/log.txt\``;

test('解析附件：图片、视频（带关键帧）、文件；Windows 路径原样', () => {
  const a = parseAttachments(msg);
  assert.deepEqual(a.map((x) => x.kind), ['image', 'video', 'file']);
  assert.equal(a[0].path, 'D:\\work\\app\\agent\\.local\\uploads\\2026-12-06\\101010-shot.jpg');
  assert.deepEqual(a[1].frames, ['/u/f1.jpg', '/u/f2.jpg', '/u/f3.jpg', '/u/f4.jpg']);
  assert.deepEqual(a[2].frames, []);
});

test('没有附件的消息：空', () => {
  assert.deepEqual(parseAttachments('普通消息 `代码` - 图片 不是附件'), []);
  assert.equal(attachmentBlock('普通消息'), '');
});

test('要看的图片：图片在前，视频均匀挑关键帧，去重、有上限', () => {
  const a = parseAttachments(msg + msg);
  assert.deepEqual(imagePaths(a, 6, 2), ['D:\\work\\app\\agent\\.local\\uploads\\2026-12-06\\101010-shot.jpg', '/u/f2.jpg', '/u/f4.jpg']);
  assert.equal(imagePaths(a, 1).length, 1);
});

test('附件块：几条消息的附件合成一块、去重，格式和网页写的一样（能再解析）', () => {
  const b = attachmentBlock(`${msg}\n${msg}`);
  assert.ok(b.startsWith(ATT_MARK));
  assert.equal(parseAttachments(b).length, 3);
});

test('换路径：长的先换（一个路径是另一个的前缀时不换错）', () => {
  const t = 'a `/u/x.jpg` b `/u/x.jpg-frames/f1.jpg`';
  assert.equal(replacePaths(t, [['/u/x.jpg', '/m/x.jpg'], ['/u/x.jpg-frames/f1.jpg', '/m/f1.jpg']]), 'a `/m/x.jpg` b `/m/f1.jpg`');
});

test('上传登记：按账号隔离、找出文字里提到的、副本和复制记录存盘后还在', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-test-'));
  try {
    const s = new UploadStore(dir);
    s.add({ acc: 'a', path: '/u/x.jpg', machineKey: 'a:desk', projectId: 'desk/chat', kind: 'image', at: Date.now() });
    s.add({ acc: 'b', path: '/u/y.jpg', machineKey: 'b:desk', projectId: 'desk/chat', kind: 'image', at: Date.now() });
    s.writeBlob('a', '/u/x.jpg', Buffer.from('xx'));
    s.setCopy('a', '/u/x.jpg', 'a:mac', '/m/x.jpg');
    assert.deepEqual(s.mentioned('a', '看 /u/x.jpg 和 /u/y.jpg').map((r) => r.path), ['/u/x.jpg']);
    assert.equal(s.get('b', '/u/x.jpg'), undefined);
    s.flush();
    const s2 = new UploadStore(dir);
    const r = s2.get('a', '/u/x.jpg')!;
    assert.equal(s2.readBlob(r)?.toString(), 'xx');
    assert.equal(r.copies?.['a:mac'], '/m/x.jpg');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('上传登记：超过 30 天的列为到期（删不删由 retention.ts 查引用后决定）；删时连副本、视频的帧一起删', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-test-'));
  try {
    const s = new UploadStore(dir);
    const old = Date.now() - 31 * 24 * 3600_000;
    s.add({ acc: 'a', path: '/u/old.jpg', machineKey: 'a:desk', projectId: 'desk/chat', kind: 'image', at: old });
    s.writeBlob('a', '/u/old.jpg', Buffer.alloc(10));
    s.add({ acc: 'a', path: '/u/v.mp4', machineKey: 'a:desk', projectId: 'desk/chat', kind: 'video', at: old, frames: ['/u/f1.jpg'] });
    s.add({ acc: 'a', path: '/u/f1.jpg', machineKey: 'a:desk', projectId: 'desk/chat', kind: 'frame', at: old });
    s.add({ acc: 'a', path: '/u/new.jpg', machineKey: 'a:desk', projectId: 'desk/chat', kind: 'image', at: Date.now() });
    assert.ok(s.get('a', '/u/old.jpg'), '登记时不再按时间删');
    assert.deepEqual(s.expired().map((r) => r.path).sort(), ['/u/old.jpg', '/u/v.mp4'], '帧跟着视频，不单列');
    assert.equal(s.drop('a', '/u/old.jpg'), 10);
    assert.equal(s.get('a', '/u/old.jpg'), undefined);
    assert.equal(fs.readdirSync(path.join(dir, 'uploads', 'files')).length, 0);
    s.drop('a', '/u/v.mp4');
    assert.equal(s.get('a', '/u/f1.jpg'), undefined, '视频的帧一起删');
    assert.ok(s.get('a', '/u/new.jpg'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('按文件头认格式：扩展名不算数，认不出的不给模型', () => {
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'image/jpeg');
  assert.equal(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])), 'image/png');
  assert.equal(sniffImage(Buffer.from('GIF89a....')), 'image/gif');
  assert.equal(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(sniffImage(Buffer.from('<html>not an image')), undefined);
});

test('只补没提到的附件行', () => {
  const block = attachmentBlock(msg);
  assert.equal(missingAttachments(block, `看 /u/clip.mp4 和 /u/log.txt`), `${ATT_MARK}\n${parseAttachments(msg)[0].line}`);
  assert.equal(missingAttachments(block, msg), '');
  assert.equal(missingAttachments('', 'x'), '');
});

test('截短带附件的文字：只截正文，几条消息的附件都留着', () => {
  const two = `${'很长的日志'.repeat(400)}${ATT_MARK}\n- 图片 \`/u/a.jpg\`\n第二条${ATT_MARK}\n- 图片 \`/u/b.jpg\``;
  const out = clipKeepingAttachments(two, 600, (t, n) => (t.length > n ? t.slice(0, n) + '…' : t));
  assert.deepEqual(parseAttachments(out).map((a) => a.path), ['/u/a.jpg', '/u/b.jpg']);
  assert.ok(out.length < 700);
  assert.equal(clipKeepingAttachments('短', 600, (t) => t), '短');
});

test('提到路径要完整：x.jpg 不匹配 x.jpg.bak / x.jpg-frames，句末的点可以', () => {
  assert.equal(mentions('看 /u/x.jpg.bak', '/u/x.jpg'), false);
  assert.equal(mentions('/u/x.jpg-frames/f1.jpg', '/u/x.jpg'), false);
  assert.equal(mentions('看 /u/x.jpg。', '/u/x.jpg'), true);
  assert.equal(mentions('看 /u/x.jpg.', '/u/x.jpg'), true);
  assert.equal(mentions('`/u/x.jpg`', '/u/x.jpg'), true);
  assert.equal(replacePaths('/u/x.jpg /u/x.jpg.bak /u/x.jpg', [['/u/x.jpg', '/m/x.jpg']]), '/m/x.jpg /u/x.jpg.bak /m/x.jpg');
});

test('同一路径重新登记：旧副本和复制记录作废', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-test-'));
  try {
    const s = new UploadStore(dir);
    const rec = { acc: 'a', path: '/u/x.jpg', machineKey: 'a:desk', projectId: 'desk/chat', kind: 'image' as const, at: Date.now() };
    s.add(rec);
    s.writeBlob('a', '/u/x.jpg', Buffer.from('old'));
    s.setCopy('a', '/u/x.jpg', 'a:mac', '/m/x.jpg');
    s.add(rec);
    const r = s.get('a', '/u/x.jpg')!;
    assert.equal(s.readBlob(r), null);
    assert.equal(r.copies, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('新格式的视频行：时间线单独认出来，不当成帧；和网页写的一样', () => {
  const line = videoLine({ path: '/u/clip.mp4', duration: 25, timeline: '/u/clip-frames/时间线.md', frames: ['/u/clip-frames/f001-00m00.0s.jpg', '/u/clip-frames/f002-00m01.5s.jpg'], transcript: 'done' });
  assert.equal(line, '- 视频 `/u/clip.mp4`（时长 25 秒；时间线：`/u/clip-frames/时间线.md`；2 张帧；旁白已转文字）');
  const [a] = parseAttachments(`看${ATT_MARK}\n${line}`);
  assert.equal(a.kind, 'video');
  assert.equal(a.timeline, '/u/clip-frames/时间线.md');
  assert.deepEqual(a.frames, []);
  // 旧格式照旧
  assert.equal(videoLine({ path: '/u/a.mp4', duration: 3, frames: ['/u/f1.jpg'] }), '- 视频 `/u/a.mp4`（时长 3 秒；关键帧：`/u/f1.jpg`）');
  assert.equal(parseAttachments(msg)[1].timeline, undefined);
});

test('帧文件名带时间，能读回来；时间显示；均匀挑', () => {
  assert.equal(frameName(7, 65.34), 'f007-01m05.3s.jpg');
  assert.equal(frameName(1, 0), 'f001-00m00.0s.jpg');
  assert.equal(frameTime('/x/y-frames/f007-01m05.3s.jpg'), 65.3);
  assert.equal(frameTime('/x/frame-01.jpg'), undefined);
  assert.equal(clock(65.34), '01:05.3');
  assert.equal(clock(3725), '62:05.0');
  assert.deepEqual(spread([1, 2, 3, 4, 5, 6, 7, 8], 4), [2, 4, 6, 8]);
  assert.deepEqual(spread([1, 2], 4), [1, 2]);
});

test('登记：一批登记完再写盘；时间线能找回它的视频', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-test-'));
  try {
    const s = new UploadStore(dir);
    s.add({ acc: 'a', path: '/u/v.mp4', machineKey: 'm', projectId: 'm/p', kind: 'video', at: Date.now(), timeline: '/u/v-frames/时间线.md', frames: ['/u/v-frames/f001-00m00.0s.jpg'], modelFrames: ['/u/v-frames/f001-00m00.0s.jpg'] }, false);
    s.add({ acc: 'a', path: '/u/v-frames/时间线.md', machineKey: 'm', projectId: 'm/p', kind: 'file', at: Date.now() }, false);
    s.flush();
    const s2 = new UploadStore(dir);
    assert.equal(s2.videoOfTimeline('a', '/u/v-frames/时间线.md')?.path, '/u/v.mp4');
    assert.equal(s2.videoOfTimeline('b', '/u/v-frames/时间线.md'), undefined);
    assert.deepEqual(s2.get('a', '/u/v.mp4')?.modelFrames, ['/u/v-frames/f001-00m00.0s.jpg']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});