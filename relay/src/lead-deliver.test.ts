// 负责 AI 的输入里，工人交的交互稿要写成“交互稿「标题」vN”，不能标成“图片”
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLeadPrompt, type LeadPromptInput } from './lead';

test('事项聊天里的交互稿成品写成交互稿，图片 / 视频照旧', () => {
  const now = Date.now();
  const p = {
    trigger: 'worker', now, tz: 'Asia/Shanghai', nonce: 'n1',
    task: { id: 't1', title: '设置页方案', status: 'open', createdAt: now - 1000 },
    chat: [
      {
        seq: 5, at: now - 500, kind: 'deliver', title: '设置页工人',
        items: [
          { id: 'a1', kind: 'html', name: 'out/settings-a.html', title: '设置页方案 A', version: 2, caption: '分组改成三块' },
          { id: 'i1', kind: 'image', name: 'out/now.png', caption: '现状' },
          { id: 'v1', kind: 'video', name: 'out/tap.mp4' },
        ],
      },
    ],
    userAfter: 0, workers: [], batch: [], relays: [], projects: [], memory: '', answersWorkers: true,
  } as unknown as LeadPromptInput;
  const out = buildLeadPrompt(p);
  assert.match(out, /交互稿「设置页方案 A」v2（分组改成三块）/);
  assert.match(out, /图片 out\/now\.png（现状）/);
  assert.match(out, /视频 out\/tap\.mp4/);
  assert.doesNotMatch(out, /图片 out\/settings-a\.html/);
});
