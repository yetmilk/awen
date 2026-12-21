// 重启停掉后台任务：npx tsx --test src/dirqueue.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BG_RESTART_TEXT, isBgStopNotice } from './dirqueue';

test('认出电脑端“后台任务会停止”的提示（runner.ts interruptForRestart 的原话）', () => {
  assert.ok(isBgStopNotice('电脑端程序重启（按你的要求重启电脑端）：这个会话的后台任务 / 定时唤醒会停止'));
  assert.ok(isBgStopNotice('电脑端程序退出（桌面 App 已关闭）：这个会话的后台任务 / 定时唤醒会停止'));
  assert.ok(!isBgStopNotice('电脑端程序重启（代码已更新到 30d4349），任务已中断；重启回来后系统会自动让你接着做'));
  assert.ok(!isBgStopNotice(undefined));
  assert.match(BG_RESTART_TEXT, /重新启动/);
  assert.match(BG_RESTART_TEXT, /report_status/);
});
