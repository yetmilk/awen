// 迁移数据目录停掉了后台任务：认电脑端的提示、取出停掉的任务、给工人的话。npx tsx --test src/dirqueue-migrate.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bgMigrateText, isBgStopNotice, isMigrationBgNotice, migrationBgList } from './dirqueue';
import { migrationBgNotice } from '../../agent/src/runner';

test('迁完的提示：relay 认得，取得出停掉的后台任务；打断时那句不认（进程还在停，不能马上叫醒）', () => {
  const n = migrationBgNotice(['每 5 分钟轮询工单', '1 个定时唤醒']);
  assert.ok(isMigrationBgNotice(n));
  assert.ok(!isBgStopNotice(n), '不当成电脑端重启（那个要等重新连上才发）');
  assert.deepEqual(migrationBgList(n), ['每 5 分钟轮询工单', '1 个定时唤醒']);
  assert.ok(!isMigrationBgNotice('电脑端迁移数据目录：这个会话的后台任务 / 定时唤醒要停止（「x」），迁移完系统会提醒你重新启动'));
  assert.ok(!isMigrationBgNotice(undefined));
  assert.deepEqual(migrationBgList(migrationBgNotice([])), []);
});

test('给工人的话：列出停掉的任务，请重新启动', () => {
  const t = bgMigrateText(['每 5 分钟轮询工单']);
  assert.match(t, /^数据目录迁移停掉了你的后台任务 \/ 定时唤醒（「每 5 分钟轮询工单」），请重新启动/);
  assert.match(t, /pwd/);
});
