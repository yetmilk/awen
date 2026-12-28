// 手机左栏抽屉（public/sidedrawer.js）。事项怎么分组见 quietlist.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/sidedrawer.js'), 'utf8');
function load(extra: Record<string, unknown> = {}) {
  const ctx: Record<string, unknown> = { document: { addEventListener() {} }, addEventListener() {}, ...extra };
  ctx.window = ctx;
  vm.runInNewContext(SRC, ctx);
  return ctx.AwenDrawer as { btn(b?: boolean): string };
}

test('电脑右侧分栏里那份不出现 ☰', () => {
  assert.equal(load({ EMBED: true }).btn(true), '');
});
