import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeMp4Meta, sniffDirectVideo } from './mp4meta';

function box(type: string, body: Buffer): Buffer {
  const b = Buffer.alloc(8 + body.length);
  b.writeUInt32BE(b.length, 0);
  b.write(type, 4, 4, 'latin1');
  body.copy(b, 8);
  return b;
}

function makeFakeMp4(o: { width: number; height: number; durationSec: number; moovAtEnd?: boolean }): Buffer {
  const ftyp = box('ftyp', Buffer.from('isom\x00\x00\x02\x00isommp41', 'latin1'));
  const mvhdBody = Buffer.alloc(100);
  mvhdBody.writeUInt32BE(1000, 12); // timescale = 1000
  mvhdBody.writeUInt32BE(Math.round(o.durationSec * 1000), 16);
  const tkhdBody = Buffer.alloc(84);
  tkhdBody.writeUInt32BE(o.width << 16, 76);
  tkhdBody.writeUInt32BE(o.height << 16, 80);
  const moov = box('moov', Buffer.concat([box('mvhd', mvhdBody), box('trak', box('tkhd', tkhdBody))]));
  const mdat = box('mdat', Buffer.alloc(64, 0xaa));
  return o.moovAtEnd ? Buffer.concat([ftyp, mdat, moov]) : Buffer.concat([ftyp, moov, mdat]);
}

test('sniffDirectVideo 识别标准 MP4 / WebM，拒绝损坏或纯音频文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp4meta-'));
  try {
    const mp4 = path.join(dir, 'demo.mp4');
    fs.writeFileSync(mp4, makeFakeMp4({ width: 1280, height: 720, durationSec: 12.4 }));
    assert.equal(sniffDirectVideo(mp4), 'video/mp4');

    const webm = path.join(dir, 'demo.webm');
    fs.writeFileSync(webm, Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]));
    assert.equal(sniffDirectVideo(webm), 'video/webm');

    const bad = path.join(dir, 'bad.mp4');
    fs.writeFileSync(bad, Buffer.from('not a real video file'));
    assert.equal(sniffDirectVideo(bad), undefined);

    const m4a = path.join(dir, 'audio.mp4');
    fs.writeFileSync(m4a, box('ftyp', Buffer.from('M4A \x00\x00\x00\x00', 'latin1')));
    assert.equal(sniffDirectVideo(m4a), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('probeMp4Meta 解析 moov 前置与后置的 MP4 时长与分辨率', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp4meta-'));
  try {
    const f1 = path.join(dir, 'faststart.mp4');
    fs.writeFileSync(f1, makeFakeMp4({ width: 1920, height: 1080, durationSec: 25.3, moovAtEnd: false }));
    assert.deepEqual(probeMp4Meta(f1), { duration: 25.3, width: 1920, height: 1080 });

    const f2 = path.join(dir, 'endmoov.mp4');
    fs.writeFileSync(f2, makeFakeMp4({ width: 720, height: 1280, durationSec: 8.5, moovAtEnd: true }));
    assert.deepEqual(probeMp4Meta(f2), { duration: 8.5, width: 720, height: 1280 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
