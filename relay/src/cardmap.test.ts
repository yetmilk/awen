// 聊天消息里的卡片（public/cardmap.js，网页脚本）：属于事项的会话显示成事项卡片，不再显示“工人”卡片
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/cardmap.js');
const ctx: Record<string, any> = {};
ctx.globalThis = ctx;
vm.runInNewContext(fs.readFileSync(file, 'utf8'), ctx);
const map = (t: string[], c: string[] | undefined, o: Record<string, unknown>) => JSON.parse(JSON.stringify(ctx.awenCardMap.cardsAsTasks(t, c, o)));
const owners: Record<string, string> = { s1: 't232', s2: 't232', s3: 't9' };
const ownerOf = (sid: string) => owners[sid];

test('属于事项的会话换成事项卡片，同一个事项只出一张', () => {
  assert.deepEqual(map([], ['s1', 's2', 's3'], { ownerOf }), { tcards: ['t232', 't9'], cards: [] });
});

test('消息本来就带了这个事项的卡片：不重复', () => {
  assert.deepEqual(map(['t232'], ['s1'], { ownerOf }), { tcards: ['t232'], cards: [] });
});

test('不属于事项的会话（普通对话）照旧显示会话卡片', () => {
  assert.deepEqual(map([], ['chat1', 's1'], { ownerOf }), { tcards: ['t232'], cards: ['chat1'] });
});

test('事项页里看：不显示这个事项自己的卡片；汇报分段里有的不重复', () => {
  assert.deepEqual(map([], ['s1', 's3'], { ownerOf, inTask: true, taskId: 't232' }), { tcards: ['t9'], cards: [] });
  assert.deepEqual(map([], ['s3'], { ownerOf, rowIds: ['t9'] }), { tcards: [], cards: [] });
});

test('没有会话卡片', () => {
  assert.deepEqual(map(['t1'], undefined, { ownerOf }), { tcards: ['t1'], cards: [] });
});
