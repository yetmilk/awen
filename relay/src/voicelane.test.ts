import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { VOICE_PARALLEL_FEATURE } from '../../shared/protocol';
import { LiveKitCallSession } from './livekitcall';
import { UserTurnStore } from './userturn';
import { allSupRounds, canPreemptForVoice, clearSupRound, findSupRound, isSupRoundActive, voiceLaneDecision, type LaneRoundLike } from './voicelane';
import { formatVoiceTimingLine, VoiceTimings, type VoiceTurnRecord } from './voicetiming';

const mkRound = (over: Partial<LaneRoundLike> = {}): LaneRoundLike => ({
  id: 'r1',
  trigger: 'user',
  machineKey: 'acc:m1',
  ...over,
});

test('voicelane：主通道与语音通道读写、查找与清理互不干扰', () => {
  const main = mkRound({ id: 'main-1', background: true });
  const voice = mkRound({ id: 'voice-1', voiceCall: true });
  const st = { round: main, voiceRound: voice };

  assert.deepEqual(allSupRounds(st).map((r) => r.id), ['main-1', 'voice-1']);
  assert.equal(findSupRound(st, 'main-1'), main);
  assert.equal(findSupRound(st, 'voice-1'), voice);
  assert.equal(findSupRound(st, 'missing'), undefined);
  assert.equal(isSupRoundActive(st, main), true);
  assert.equal(isSupRoundActive(st, voice), true);

  assert.equal(clearSupRound(st, voice), true);
  assert.equal(st.voiceRound, undefined);
  assert.equal(st.round, main);
  assert.equal(isSupRoundActive(st, voice), false);
  assert.equal(isSupRoundActive(st, main), true);
});

test('voiceLaneDecision：新版电脑端/跨机器直接并行，旧版同机无副作用后台轮让路、有副作用或普通聊天等待', () => {
  const bgClean = mkRound({ id: 'bg1', background: true, machineKey: 'acc:m1' });
  const bgWorked = mkRound({ id: 'bg2', background: true, machineKey: 'acc:m1', worked: true });
  const bgPosted = mkRound({ id: 'bg3', background: true, machineKey: 'acc:m1', posted: true });
  const consolidate = mkRound({ id: 'c1', trigger: 'consolidate', machineKey: 'acc:m1' });
  const chat = mkRound({ id: 'u1', background: false, machineKey: 'acc:m1' });

  assert.equal(canPreemptForVoice(bgClean), true);
  assert.equal(canPreemptForVoice(consolidate), true);
  assert.equal(canPreemptForVoice(bgWorked), false);
  assert.equal(canPreemptForVoice(bgPosted), false);
  assert.equal(canPreemptForVoice(chat), false);

  // 无主通道在跑 -> run
  assert.equal(voiceLaneDecision(undefined, { key: 'acc:m1', features: [] }), 'run');
  // 新版电脑端（带 voice_parallel）-> 无论后台还是普通聊天均并行 run
  assert.equal(voiceLaneDecision(bgWorked, { key: 'acc:m1', features: [VOICE_PARALLEL_FEATURE] }), 'run');
  assert.equal(voiceLaneDecision(chat, { key: 'acc:m1', features: [VOICE_PARALLEL_FEATURE] }), 'run');
  // 跨机器或借用 peer -> run
  assert.equal(voiceLaneDecision(chat, { key: 'acc:m2', features: [] }), 'run');
  assert.equal(voiceLaneDecision(chat, undefined), 'run');
  // 旧版电脑端同机：干净后台轮/整理记忆 -> preempt；已有副作用/普通聊天 -> wait
  assert.equal(voiceLaneDecision(bgClean, { key: 'acc:m1', features: ['secretary'] }), 'preempt');
  assert.equal(voiceLaneDecision(consolidate, { key: 'acc:m1', features: ['secretary'] }), 'preempt');
  assert.equal(voiceLaneDecision(bgWorked, { key: 'acc:m1', features: ['secretary'] }), 'wait');
  assert.equal(voiceLaneDecision(chat, { key: 'acc:m1', features: ['secretary'] }), 'wait');
});

test('UserTurnStore：双通道并行 inflight 按 seq 合并与单独结清，重启后两条都不丢', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-ut-lane-'));
  const file = path.join(dir, 'userturns.json');
  try {
    const u1 = new UserTurnStore(file, 1000);
    u1.begin('acc', [{ seq: 10, fails: 0, misses: 0, at: 1000 }], 1000);
    u1.begin('acc', [{ seq: 11, fails: 0, misses: 0, at: 1200 }], 1200);
    // 语音通道先完成 seq=11，主通道 seq=10 仍在 inflight
    u1.finish('acc', [11], { redo: [] });

    // 模拟 relay 此时重启：seq=10 应自动进入 redo，seq=11 不重复进入
    const u2 = new UserTurnStore(file, 2000);
    assert.deepEqual(u2.redo('acc').map((x) => x.seq), [10]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('VoiceTimings：LiveKit 完整打点（排队/识别/首字/热进程/续聊/TTS/首声/卡顿/异常/取消）且仅落盘一次', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-vt-lk-'));
  let clock = 1_700_000_000_000;
  const logs: string[] = [];
  try {
    const vt = new VoiceTimings(dir, () => clock, (l) => logs.push(l));
    const readRows = () =>
      fs
        .readFileSync(path.join(dir, 'voice.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as VoiceTurnRecord);

    // 1. 正常轮：先 playbackDone 后 awenDone -> 等两者都完才落盘一次
    vt.begin('acc1', 'lk-turn-1', { channel: 'livekit', call: true, direct: true, ext: 'pcm', durSec: 2.1, bytes: 67200, asrStream: true, vadMs: 650, asrWaitMs: 180 });
    vt.markAsr('lk-turn-1', { asrMs: 2100, asrEngine: 'cloud', asrStream: true, asrOpenMs: 90, asrAfterEndMs: 160, textLen: 12, ok: true });
    vt.markDelivered('lk-turn-1');
    clock += 45; // 45ms 排队
    vt.bindRound('acc1', 'lk-turn-1', 'round-1');
    clock += 900;
    vt.markAwenFirst('round-1', 'stream');
    clock += 320;
    vt.markLiveKitPlayback('lk-turn-1', { ttsFirstMs: 280, ttsEngine: 'volc', e2eFirstAudioMs: 2095, streamed: true });
    vt.markLiveKitPlayback('lk-turn-1', { maxGapMs: 420, done: true });
    assert.equal(logs.length, 0, 'Awen 未结束前暂不落盘');

    clock += 500;
    vt.markAwenDone('round-1', { ok: true, engine: 'gemini', model: 'gemini-4-carbon-low', warm: true, continued: true, inputChars: 850 });
    assert.equal(logs.length, 1, 'Awen 与播放均完成后落盘一次');
    assert.ok(logs[0].includes('LiveKit'), '日志行应标明 LiveKit');
    assert.ok(logs[0].includes('排队 45ms'), '日志行应含排队耗时');
    assert.ok(logs[0].includes('热进程') && logs[0].includes('续聊'), '日志行应含热进程与续聊');

    const rows1 = readRows();
    assert.equal(rows1.length, 1);
    assert.equal(rows1[0].channel, 'livekit');
    assert.equal(rows1[0].queueMs, 45);
    assert.equal(rows1[0].vadMs, 650);
    assert.equal(rows1[0].asrWaitMs, 180);
    assert.equal(rows1[0].awenFirstMs, 945);
    assert.equal(rows1[0].awenFirstSource, 'stream');
    assert.equal(rows1[0].awenWarm, true);
    assert.equal(rows1[0].awenContinued, true);
    assert.equal(rows1[0].ttsFirstMs, 280);
    assert.equal(rows1[0].ttsEngine, 'volc');
    assert.equal(rows1[0].e2eFirstAudioMs, 2095);
    assert.equal(rows1[0].maxGapMs, 420);
    assert.equal(rows1[0].streamed, true);
    assert.equal(rows1[0].ok, true);

    // 2. 正常轮反向顺序：先 awenDone 后 playbackDone，且携带播放报错 -> 等 playbackDone 后落盘一次
    clock += 1000;
    vt.begin('acc1', 'lk-turn-2', { channel: 'livekit', call: true, direct: true, ext: 'pcm', durSec: 1.5, bytes: 48000, asrStream: true, vadMs: 520, asrWaitMs: 120 });
    vt.markAsr('lk-turn-2', { asrMs: 1600, asrEngine: 'cloud', asrStream: true, textLen: 8, ok: true });
    vt.markDelivered('lk-turn-2');
    vt.bindRound('acc1', 'lk-turn-2', 'round-2');
    clock += 600;
    vt.markAwenFirst('round-2', 'post_message');
    vt.markAwenDone('round-2', { ok: true, engine: 'gemini', model: 'gemini-4-carbon-low', warm: true, continued: true });
    assert.equal(logs.length, 1, '播放未结束前暂不落盘');

    vt.markLiveKitPlayback('lk-turn-2', { ttsFirstMs: 210, ttsEngine: 'volc', e2eFirstAudioMs: 1450, streamed: false, playError: 'tts: HTTP 503' });
    vt.markLiveKitPlayback('lk-turn-2', { maxGapMs: 0, done: true });
    assert.equal(logs.length, 2);
    const rows2 = readRows();
    assert.equal(rows2.length, 2);
    assert.equal(rows2[1].queueMs, 0);
    assert.equal(rows2[1].playError, 'tts: HTTP 503');
    assert.equal(rows2[1].awenFirstSource, 'post_message');

    // 3. 打断取消轮：回填 canceled 与热进程状态
    clock += 1000;
    vt.begin('acc1', 'lk-turn-3', { channel: 'livekit', call: true, direct: true, ext: 'pcm', vadMs: 600, asrWaitMs: 140 });
    vt.markAsr('lk-turn-3', { asrMs: 1200, asrEngine: 'cloud', asrStream: true, textLen: 6, ok: true });
    vt.markDelivered('lk-turn-3');
    vt.bindRound('acc1', 'lk-turn-3', 'round-3');
    vt.markLiveKitPlayback('lk-turn-3', { canceled: 'voice_barge_in', done: true });
    vt.markAwenDone('round-3', { ok: false, error: '已取消', engine: 'gemini', model: 'gemini-4-carbon-low', warm: true, continued: true, canceled: 'barge_in' });
    const rows3 = readRows();
    assert.equal(rows3.length, 3);
    assert.equal(rows3[2].canceled, 'voice_barge_in');
    assert.equal(rows3[2].awenWarm, true);
    assert.ok(formatVoiceTimingLine(rows3[2]).includes('取消（voice_barge_in）'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LiveKitCallSession 实跑打点：流式播报、空档测算、TTS 报错与打断均写入 voice.jsonl', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-lk-sess-'));
  const timingDir = path.join(tmpDir, 'timing');
  const ttsSrv = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const txt = String(body?.req_params?.text || '');
    if (txt.includes('触发TTS失败')) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 55000001, message: 'service busy' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    const pcm20ms = Buffer.alloc(480 * 2, 7);
    await new Promise((r) => setTimeout(r, 30));
    res.write(JSON.stringify({ code: 0, data: pcm20ms.toString('base64') }) + '\n');
    await new Promise((r) => setTimeout(r, 110));
    res.write(JSON.stringify({ code: 0, data: pcm20ms.toString('base64') }) + '\n');
    res.end(JSON.stringify({ code: 20000000 }) + '\n');
  });
  await new Promise<void>((r) => ttsSrv.listen(0, '127.0.0.1', r));
  const ttsPort = (ttsSrv.address() as { port: number }).port;

  try {
    const logs: string[] = [];
    const timings = new VoiceTimings(timingDir, Date.now, (l) => logs.push(l));
    const delivered: Array<{ turnId: string; roundId: string }> = [];
    const uiMsgs: Array<Record<string, unknown>> = [];
    let capturedFrames = 0;

    const sess = new LiveKitCallSession(
      'awen-test-room',
      'acc-lk',
      'ws://127.0.0.1:7880',
      'fake-token',
      {
        getVolcTts: () => ({
          authMode: 'apiKey',
          apiKey: 'fake-key',
          resourceId: 'seed-tts-2.0',
          speaker: 'zh_female_vv_uranus_bigtts',
          endpoint: `http://127.0.0.1:${ttsPort}/tts`,
          source: 'env',
        }),
        getVolcAsr: () => null,
        timings,
        warmCall: () => {},
        deliverTurn: (acc, input) => {
          const roundId = `rd-${delivered.length + 1}`;
          delivered.push({ turnId: input.turnId, roundId });
          timings.bindRound(acc, input.turnId, roundId);
          return { delivered: true, roundId };
        },
        cancelTurn: () => {},
      },
      '',
      'zh_female_vv_uranus_bigtts',
      1.0,
      'natural',
      null,
      () => {},
    );

    // 注入最小 AudioFrame / AudioSource 替身，实跑完整 LiveKitCallSession 逻辑与真实 HTTP TTS
    const anySess = sess as unknown as Record<string, any>;
    anySess.rtcMod = {
      AudioFrame: class {
        constructor(public data: Int16Array, public sr: number, public ch: number, public samples: number) {}
      },
    };
    anySess.audioSource = {
      captureFrame: async () => { capturedFrames++; },
      waitForPlayout: async () => {},
      clearQueue: () => {},
      close: async () => {},
    };
    anySess.sendUi = (p: Record<string, unknown>) => uiMsgs.push(p);

    const readRows = () =>
      fs
        .readFileSync(path.join(timingDir, 'voice.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as VoiceTurnRecord);

    // 1. 正常流式播报轮：首句 TTS + 真实空档 + 热进程/续聊
    const vadEndAt = Date.now() - 120;
    anySess.sendToAwen('帮我看下线上状态', {
      vadEndAt,
      vadMs: 650,
      durSec: 1.6,
      bytes: 51200,
      asrMs: 1700,
      asrOpenMs: 55,
      asrAfterEndMs: 110,
      asrWaitMs: 120,
    });
    const d1 = delivered[0];
    assert.ok(d1);
    timings.markAwenFirst(d1.roundId, 'stream');
    sess.onVoiceStream({ voiceTurnId: d1.turnId, roundId: d1.roundId, text: '现在一切正常，没有任何异常。' });
    sess.onSupMsg({ voiceTurnId: d1.turnId, text: '现在一切正常，没有任何异常。' });

    // 等待 drainTtsLoop 完成两帧推流
    for (let i = 0; i < 60 && anySess.ttsDraining; i++) await new Promise((r) => setTimeout(r, 25));
    timings.markAwenDone(d1.roundId, { ok: true, engine: 'gemini', model: 'gemini-4-carbon-low', warm: true, continued: true, inputChars: 720 });

    const rows1 = readRows();
    assert.equal(rows1.length, 1);
    assert.equal(rows1[0].channel, 'livekit');
    assert.equal(rows1[0].queueMs, 0);
    assert.equal(rows1[0].vadMs, 650);
    assert.equal(rows1[0].asrWaitMs, 120);
    assert.equal(rows1[0].awenFirstSource, 'stream');
    assert.equal(rows1[0].awenWarm, true);
    assert.equal(rows1[0].awenContinued, true);
    assert.equal(rows1[0].ttsEngine, 'volc');
    assert.ok((rows1[0].ttsFirstMs ?? 0) >= 20, `ttsFirstMs 应实测非空: ${rows1[0].ttsFirstMs}`);
    assert.ok((rows1[0].e2eFirstAudioMs ?? 0) >= 650, `e2eFirstAudioMs 应含 vadMs: ${rows1[0].e2eFirstAudioMs}`);
    assert.ok((rows1[0].maxGapMs ?? 0) >= 50, `应测出分片间空档: ${rows1[0].maxGapMs}`);
    assert.equal(rows1[0].streamed, true);
    assert.equal(rows1[0].ok, true);
    assert.equal(capturedFrames, 2);

    const metricsUi = uiMsgs.find((m) => m.t === 'metrics');
    assert.ok(metricsUi && typeof metricsUi.ttsFirstMs === 'number' && metricsUi.ttsFirstMs >= 20, 'UI metrics 也应拿到真实 ttsFirstMs');

    // 2. TTS 上游报错轮：写入 playError 并标记失败
    anySess.sendToAwen('测试报错情况', {
      vadEndAt: Date.now() - 80,
      vadMs: 520,
      durSec: 1.1,
      bytes: 35200,
      asrMs: 1100,
      asrWaitMs: 80,
    });
    const d2 = delivered[1];
    timings.markAwenFirst(d2.roundId, 'post_message');
    sess.onSupMsg({ voiceTurnId: d2.turnId, text: '这句会触发TTS失败测试。' });
    for (let i = 0; i < 60 && anySess.ttsDraining; i++) await new Promise((r) => setTimeout(r, 25));
    timings.markAwenDone(d2.roundId, { ok: true, engine: 'gemini', model: 'gemini-4-carbon-low', warm: true, continued: true });

    const rows2 = readRows();
    assert.equal(rows2.length, 2);
    assert.equal(rows2[1].ok, false);
    assert.ok(rows2[1].playError?.includes('tts:'), `应记录 TTS 报错: ${rows2[1].playError}`);
  } finally {
    ttsSrv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
