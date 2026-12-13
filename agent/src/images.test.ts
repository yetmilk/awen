// 秘书 / 负责 AI 一轮带图片：npx tsx --test src/images.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { withImages } from './supervisor';

test('没有图片：prompt 原样是文字', () => {
  assert.equal(withImages('你好', []), '你好');
});

test('有图片：变成一条带图片内容的用户消息，每张图前标着路径', async () => {
  const p = withImages('输入', [{ path: 'D:\\u\\a.png', mediaType: 'image/png', data: 'AAAA' }], ['`b.bmp`：格式看不了']);
  assert.notEqual(typeof p, 'string');
  const msgs: SDKUserMessage[] = [];
  for await (const m of p as AsyncIterable<SDKUserMessage>) msgs.push(m);
  assert.equal(msgs.length, 1);
  const content = msgs[0].message.content as { type: string; text?: string; source?: { media_type: string; data: string } }[];
  assert.equal(content[0].type, 'text');
  assert.match(content[0].text!, /^输入/);
  assert.match(content[0].text!, /共 1 张/);
  assert.match(content[0].text!, /b\.bmp/);
  assert.equal(content[1].text, '图片 1：`D:\\u\\a.png`');
  assert.deepEqual(content[2], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
});

test('格式不对、没有内容的图片丢掉；只剩说明时还是文字', () => {
  const p = withImages('输入', [{ path: 'x', mediaType: 'image/bmp' as never, data: 'AA' }, { path: 'y', mediaType: 'image/png', data: '' }], ['取不到']);
  assert.equal(typeof p, 'string');
  assert.match(p as string, /没能附上的：\n- 取不到/);
});

test('视频：时间线放进文字，帧前面标视频和时间', async () => {
  const p = withImages(
    '输入',
    [{ path: '/u/v-frames/f002-00m01.5s.jpg', mediaType: 'image/jpeg', data: 'BBBB', label: '视频 `v.mp4` · 00:01.5（`f002-00m01.5s.jpg`）' }],
    [],
    [{ path: '/u/v.mp4', timeline: '# 视频时间线：v.mp4\n- 00:01.0–00:02.0 🗣 这里卡住了' }],
  );
  const msgs: SDKUserMessage[] = [];
  for await (const m of p as AsyncIterable<SDKUserMessage>) msgs.push(m);
  const content = msgs[0].message.content as { type: string; text?: string }[];
  assert.match(content[0].text!, /## 用户发的视频/);
  assert.match(content[0].text!, /### 视频 `\/u\/v\.mp4`\n\n# 视频时间线：v\.mp4\n- 00:01\.0–00:02\.0 🗣 这里卡住了/);
  assert.equal(content[1].text, '图片 1：视频 `v.mp4` · 00:01.5（`f002-00m01.5s.jpg`）');
  assert.equal(content[2].type, 'image');
});

test('只有时间线、没有图片：还是文字，不带“用户发的图片”标题', () => {
  const p = withImages('输入', [], [], [{ path: '/u/v.mp4', timeline: '# 时间线' }]);
  assert.equal(typeof p, 'string');
  assert.doesNotMatch(p as string, /用户发的图片/);
  assert.match(p as string, /^输入\n\n## 用户发的视频/);
});