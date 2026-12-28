// 针对同事内测 3 个高频毛刺的 agent 侧单测：
// 1) LoginWatch.sync + ClaudeAccounts.recheck('cred') 不伪造 loginOkAt，避免失败 CLI 改写凭据引起登录状态抖动
// 2) peerAwenSpec 支持 trigger='habits'（含普通习惯回看 / needsOrder / review）
// 3) 缺少 ffmpeg 时：标准 MP4 直接交付（prepareDeliverables / prepareSend）并提取时长和分辨率，损坏或不支持格式清晰报错
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from './config';

// 隔离环境和禁用 ffmpeg（须在 import preview/deliver 前）
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-glitches-'));
process.env.HOME = process.env.USERPROFILE = tmpHome;
process.env.ERRAND_SECRETS_DIR = path.join(tmpHome, 'secrets');
process.env.ERRAND_HOME = path.join(tmpHome, 'errand');
process.env.FFMPEG_PATH = path.join(tmpHome, 'no-such-ffmpeg');
process.env.PATH = path.join(tmpHome, 'empty-bin');
fs.mkdirSync(process.env.PATH, { recursive: true });

const { ClaudeAccounts } = await import('./accounts');
const { LoginWatch } = await import('./loginwatch');
const { peerAwenSpec } = await import('./peer-awen');
const { prepareDeliverables } = await import('./deliver');
const { prepareSend } = await import('./sendfiles');
const { findFfmpeg } = await import('./preview');

function box(type: string, body: Buffer): Buffer {
  const b = Buffer.alloc(8 + body.length);
  b.writeUInt32BE(b.length, 0);
  b.write(type, 4, 4, 'latin1');
  body.copy(b, 8);
  return b;
}

function makeFakeMp4(width: number, height: number, durationSec: number): Buffer {
  const ftyp = box('ftyp', Buffer.from('isom\x00\x00\x02\x00isommp41', 'latin1'));
  const mvhdBody = Buffer.alloc(100);
  mvhdBody.writeUInt32BE(1000, 12);
  mvhdBody.writeUInt32BE(Math.round(durationSec * 1000), 16);
  const tkhdBody = Buffer.alloc(84);
  tkhdBody.writeUInt32BE(width << 16, 76);
  tkhdBody.writeUInt32BE(height << 16, 80);
  const moov = box('moov', Buffer.concat([box('mvhd', mvhdBody), box('trak', box('tkhd', tkhdBody))]));
  const mdat = box('mdat', Buffer.alloc(128, 0x55));
  return Buffer.concat([ftyp, moov, mdat]);
}

test('LoginWatch.sync 同步失败运行后的凭据指纹，且 recheck("cred") 不伪造 loginOkAt', async () => {
  let cred = 'v1';
  const calls: (string | undefined)[] = [];
  let now = 10_000;
  const watch = new LoginWatch(() => [{
    key: 'claude:default',
    mark: () => ({ who: 'u1', cred }),
    check: async (c) => { calls.push(c); return true; },
  }], () => now);
  await watch.tick(); // 初始记录 v1

  // 模拟 Claude 跑活报登录失效的同时 CLI 改写了凭据为 v2
  const ca = new ClaudeAccounts({ projects: [] } as unknown as AgentConfig);
  (ca as any).auth = { status: async () => ({ auth: 'signed_in' }) };
  ca.onLoginFail = (id) => { void watch.sync(`claude:${id}`); };
  await assert.rejects(ca.run('opus', new AbortController().signal, async (_a, att) => {
    cred = 'v2';
    att.observe({ type: 'assistant', error: 'authentication_failed' } as any);
    throw new Error('fail');
  }));
  await Promise.resolve();

  // 下一次 tick 不应把刚才失败运行自己改写的凭据当成外部重新登录
  now += 60_000;
  await watch.tick();
  assert.deepEqual(calls, [], '失败运行自带的凭据变化不应触发 recheck');
  assert.ok(ca.info().profiles[0].loginFailedAt, '仍保持 loginFailedAt');

  // 若之后真的发生外部 cred 变化：解除阻塞允许重试，但不伪造 loginOkAt
  await ca.recheck('default', 'cred');
  const p = ca.info().profiles[0];
  assert.equal(p.loginFailedAt, undefined);
  assert.equal(p.loginOkAt, undefined, 'cred 变化不直接伪造 loginOkAt');

  // 换账号（who）才写入 loginOkAt
  await ca.recheck('default', 'who');
  assert.ok(ca.info().profiles[0].loginOkAt, 'who 变化（换号/新登）写入 loginOkAt');
});

test('peerAwenSpec 支持 trigger=habits 及 needsOrder/review 变体', () => {
  const s1 = peerAwenSpec({ trigger: 'habits', prompt: '{"rules":[]}' });
  assert.equal(s1.tools.length, 0);
  assert.ok(s1.system.includes('规矩'));

  const s2 = peerAwenSpec({ trigger: 'habits', prompt: '{"needsOrder":true,"lines":[]}' });
  assert.equal(s2.tools.length, 0);
  assert.notEqual(s2.system, s1.system, 'needsOrder 使用专属排序提示词');

  const s3 = peerAwenSpec({ trigger: 'habits', prompt: '{"review":true,"items":[]}' });
  assert.equal(s3.tools.length, 0);
  assert.notEqual(s3.system, s1.system, 'review 使用专属复盘提示词');
});

test('无 ffmpeg 时：标准 MP4 验收视频可直接交付和发送，损坏/非直播格式清晰报错', async () => {
  assert.equal(findFfmpeg(), null, '测试环境应为无 ffmpeg');
  const ws = fs.mkdtempSync(path.join(tmpHome, 'ws-'));
  try {
    const mp4 = path.join(ws, 'demo.mp4');
    fs.writeFileSync(mp4, makeFakeMp4(1280, 720, 18.6));
    const bad = path.join(ws, 'broken.mp4');
    fs.writeFileSync(bad, Buffer.from('corrupted mp4 bytes'));
    const mkv = path.join(ws, 'raw.mkv');
    fs.writeFileSync(mkv, Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03, 0x04]));

    const r = await prepareDeliverables(ws, 'sess-noff', [
      { path: 'demo.mp4', caption: '验收录屏' },
      { path: 'broken.mp4' },
      { path: 'raw.mkv' },
    ]);
    assert.equal(r.items.length, 1);
    const it = r.items[0];
    assert.equal(it.kind, 'video');
    assert.equal(it.caption, '验收录屏');
    assert.ok(it.path && fs.existsSync(it.path));
    assert.equal(it.play, it.path, '无 ffmpeg 时 play 直接指向原 MP4 快照');
    assert.equal(it.poster, undefined);
    assert.equal(it.width, 1280);
    assert.equal(it.height, 720);
    assert.equal(it.duration, 18.6);
    assert.equal(r.errors.length, 2);
    assert.match(r.errors[0], /标准 MP4/);
    assert.match(r.errors[1], /标准 MP4/);

    // prepareSend（post_message 发文件）无 ffmpeg 时也按 video 直传 MP4
    const sent = await prepareSend({ projects: [{ id: 'p', name: 'p', path: ws }] }, [{ path: mp4, caption: '直传' }], [ws]);
    assert.equal(sent.errors.length, 0);
    assert.equal(sent.items.length, 1);
    assert.equal(sent.items[0].kind, 'video');
    assert.equal(sent.items[0].play, sent.items[0].path);
    assert.equal(sent.items[0].duration, 18.6);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test.after(() => {
  fs.rmSync(tmpHome, { recursive: true, force: true });
});
