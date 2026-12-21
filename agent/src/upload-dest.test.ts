// 上传照 relay 定的位置存（dest，见 relay/src/upstage.ts）：先写临时文件、收完改名；重传不会弄坏已存好的；不安全的位置拒绝
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { UPLOAD_DIR, destPath, onUploadChunk } from './upload';

const DAY = '1999-01-01';
test.after(() => fs.rmSync(path.join(UPLOAD_DIR, DAY), { recursive: true, force: true }));

test('dest：照 relay 定的路径存，收完前是临时文件，回复带 ms.analyze', async () => {
  const dest = `${DAY}/101530-abcd1234-shot.png`;
  const final = path.join(UPLOAD_DIR, DAY, '101530-abcd1234-shot.png');
  assert.equal(await onUploadChunk({ t: 'upload', reqId: 'r1', name: 'shot.png', offset: 0, final: false, dest }, Buffer.from('ab')), null);
  assert.equal(fs.existsSync(final), false, '没收完不出现在正式位置');
  const r = await onUploadChunk({ t: 'upload', reqId: 'r1', name: 'shot.png', offset: 2, final: true, dest }, Buffer.from('cd'));
  assert.equal(r?.path, final);
  assert.equal(r?.kind, 'image');
  assert.equal(typeof r?.ms?.analyze, 'number');
  assert.equal(fs.readFileSync(final, 'utf8'), 'abcd');
  assert.deepEqual(fs.readdirSync(path.dirname(final)).filter((n) => n.includes('.part-')), []);
  // 同一个文件重传：另一个临时文件，收完覆盖成新内容；半路断掉的那次不会删掉已存好的
  await onUploadChunk({ t: 'upload', reqId: 'r2', name: 'shot.png', offset: 0, final: false, dest }, Buffer.from('zz'));
  await assert.rejects(onUploadChunk({ t: 'upload', reqId: 'r2', name: 'shot.png', offset: 9, final: true, dest }, Buffer.from('x')));
  assert.equal(fs.readFileSync(final, 'utf8'), 'abcd');
});

test('destPath：拒绝 ..、绝对路径、奇怪字符', () => {
  for (const bad of ['../x.png', '/etc/passwd', 'a/../../b', 'a\\b.png', '', 'a/b/c/d.png', 'a/<b>.png'])
    assert.throws(() => destPath(bad), /保存位置不对/, bad);
  assert.equal(destPath('2026-12-13/视频.mp4'), path.join(UPLOAD_DIR, '2026-12-13', '视频.mp4'));
});
