// 列表自动刷新时保持位置（public/scrollkeep.js）：选锚点、算补偿
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ctx: Record<string, any> = {};
vm.runInNewContext(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/scrollkeep.js'), 'utf8'), ctx);
const K = ctx.AwenScroll;

test('锚点：视野里第一个整行露出来的；都只露一半时取第一个露出的；看不见的、key 重复的不要', () => {
  const rows = [
    { key: 'a', top: -80, bottom: -20 },
    { key: 'b', top: -20, bottom: 40 },
    { key: 'c', top: 40, bottom: 100 },
    { key: 'd', top: 100, bottom: 160 },
  ];
  assert.equal(K.pick(rows, 300).key, 'c');
  assert.equal(K.pick([{ key: 'x', top: -50, bottom: 400 }], 300).key, 'x');
  assert.equal(K.pick([{ key: 'y', top: 320, bottom: 380 }], 300), null);
  assert.equal(K.pick([{ key: 'c', top: 10, bottom: 50 }, { key: 'c', top: 60, bottom: 90 }, { key: 'e', top: 100, bottom: 130 }], 300).key, 'e');
  assert.equal(K.pick([{ key: '', top: 10, bottom: 50 }], 300), null);
});

test('补偿：上面少了一组（锚点往上挪了 120），scrollTop 少 120；多了一组就多', () => {
  assert.equal(K.delta({ top: 40 }, -80), -120);
  assert.equal(K.delta({ top: 40 }, 160), 120);
  assert.equal(K.delta({ top: 40 }, 40), 0);
});

test('key：事项行 / 分组头 / 消息 / 工人各有稳定的 key', () => {
  const el = (d: Record<string, string>, href?: string) => ({ dataset: d, getAttribute: (n: string) => (n === 'href' ? href ?? null : null) });
  assert.equal(K.keyOf(el({}, '#/t/abc')), 'href:#/t/abc');
  assert.equal(K.keyOf(el({ g: 'stopped', action: 'board-group' })), 'g:stopped:board-group');
  assert.equal(K.keyOf(el({ seq: '12' })), 'seq:12');
  assert.equal(K.keyOf(el({ sid: 'w1' }, '#/s/w1')), 'sid:w1');
});
