import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CallSpeakerManager,
  computeFbank,
  cosineSimilarity,
  extractVoicedPcm,
  l2Normalize,
  unwrapPcmOrWav,
  type SpeakerEmbedder,
} from './speakersv';
import { canEnrollZeroRegAnchor, decideProbeAction, isDirectInterrupt, isTrivialUtterance, shouldIgnoreUnanchoredFragment } from './voicefilter';
import { pcmToWav } from './volcasr';

function makeTonePcm(sec: number, freq: number, amp = 10000, sr = 16000): Buffer {
  const n = Math.round(sec * sr);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * freq * i) / sr) * amp);
    buf.writeInt16LE(v, i * 2);
  }
  return buf;
}

function makeFakeEmbedder(vecByTag: (pcm: Int16Array) => Float32Array): SpeakerEmbedder {
  return {
    ready: () => true,
    ensureReady: async () => true,
    embed: async (pcm) => ({ vec: l2Normalize(vecByTag(pcm)), inferMs: 5 }),
    release: async () => {},
  };
}

test('computeFbank 与 extractVoicedPcm 正确裁剪静音并生成 80 维特征', () => {
  const silence = Buffer.alloc(16000 * 2); // 1s 静音
  const tone = makeTonePcm(0.6, 300, 12000);
  const buf = Buffer.concat([silence, tone, silence]);
  const { pcm, voicedSec } = extractVoicedPcm(buf, 16000);
  assert.ok(voicedSec >= 0.55 && voicedSec <= 0.72, `期望有效人声约 0.6s，实际 ${voicedSec}s`);
  const fb = computeFbank(pcm);
  assert.ok(fb && fb.numFrames > 50, '应产出超过 50 帧 Fbank');
  assert.equal(fb!.feat.length, fb!.numFrames * 80);
});

test('CallSpeakerManager：零注册首句建锚、区分旁人、挂断即清零', async () => {
  // 用音频主频模拟两位不同说话人的声纹向量（300Hz=主说话人，900Hz=旁人）
  const embedder = makeFakeEmbedder((pcm) => {
    let crossings = 0;
    for (let i = 1; i < pcm.length; i++) if ((pcm[i - 1] < 0 && pcm[i] >= 0) || (pcm[i - 1] >= 0 && pcm[i] < 0)) crossings++;
    const estFreq = (crossings * 16000) / (2 * pcm.length);
    return estFreq < 600 ? new Float32Array([1, 0, 0, 0]) : new Float32Array([0, 1, 0, 0]);
  });
  const mgr = new CallSpeakerManager(embedder);
  const callId = 'call-1';

  // 首句前无锚点
  const s0 = await mgr.score('acc1', callId, makeTonePcm(0.8, 300));
  assert.equal(s0.verdict, 'no_anchor');
  assert.equal(s0.hasAnchor, false);

  // 首句自动建锚
  const ok = await mgr.enrollOrUpdate('acc1', callId, makeTonePcm(0.8, 300));
  assert.equal(ok, true);
  assert.equal(mgr.hasAnchor('acc1', callId), true);

  // 同人识别为 primary
  const sSame = await mgr.score('acc1', callId, makeTonePcm(0.5, 300));
  assert.equal(sSame.verdict, 'primary');
  assert.ok(sSame.score > 0.9);

  // 旁人识别为 bystander
  const sOther = await mgr.score('acc1', callId, makeTonePcm(0.5, 900));
  assert.equal(sOther.verdict, 'bystander');
  assert.ok(sOther.score < 0.1);

  // 极短声（0.25s）判为 uncertain（不误判）
  const sShort = await mgr.score('acc1', callId, makeTonePcm(0.25, 300));
  assert.equal(sShort.verdict, 'uncertain');

  // 挂断清理后不留任何声纹状态
  mgr.clearCall('acc1', callId);
  assert.equal(mgr.hasAnchor('acc1', callId), false);
});

test('voicefilter：短语气词、明确打断词与 probe 决策', () => {
  assert.equal(isTrivialUtterance('嗯'), true);
  assert.equal(isTrivialUtterance('嗯嗯。'), true);
  assert.equal(isTrivialUtterance('哦，好'), false); // 2 词组合不算单短叹词
  assert.equal(isTrivialUtterance('等等'), false);
  assert.equal(isDirectInterrupt('等一下'), true);
  assert.equal(isDirectInterrupt('停一下'), true);
  assert.equal(isDirectInterrupt('今天天气不错'), false);


  // 播报期：旁人 0.5s 立即忽略
  assert.equal(
    decideProbeAction({ phase: 'speak', verdict: 'bystander', score: 0.08, voicedSec: 0.5, text: '你吃饭了吗' }).action,
    'ignore',
  );
  // 播报期：主说话人 0.55s 高分即使文字还没回来也立即打断（低延迟）
  assert.equal(
    decideProbeAction({ phase: 'speak', verdict: 'primary', score: 0.52, voicedSec: 0.56, text: '' }).action,
    'interrupt',
  );
  // 播报期：主说话人只哼一声“嗯”后停声，不打断
  assert.equal(
    decideProbeAction({ phase: 'speak', verdict: 'primary', score: 0.45, voicedSec: 0.45, text: '嗯', final: true }).action,
    'ignore',
  );
  // 思考期：拿不准先不停
  assert.equal(
    decideProbeAction({ phase: 'think', verdict: 'uncertain', score: 0.34, voicedSec: 0.5, text: '那个' }).action,
    'wait',
  );
  // 思考期：主说话人补充实质内容立即接管
  assert.equal(
    decideProbeAction({ phase: 'think', verdict: 'primary', score: 0.62, voicedSec: 0.6, text: '顺便看下日志' }).action,
    'interrupt',
  );
  // 辅助数学
  assert.ok(Math.abs(cosineSimilarity(l2Normalize([3, 4]), l2Normalize([6, 8])) - 1) < 1e-6);
});

test('canEnrollZeroRegAnchor 与 shouldIgnoreUnanchoredFragment 收紧零注册首句底板门限', () => {
  // 刚接通的短促英文/旁人碎词（如 "Mini."）既不能建锚也应被过滤
  assert.equal(
    canEnrollZeroRegAnchor({ text: 'Mini.', voicedSec: 0.45, voicedRms: 0.02, ambientRms: 0.008 }).allow,
    false,
  );
  assert.equal(
    shouldIgnoreUnanchoredFragment({ text: 'Mini.', voicedSec: 0.45, voicedRms: 0.02, ambientRms: 0.008 }).ignore,
    true,
  );
  // 嘈杂背景下远场低信噪比旁人说话：不建锚且过滤
  assert.equal(
    canEnrollZeroRegAnchor({ text: 'online CK 我不知道。', voicedSec: 1.1, voicedRms: 0.018, ambientRms: 0.014 }).allow,
    false,
  );
  assert.equal(
    shouldIgnoreUnanchoredFragment({ text: 'online CK 我不知道。', voicedSec: 1.1, voicedRms: 0.018, ambientRms: 0.014 }).ignore,
    true,
  );
  // 近场清晰完整首句：放行且允许建底板
  assert.equal(
    canEnrollZeroRegAnchor({ text: '你能听到我说话吗？', voicedSec: 1.1, voicedRms: 0.06, ambientRms: 0.012 }).allow,
    true,
  );
  assert.equal(
    shouldIgnoreUnanchoredFragment({ text: '你能听到我说话吗？', voicedSec: 1.1, voicedRms: 0.06, ambientRms: 0.012 }).ignore,
    false,
  );
  // 手动打断 / 按住说（forceEnroll）：放宽门限，只要 >=0.45s 非纯语气词即可建锚
  assert.equal(
    canEnrollZeroRegAnchor({ text: '帮我查日志', voicedSec: 0.55, voicedRms: 0.01, forceEnroll: true }).allow,
    true,
  );
});

test('CallSpeakerManager：固定声纹持久化、WAV 解包、接通即认人且挂断不清除', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-fixed-vp-'));
  try {
    const mkEmbedder = () =>
      makeFakeEmbedder((pcm) => {
        let crossings = 0;
        for (let i = 1; i < pcm.length; i++) if ((pcm[i - 1] < 0 && pcm[i] >= 0) || (pcm[i - 1] >= 0 && pcm[i] < 0)) crossings++;
        const estFreq = (crossings * 16000) / (2 * pcm.length);
        return estFreq < 600 ? new Float32Array([1, 0, 0, 0]) : new Float32Array([0, 1, 0, 0]);
      });

    const mgr1 = new CallSpeakerManager(mkEmbedder(), Date.now, tmpDir);
    assert.equal(mgr1.getFixedInfo('u1').enrolled, false);

    // 太短或太轻均拒绝录入
    const shortRes = await mgr1.enrollFixed('u1', makeTonePcm(0.6, 300, 9000), 16000);
    assert.equal(shortRes.ok, false);
    const quietRes = await mgr1.enrollFixed('u1', makeTonePcm(2.0, 300, 100), 16000);
    assert.equal(quietRes.ok, false);

    // 传入 16kHz WAV 正常录入固定声纹
    const wav = pcmToWav(makeTonePcm(2.2, 300, 9000), 16000, 1, 16);
    const unwrapped = unwrapPcmOrWav(wav, 8000);
    assert.equal(unwrapped.sampleRate, 16000);
    const okRes = await mgr1.enrollFixed('u1', wav, 16000);
    assert.equal(okRes.ok, true);
    assert.equal(mgr1.hasFixedProfile('u1'), true);
    assert.equal(mgr1.hasAnchor('u1', 'brand-new-call'), true);

    // 新实例重启后自动从磁盘加载固定声纹，接通即区分旁人与本人
    const mgr2 = new CallSpeakerManager(mkEmbedder(), Date.now, tmpDir);
    assert.equal(mgr2.getFixedInfo('u1').enrolled, true);
    const bystanderTurn1 = await mgr2.score('u1', 'call-after-restart', makeTonePcm(0.9, 900, 9000));
    assert.equal(bystanderTurn1.verdict, 'bystander');
    const primaryTurn1 = await mgr2.score('u1', 'call-after-restart', makeTonePcm(0.9, 300, 9000));
    assert.equal(primaryTurn1.verdict, 'primary');

    // 通话挂断 clearCall 不清除固定声纹，enrollOrUpdate 不会用旁人漂移固定声纹
    mgr2.clearCall('u1', 'call-after-restart');
    assert.equal(mgr2.hasFixedProfile('u1'), true);
    await mgr2.enrollOrUpdate('u1', 'call-after-restart', makeTonePcm(1.2, 900, 9000), 16000, true);
    const stillBystander = await mgr2.score('u1', 'call-after-restart', makeTonePcm(0.9, 900, 9000));
    assert.equal(stillBystander.verdict, 'bystander');

    // 清除固定声纹后恢复零注册模式
    assert.equal(mgr2.deleteFixed('u1'), true);
    assert.equal(mgr2.hasFixedProfile('u1'), false);
    assert.equal(mgr2.hasAnchor('u1', 'call-after-restart'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
