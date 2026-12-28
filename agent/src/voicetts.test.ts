// 本机语音朗读（voicetts.ts + scripts/tts.py）：npx tsx --test src/voicetts.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_KOKORO_SID, findTts, speakable, stopTts, synthVoice } from './voicetts';

test('speakable：清理 markdown / 符号，保留段落换行以维持自然停顿', () => {
  const input = [
    '## 进度更新',
    '- #1534 已经上线，单测 **62** 个通过，见 [报告](https://example.com/a)。',
    '',
    '```ts',
    'console.log("hi");',
    '```',
    '',
    '> 下一步：`iOS` 的 App 要不要提 TestFlight？🚀',
  ].join('\n');
  const out = speakable(input);
  assert.equal(
    out,
    [
      '进度更新',
      '1534 号 已经上线，单测 62 个通过，见 报告。',
      '（代码略）',
      '下一步：iOS 的 App 要不要提 TestFlight？',
    ].join('\n'),
  );
  assert.equal(speakable('   \n  *** \n '), '');
});

test('findTts：优先 Kokoro v1.1，向下兼容 MeloTTS，支持环境变量覆盖', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-tts-test-'));
  const oldSid = process.env.AWEN_TTS_SID;
  const oldTh = process.env.AWEN_TTS_THREADS;
  try {
    const py = path.join(tmp, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    fs.mkdirSync(path.dirname(py), { recursive: true });
    fs.writeFileSync(py, '');

    // 没有模型目录：null
    assert.equal(findTts(tmp), null);

    // 只有旧 MeloTTS：兼容识别为 melo
    const melo = path.join(tmp, 'vits-melo-tts-zh_en');
    fs.mkdirSync(melo, { recursive: true });
    fs.writeFileSync(path.join(melo, 'model.onnx'), 'x');
    fs.writeFileSync(path.join(melo, 'tokens.txt'), 'x');
    delete process.env.AWEN_TTS_SID;
    const tMelo = findTts(tmp);
    assert.equal(tMelo?.engine, 'melo');
    assert.equal(tMelo?.sid, 0);

    // 同时存在 Kokoro v1.1：优先选 Kokoro，默认 sid=3 (zf_001)
    const kokoro = path.join(tmp, 'kokoro-multi-lang-v1_1');
    fs.mkdirSync(kokoro, { recursive: true });
    fs.writeFileSync(path.join(kokoro, 'model.onnx'), 'x');
    fs.writeFileSync(path.join(kokoro, 'voices.bin'), 'x');
    fs.writeFileSync(path.join(kokoro, 'tokens.txt'), 'x');
    const tKokoro = findTts(tmp);
    assert.equal(tKokoro?.engine, 'kokoro');
    assert.equal(tKokoro?.sid, DEFAULT_KOKORO_SID);

    // 环境变量可覆盖 sid / threads
    process.env.AWEN_TTS_SID = '14';
    process.env.AWEN_TTS_THREADS = '6';
    const tCustom = findTts(tmp);
    assert.equal(tCustom?.sid, 14);
    assert.equal(tCustom?.threads, 6);
  } finally {
    if (oldSid === undefined) delete process.env.AWEN_TTS_SID;
    else process.env.AWEN_TTS_SID = oldSid;
    if (oldTh === undefined) delete process.env.AWEN_TTS_THREADS;
    else process.env.AWEN_TTS_THREADS = oldTh;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('tts.py normalize_en_for_kokoro：驼峰拆词与技术缩写拼读避免 OOV 吞词', () => {
  const tts = findTts();
  const py = tts?.python || 'python3';
  const scriptDir = path.resolve('scripts');
  const code = `
import sys, json
sys.path.insert(0, ${JSON.stringify(scriptDir)})
import tts
words = {'ios', 'app', 'main', 'test', 'flight', 'web', 'view', 'mac', 'os', 'mr', 'ai', 'phone', 'i'}
samples = {
  'tf': tts.normalize_en_for_kokoro('这周提TestFlight吗？', words),
  'ios': tts.normalize_en_for_kokoro('iOS的App合进main', words),
  'acr': tts.normalize_en_for_kokoro('MR和API还有TTS和macOS', words),
  'wv': tts.normalize_en_for_kokoro('WebView和iPhone', words),
}
print(json.dumps(samples, ensure_ascii=False))
`;
  const out = JSON.parse(execFileSync(py, ['-c', code], { encoding: 'utf8' }));
  assert.equal(out.tf, '这周提 Test Flight 吗？');
  assert.equal(out.ios, 'iOS 的 App 合进 main');
  assert.equal(out.acr, 'M R 和 A P I 还有 T T S 和 mac O S');
  assert.equal(out.wv, 'Web View 和 i Phone');
});

test('本机真实常驻合成（直出原生 WAV，复用常驻进程无冷启动）', async (t) => {
  const cfg = findTts();
  if (!cfg) return t.skip('本机未安装 ~/.awen/tts');
  try {
    const r1 = await synthVoice('好的，这件事我看过了。\n\niOS 的 App 可以先提 TestFlight。', 1);
    assert.equal(r1.mime, 'audio/wav');
    const b1 = Buffer.from(r1.data, 'base64');
    assert.equal(b1.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(b1.subarray(8, 12).toString('ascii'), 'WAVE');
    const sampleRate = b1.readUInt32LE(24);
    assert.equal(sampleRate, cfg.engine === 'kokoro' ? 24000 : 44100);
    assert.ok(b1.length > 20_000, `WAV 太短: ${b1.length}`);

    // 第二次合成直接走已常驻的进程，不再重新加载模型
    const t0 = Date.now();
    const r2 = await synthVoice('你方便的时候回我一句就行。', 1);
    const dt = Date.now() - t0;
    assert.equal(r2.mime, 'audio/wav');
    assert.ok(Buffer.from(r2.data, 'base64').length > 10_000);
    assert.ok(dt < 4000, `常驻热身合成过慢：${dt}ms`);
  } finally {
    stopTts();
  }
});
