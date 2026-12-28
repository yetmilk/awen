import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PostMessageJsonStreamer, VoiceChunker } from './voicestream';

describe('VoiceChunker & PostMessageJsonStreamer', () => {
  it('首句尽快切出，后续按句末标点自然切段', () => {
    const out: { seq: number; text: string }[] = [];
    const c = new VoiceChunker((seq, text) => out.push({ seq, text }));
    c.push('好的，马上帮你查一下今天的待办。');
    assert.equal(out.length, 1);
    assert.equal(out[0].seq, 1);
    assert.equal(out[0].text, '好的，马上帮你查一下今天的待办。');

    c.push('目前有两件事在跑：第一件是语音识别，第二件是桌面打包。');
    assert.equal(out.length, 2);
    assert.equal(out[1].text, '目前有两件事在跑：第一件是语音识别，第二件是桌面打包。');
    c.flush();
    assert.equal(out.length, 2);
  });

  it('首个自然分句到达就播，保留短开场', () => {
    const out: string[] = [];
    const c = new VoiceChunker((_seq, text) => out.push(text));
    c.push('好的，已经查到原因，');
    assert.deepEqual(out, ['好的，已经查到原因，']);
  });

  it('跳过代码块和纯 JSON 输出', () => {
    const out: string[] = [];
    const c = new VoiceChunker((_s, t) => out.push(t));
    c.push('看下结果：\n```js\nconsole.log("secret");\n```\n已经跑通了。');
    c.flush();
    const joined = out.join('');
    assert.ok(joined.includes('已经跑通了'));
    assert.ok(!joined.includes('console.log'));

    const jsonOut: string[] = [];
    const cj = new VoiceChunker((_s, t) => jsonOut.push(t));
    cj.push('{"status":"done","message":"ok"}');
    cj.flush();
    assert.equal(jsonOut.length, 0);
  });

  it('PostMessageJsonStreamer 增量提取 title 与 detail 流式吐出', () => {
    const out: string[] = [];
    const chunker = new VoiceChunker((_s, t) => out.push(t));
    const pm = new PostMessageJsonStreamer(chunker);
    const json = JSON.stringify({
      title: '今天的待办我都排好了。',
      detail: '上午先处理火山语音接入，下午再看打包发布。\n\n有问题随时喊我。',
      tasks: ['t1'],
    });
    // 按 3 字符一小片模拟 Claude input_json_delta
    for (let i = 0; i < json.length; i += 3) {
      pm.push(json.slice(i, i + 3));
    }
    chunker.flush();
    assert.ok(out.length >= 2);
    assert.equal(out[0], '今天的待办我都排好了。');
    assert.ok(out.join('').includes('上午先处理火山语音接入'));
    assert.ok(!out.join('').includes('t1'));
  });
});
