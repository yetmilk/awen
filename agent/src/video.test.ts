// 视频时间线（挑帧、闪动 / 静止、时间线.md）：npx tsx --test src/video.test.ts（在 agent 目录下）
// 后面几条要 ffmpeg（找不到就跳过；可用 FFMPEG_PATH 指定）；转文字另见 scripts/check-video.ts。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MotionScanner, STORE_MAX, analyzeVideo, buildTimeline, selectFrames, type FrameEvent } from './video';
import { findFfmpeg } from './preview';

const W = 64;
const solid = (v: number) => new Uint8Array(W * W).fill(v);
/** 在 v 底色上画一块 size×size 的方块 */
const box = (v: number, size: number, c = 255) => {
  const f = solid(v);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) f[y * W + x] = c;
  return f;
};

function scan(frames: Uint8Array[], fps = 30) {
  const s = new MotionScanner(fps);
  for (const f of frames) s.push(f);
  s.finish();
  return s;
}
const repeat = (f: Uint8Array, sec: number, fps = 30) => Array.from({ length: Math.round(sec * fps) }, () => f);

test('画面变化取停稳后的样子；闪一下又变回去算闪动；2 秒以上不变算静止', () => {
  const A = solid(0);
  const B = box(0, 40); // 变了一大块
  const C = solid(255);
  const s = scan([...repeat(A, 2.5), ...repeat(B, 1.5), ...repeat(C, 0.2), ...repeat(B, 3)]);
  const types = s.events.map((e) => `${e.type}@${e.t.toFixed(1)}`);
  assert.equal(s.events[0].type, 'start');
  const change = s.events.find((e) => e.type === 'change');
  assert.ok(change && change.t >= 2.5 && change.t < 2.9, types.join(' '));
  const flash = s.events.find((e) => e.type === 'flash');
  assert.ok(flash && flash.t >= 4 && flash.t < 4.25, types.join(' '));
  assert.match(flash.note!, /变回原样/);
  // 闪动之后画面和原来一样：不再算一次变化
  assert.equal(s.events.filter((e) => e.type === 'change').length, 1, types.join(' '));
  // 开头 2.5 秒、闪动后约 2.8 秒没变；中间 1.5 秒不够 2 秒
  assert.equal(s.stills.length, 2, JSON.stringify(s.stills));
  assert.ok(s.stills[0].from === 0 && s.stills[0].to > 2.4);
  assert.ok(s.stills[1].from > 4.1 && s.stills[1].to > 7);
});

test('鼠标那么小的移动不算变化', () => {
  const frames: Uint8Array[] = [];
  for (let i = 0; i < 90; i++) {
    const f = solid(30);
    f[(i % 60) + 10 * W] = 255; // 一个像素在动
    frames.push(f);
  }
  const s = scan(frames);
  assert.deepEqual(s.events.map((e) => e.type), ['start']);
});

test('一直在动（滚动 / 动画）：变了一大块就取一张，至少隔 1 秒', () => {
  const frames: Uint8Array[] = [];
  for (let i = 0; i < 300; i++) {
    const f = new Uint8Array(W * W);
    for (let k = 0; k < f.length; k++) f[k] = ((k % W) * 8 + i * 6) & 255; // 条纹一直在移
    frames.push(f);
  }
  const s = scan(frames);
  const ts = s.events.map((e) => e.t);
  assert.ok(s.events.length >= 4 && s.events.length <= 12, ts.join(' '));
  for (let k = 1; k < ts.length - 1; k++) assert.ok(ts[k] - ts[k - 1] >= 0.99, ts.join(' '));
});

test('画面慢慢变（每帧变得很少）：每 3 秒补一张；完全不变时不补', () => {
  const frames: Uint8Array[] = [];
  for (let i = 0; i < 300; i++) {
    const f = solid(0);
    for (let k = 0; k < Math.min(W * W, i * 2); k++) f[k] = 255; // 每帧多亮 2 个像素
    frames.push(f);
  }
  const fills = scan(frames).events.filter((e) => e.type === 'fill').map((e) => e.t);
  assert.ok(fills.length >= 2, fills.join(' '));
  for (let k = 1; k < fills.length; k++) assert.ok(fills[k] - fills[k - 1] >= 2.99);
  assert.equal(scan(repeat(solid(9), 10)).events.filter((e) => e.type === 'fill').length, 0);
});

test('挑帧：最多 max 张，开头、闪动优先，铺满整段，按时间排', () => {
  const ev: FrameEvent[] = [{ t: 0, i: 0, type: 'start', score: 1 }];
  for (let k = 1; k < 300; k++) ev.push({ t: k * 0.4, i: k * 12, type: k === 150 ? 'flash' : 'fill', score: 0 });
  const out = selectFrames(ev, STORE_MAX, 120);
  assert.equal(out.length, STORE_MAX);
  assert.ok(out.some((e) => e.type === 'flash') && out[0].type === 'start');
  assert.ok(out.at(-1)!.t > 110, '铺到结尾');
  for (let k = 1; k < out.length; k++) assert.ok(out[k].t > out[k - 1].t);
  assert.equal(selectFrames(ev.slice(0, 5), 40, 2).length, 5);
});

test('时间线：帧、静止、旁白按时间排，★ 标给模型看的', () => {
  const md = buildTimeline({
    name: 'clip.mp4',
    duration: 12.3,
    scanned: 369,
    frames: [
      { file: 'f001-00m00.0s.jpg', t: 0, type: 'start', model: true },
      { file: 'f002-00m05.0s.jpg', t: 5, type: 'flash', note: '约 0.2 秒后变回原样', model: true },
      { file: 'f003-00m09.0s.jpg', t: 9, type: 'fill', model: false },
    ],
    stills: [{ from: 6, to: 8.5 }],
    transcript: 'done',
    segments: [{ start: 4.2, end: 6.1, text: '这里闪了一下' }],
  });
  const lines = md.split('\n').filter((l) => l.startsWith('- 0'));
  assert.deepEqual(lines, [
    '- 00:00.0 ★帧 `f001-00m00.0s.jpg`（开头）',
    '- 00:04.2–00:06.1 🗣 这里闪了一下',
    '- 00:05.0 ★帧 `f002-00m05.0s.jpg`（闪动，约 0.2 秒后变回原样）',
    '- 00:06.0–00:08.5 ⏸ 画面 2.5 秒没有变化',
    '- 00:09.0 帧 `f003-00m09.0s.jpg`（补帧）',
  ]);
  assert.match(md, /存了 3 张.*标 ★ 的 2 张/);
  assert.match(md, /旁白：已转成文字/);
});

// ---------- 用 ffmpeg 生成的真视频 ----------

const ff = findFfmpeg();

function makeVideo(file: string, audio: boolean) {
  // 0–3 秒红；3 秒起蓝；5.0–5.2 秒白屏闪一下；之后不动到 9 秒
  const vf = "drawbox=x=0:y=0:w=iw:h=ih:color=blue:t=fill:enable='gte(t,3)',drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='between(t,5,5.18)'";
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=640x360:r=30:d=9', ...(audio ? ['-f', 'lavfi', '-i', 'sine=f=440:d=9'] : []), '-vf', vf, '-pix_fmt', 'yuv420p', ...(audio ? ['-shortest'] : []), file];
  const r = spawnSync(ff!, args);
  assert.equal(r.status, 0, r.stderr?.toString());
}

test('真视频：挑出变化、闪动、静止，帧文件带时间，时间线写在帧文件夹里', { skip: !ff && '没有 ffmpeg' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-test-'));
  try {
    const file = path.join(dir, 'demo.mp4');
    makeVideo(file, true);
    const v = await analyzeVideo(file, { whisper: null });
    assert.equal(v.duration, 9);
    assert.equal(v.transcript, 'unavailable');
    assert.ok(v.frames.length >= 3 && v.frames.length <= 8, v.frames.join('\n'));
    assert.deepEqual(v.modelFrames, v.frames);
    assert.ok(v.frames.every((f) => fs.existsSync(f) && path.dirname(f) === path.join(dir, 'demo-frames')));
    assert.equal(v.timeline, path.join(dir, 'demo-frames', '时间线.md'));
    const md = fs.readFileSync(v.timeline, 'utf8');
    assert.match(md, /00:03\.\d ★帧 `f\d{3}-00m03\.\ds\.jpg`（画面变化）/);
    assert.match(md, /00:05\.\d ★帧 `f\d{3}-00m05\.\ds\.jpg`（闪动/);
    assert.match(md, /⏸ 画面 [3-4]\.\d 秒没有变化/);
    assert.match(md, /这台电脑没装转文字/);
    // 闪动那一帧真的是白屏（JPEG 存的，看平均亮度）
    const flash = v.frames.find((f) => /-00m05\.\ds\.jpg$/.test(f))!;
    const raw = spawnSync(ff!, ['-hide_banner', '-loglevel', 'error', '-i', flash, '-vf', 'scale=8:8,format=gray', '-f', 'rawvideo', '-']).stdout;
    assert.ok(raw.reduce((a: number, b: number) => a + b, 0) / raw.length > 200, '闪动帧应该是白的');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('真视频：没有声音时说明没有声音', { skip: !ff && '没有 ffmpeg' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-test-'));
  try {
    const file = path.join(dir, 'mute.mp4');
    makeVideo(file, false);
    const v = await analyzeVideo(file, { whisper: null });
    assert.equal(v.transcript, 'no_audio');
    assert.match(fs.readFileSync(v.timeline, 'utf8'), /视频没有声音/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
