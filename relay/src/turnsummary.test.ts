import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TS = require('../public/turnsummary.js') as {
  summarize: (parts: unknown[], duration?: string) => { text: string; hasErr: boolean; stats: Record<string, number> };
};

test('summarize：聚合编辑文件去重、增删行、测试通过与耗时', () => {
  const r = TS.summarize([
    {
      tools: [
        { icon: 'read', label: '读取 src/a.ts' },
        { icon: 'edit', label: '编辑 src/a.ts', add: 12, del: 4 },
        { icon: 'edit', label: '编辑 src/a.ts', add: 6, del: 1 },
        { icon: 'write', label: '写入 src/b.ts', add: 20, del: 0 },
        { icon: 'terminal', label: '运行单元测试', cmd: '$ npx tsx --test src/a.test.ts' },
      ],
    },
    { kind: 'coordination' },
  ], '28 秒');
  assert.equal(r.hasErr, false);
  assert.equal(r.stats.files, 2);
  assert.equal(r.stats.added, 38);
  assert.equal(r.stats.removed, 5);
  assert.equal(r.text, '改了 2 个文件 (+38 -5) · 测试通过 · 含系统复核 · 28 秒');
});

test('summarize：仅命令失败时标 hasErr 并提示失败', () => {
  const r = TS.summarize([
    {
      tools: [
        { icon: 'terminal', label: 'npx vitest run', err: true },
      ],
    },
  ], '9 秒');
  assert.equal(r.hasErr, true);
  assert.equal(r.text, '测试有 1 处失败 · 9 秒');
});

test('summarize：无工具步骤时温和回退', () => {
  assert.equal(TS.summarize([], '6 秒').text, '6 秒');
  assert.equal(TS.summarize([]).text, '查看过程');
  assert.equal(TS.summarize([{ tools: [{ icon: 'search', label: '搜索 foo' }, { icon: 'read', label: '读取 a.ts' }] }], '4 秒').text, '查了 2 步 · 4 秒');
});
