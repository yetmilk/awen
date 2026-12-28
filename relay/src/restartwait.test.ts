// 等空闲重启的判断：npx tsx --test src/restartwait.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RESTART_WAIT_MAX_MS, restartedOnHello, updateStatusEffect, waitAlive } from './restartwait';

const now = 1_800_000_000_000;

test('新版（hello 带 bootAt）：bootAt 变了才算重启；发请求时是旧版、现在有 bootAt 也算', () => {
  assert.equal(restartedOnHello({ since: now, kind: 'restart_agent', boot: 111 }, 111), false);
  assert.equal(restartedOnHello({ since: now, kind: 'restart_agent', boot: 111 }, 222), true);
  assert.equal(restartedOnHello({ since: now, kind: 'restart_agent' }, 222), true);
  // 新版不看 exiting：bootAt 没变就是没换
  assert.equal(restartedOnHello({ since: now, kind: 'restart_agent', boot: 111, exiting: true }, 111), false);
});

test('旧版（没有 bootAt）：只认退出前的 restarting', () => {
  assert.equal(restartedOnHello({ since: now, kind: 'restart_agent' }, undefined), false);
  assert.equal(restartedOnHello({ since: now, kind: 'restart_agent', exiting: false }, undefined), false);
  assert.equal(restartedOnHello({ since: now, kind: 'restart_agent', exiting: true }, undefined), true);
});

test('update_status：重复请求的“失败”不算失败；restarting 后又回到等空闲就取消“要退出”', () => {
  const w = { since: now, kind: 'restart_agent' as const };
  assert.equal(updateStatusEffect(w, 'failed', '正在更新，更新完会自动重启'), 'already');
  assert.equal(updateStatusEffect(w, 'failed', '已经在更新了'), 'already');
  assert.equal(updateStatusEffect(w, 'failed', 'git merge --ff-only 失败'), 'failed');
  assert.equal(updateStatusEffect(w, 'restarting', '马上重启'), 'exiting');
  assert.equal(updateStatusEffect(w, 'installing', 'npm ci'), 'exiting');
  assert.equal(updateStatusEffect(w, 'waiting_idle', '等空闲'), 'waiting');
  assert.equal(updateStatusEffect(w, 'manual_restart', '要手动重启'), 'manual');
  // 等的是重启：一次“已经是最新”的更新结束和它无关
  assert.equal(updateStatusEffect(w, 'done', '已经是最新'), 'ignore');
  assert.equal(updateStatusEffect({ since: now, kind: 'self_update' }, 'done', '已经是最新'), 'done');
});

test('等待过期', () => {
  assert.equal(waitAlive({ since: now - RESTART_WAIT_MAX_MS + 1000, kind: 'restart_agent' }, now), true);
  assert.equal(waitAlive({ since: now - RESTART_WAIT_MAX_MS - 1, kind: 'restart_agent' }, now), false);
  assert.equal(waitAlive(undefined, now), false);
});

test('自动更新等空闲超过一天仍有效，普通请求照常过期', () => {
  const w = { since: now, kind: 'self_update' as const };
  const later = now + 2 * RESTART_WAIT_MAX_MS;
  assert.ok(waitAlive({ ...w, hold: true }, later));
  assert.equal(waitAlive(w, later), false);
});
