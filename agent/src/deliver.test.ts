// 工人交成品：路径检查、快照、压缩：npx tsx --test src/deliver.test.ts（在 agent 目录下）
// 后面几条要 ffmpeg（找不到就跳过；可用 FFMPEG_PATH 指定）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DELIVER, DELIVER_DIR, GIF_KEEP, checkDeliverable, prepareDeliverables, pruneDeliverables, queuePlayable } from './deliver';
import { findFfmpeg } from './preview';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deliver-')));
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

test('只收工作目录里的图片 / 视频', () => {
  const root = tmp();
  const ws = path.join(root, 'ws');
  fs.mkdirSync(path.join(ws, 'out'), { recursive: true });
  fs.mkdirSync(path.join(ws, '.git'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'out/a.png'), PNG);
  fs.writeFileSync(path.join(ws, '.git/x.png'), PNG);
  fs.writeFileSync(path.join(ws, 'out/a.svg'), '<svg/>');
  fs.writeFileSync(path.join(ws, 'out/a.exe'), 'x');
  fs.writeFileSync(path.join(ws, 'out/empty.png'), '');
  fs.writeFileSync(path.join(root, 'secret.png'), PNG);
  // Windows 没开开发者模式时普通用户建不了符号链接：那就跳过这一条
  let canLink = true;
  try {
    fs.symlinkSync(path.join(root, 'secret.png'), path.join(ws, 'out/link.png'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
    canLink = false;
  }

  assert.deepEqual(checkDeliverable(ws, 'out/a.png'), { file: path.join(ws, 'out/a.png'), kind: 'image' });
  assert.equal(checkDeliverable(ws, path.join(ws, 'out/a.png')).kind, 'image', '绝对路径也行');
  assert.throws(() => checkDeliverable(ws, '../secret.png'), /工作目录/);
  assert.throws(() => checkDeliverable(ws, path.join(root, 'secret.png')), /工作目录/);
  if (canLink) assert.throws(() => checkDeliverable(ws, 'out/link.png'), /工作目录/, '符号链接指到外面');
  assert.throws(() => checkDeliverable(ws, '.git/x.png'), /\.git/);
  assert.throws(() => checkDeliverable(ws, 'out/a.svg'), /SVG/);
  assert.throws(() => checkDeliverable(ws, 'out/a.exe'), /图片或视频/);
  assert.throws(() => checkDeliverable(ws, 'out/none.png'), /不存在/);
  assert.throws(() => checkDeliverable(ws, 'out/empty.png'), /空/);
  assert.throws(() => checkDeliverable(ws, 'out'), /不是文件/);
});

test('快照目录：超过保留天数、超过总量的删掉（先删旧的）', () => {
  const root = tmp();
  const mk = (day: string, g: string, size: number, ageDays: number) => {
    const d = path.join(root, day, g);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'f'), Buffer.alloc(size));
    const t = new Date(Date.now() - ageDays * 86400_000);
    fs.utimesSync(d, t, t);
  };
  mk('2026-10-01', 'old', 10, 40);
  mk('2026-12-01', 'a', 10, 5);
  mk('2026-12-02', 'b', 10, 4);
  pruneDeliverables(root);
  assert.ok(!fs.existsSync(path.join(root, '2026-10-01')), '过期的连日期目录一起删');
  assert.ok(fs.existsSync(path.join(root, '2026-12-01/a')));
  const max = DELIVER.dirMax;
  DELIVER.dirMax = 15;
  try {
    pruneDeliverables(root);
  } finally {
    DELIVER.dirMax = max;
  }
  assert.ok(!fs.existsSync(path.join(root, '2026-12-01/a')), '超量删旧的');
  assert.ok(fs.existsSync(path.join(root, '2026-12-02/b')));
});

const hasFfmpeg = !!findFfmpeg();

test('图片、视频：快照、封面、帧和时间线、压缩版（H.264 MP4）；重复的只算一次；一次最多 20 件', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const ws = tmp();
  const ff = findFfmpeg()!;
  const run = (args: string[]) => assert.equal(spawnSync(ff, ['-y', '-loglevel', 'error', ...args]).status, 0);
  run(['-f', 'lavfi', '-i', 'nullsrc=s=2400x1200,geq=random(1)*255:128:128', '-frames:v', '1', path.join(ws, 'big.png')]);
  run(['-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=1', '-frames:v', '1', path.join(ws, 'small.png')]);
  // webm（VP9）：iPhone 老版本放不了，要转成 MP4
  run(['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25:duration=3', '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-c:v', 'libvpx-vp9', '-b:v', '200k', '-c:a', 'libopus', '-shortest', path.join(ws, 'clip.webm')]);
  fs.copyFileSync(path.join(ws, 'small.png'), path.join(ws, 'same.png'));

  const sid = `test-${process.pid}`;
  const r = await prepareDeliverables(ws, sid, [
    { path: 'big.png', caption: '大图' },
    { path: 'small.png' },
    { path: 'same.png' },
    { path: 'clip.webm', caption: '录屏' },
    { path: '../x.png' },
  ]);
  try {
    assert.equal(r.items.length, 3, JSON.stringify(r));
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0], /x\.png：只能查看工作目录里的文件/);
    const [big, small, vid] = r.items;
    assert.ok(big.path!.startsWith(DELIVER_DIR), '快照在 deliverables 目录');
    assert.match(big.path!, /image\.jpg$/, '大图压成 JPEG');
    assert.equal(big.caption, '大图');
    assert.equal(big.name, 'big.png');
    assert.match(small.path!, /image\.png$/, '小图原样');
    assert.equal(vid.kind, 'video');
    assert.equal(vid.width, 640);
    assert.ok(vid.duration! >= 2.9 && vid.duration! <= 3.2);
    assert.ok(fs.statSync(vid.poster!).size > 0, '封面');
    assert.ok(vid.frames!.length > 0 && vid.modelFrames!.length > 0, '帧');
    assert.ok(fs.readFileSync(vid.timeline!, 'utf8').length > 0, '时间线');
    // 压缩版在后台：等它压完
    await queuePlayable(vid.path!, vid.play!);
    const probe = spawnSync(ff, ['-hide_banner', '-i', vid.play!]).stderr.toString();
    assert.match(probe, /Video: h264/);
    assert.match(probe, /Audio: aac/);
    // moov 在前面（边下边播）
    const head = fs.readFileSync(vid.play!).subarray(0, 4096).toString('latin1');
    assert.ok(head.indexOf('moov') >= 0 && head.indexOf('moov') < head.indexOf('mdat') || head.indexOf('mdat') < 0, 'faststart');

    const many = await prepareDeliverables(ws, sid, Array.from({ length: 21 }, () => ({ path: 'small.png' })));
    assert.equal(many.items.length, 1);
    assert.match(many.errors[0], /一次最多交 20 件/);
  } finally {
    for (const it of r.items) fs.rmSync(path.dirname(it.path!), { recursive: true, force: true });
  }
});

test('GIF 动图原样留（网页里会动），不压成静态 JPEG', async () => {
  const ws = tmp();
  // 只有文件头是 GIF，超过普通图片“原样留”的 300KB
  fs.writeFileSync(path.join(ws, 'anim.gif'), Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(400 * 1024, 1)]));
  const r = await prepareDeliverables(ws, `gif-${process.pid}`, [{ path: 'anim.gif' }]);
  try {
    assert.equal(r.items.length, 1, JSON.stringify(r));
    const [g] = r.items;
    assert.match(g.path!, /image\.gif$/, 'GIF 原样留');
    assert.ok(fs.readFileSync(g.path!).equals(fs.readFileSync(path.join(ws, 'anim.gif'))), '内容不变');
    assert.equal(g.still, undefined, '模型能直接看的不另截图');
  } finally {
    for (const it of r.items) fs.rmSync(path.dirname(it.path!), { recursive: true, force: true });
  }
});

test('大 GIF：原样留给网页，另截第一帧（still）给负责 AI 看', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const ws = tmp();
  const ff = findFfmpeg()!;
  // 随机噪点动图压不小，能超过模型的图片上限（3.5MB）
  assert.equal(spawnSync(ff, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'nullsrc=s=640x640:rate=10,geq=random(1)*255:random(2)*255:random(3)*255', '-frames:v', '20', path.join(ws, 'big.gif')]).status, 0);
  const size = fs.statSync(path.join(ws, 'big.gif')).size;
  assert.ok(size > 3.5 * 1024 * 1024 && size <= GIF_KEEP, `测试 GIF 大小 ${size}`);
  const r = await prepareDeliverables(ws, `gif-${process.pid}`, [{ path: 'big.gif' }]);
  try {
    const [g] = r.items;
    assert.match(g.path!, /image\.gif$/, '还是原 GIF');
    assert.equal(fs.statSync(g.path!).size, size);
    assert.match(g.still!, /still\.jpg$/);
    assert.equal(fs.readFileSync(g.still!).subarray(0, 2).toString('hex'), 'ffd8', 'still 是 JPEG');
  } finally {
    for (const it of r.items) fs.rmSync(path.dirname(it.path!), { recursive: true, force: true });
  }
});

test('大 GIF 截不出第一帧（文件坏了）：照样交 GIF，只是没有 still', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const ws = tmp();
  fs.writeFileSync(path.join(ws, 'broken.gif'), Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(4 * 1024 * 1024, 7)]));
  const r = await prepareDeliverables(ws, `gif-${process.pid}`, [{ path: 'broken.gif' }]);
  try {
    assert.equal(r.items.length, 1, JSON.stringify(r));
    assert.match(r.items[0].path!, /image\.gif$/);
    assert.equal(r.items[0].still, undefined);
  } finally {
    for (const it of r.items) fs.rmSync(path.dirname(it.path!), { recursive: true, force: true });
  }
});

test('办公文件快照保留原件，拒绝隐藏目录、密钥、超大文件', async () => {
  const ws = tmp();
  fs.mkdirSync(path.join(ws, '.private'));
  const names = ['答辩.PPTX', '附件.pdf', '清单.xlsx', '总结.docx', '.private/a.pdf', '.a.txt', 'token.txt', 'id_rsa.txt', 'large.pdf'];
  for (const name of names) fs.writeFileSync(path.join(ws, name), name);
  fs.truncateSync(path.join(ws, 'large.pdf'), 100 * 1024 * 1024 + 1);
  const r = await prepareDeliverables(ws, `office${process.pid}`, names.map(path => ({ path })));
  assert.deepEqual(r.items.map(x => x.name), names.slice(0, 4));
  assert.equal(r.errors.length, 5);
  assert.match(r.errors.at(-1)!, /100MB/);
  for (const x of r.items) {
    assert.equal(x.kind, 'file');
    fs.unlinkSync(path.join(ws, x.name));
    assert.equal(fs.readFileSync(x.path!, 'utf8'), x.name);
    fs.rmSync(path.dirname(x.path!), { recursive: true });
  }
  fs.rmSync(ws, { recursive: true });
});
