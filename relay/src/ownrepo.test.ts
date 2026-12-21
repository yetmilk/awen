// Awen 自己的仓库 vs 用户的项目（ownrepo.ts）：开发 Awen 的账号怎么认、复盘按钮。
// npx tsx --test src/ownrepo.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAwenDev, reviewCanOpen } from './ownrepo';
import { CONFIRM_EFFECT } from './secretary';

test('开发 Awen 的账号：电脑上有 Awen 源码仓库才算（聊天项目不算）', () => {
  assert.equal(isAwenDev([]), false);
  assert.equal(isAwenDev([{ errand: false }, {}]), false);
  assert.equal(isAwenDev([{}, { errand: true }]), true);
  assert.equal(isAwenDev([{ errand: true, chat: true }]), false);
});

test('复盘提案：项目类的谁都能开事项；Awen 类 / 系统类只有开发 Awen 的账号才开事项', () => {
  assert.equal(reviewCanOpen('project', false), true);
  assert.equal(reviewCanOpen('secretary', false), false);
  assert.equal(reviewCanOpen('system', false), false);
  assert.equal(reviewCanOpen('secretary', true), true);
  assert.equal(reviewCanOpen('system', true), true);
});

test('确认卡片的结果说明：不再承诺“自动回滚”“线上要另外部署”', () => {
  for (const v of Object.values(CONFIRM_EFFECT)) assert.doesNotMatch(v, /自动回滚|另外部署/);
});
