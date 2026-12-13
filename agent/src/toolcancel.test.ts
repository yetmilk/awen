// 工具调用被 Claude Code 取消、结果冒充“用户不想执行”：npx tsx --test src/toolcancel.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CancelTracker, awenDenyReason, isToolCancelText } from './toolcancel';
import { isUnityLaunch } from './unityguard';

const NEW = "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed.";
const OLD = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";

test('认出 Claude Code 取消工具调用的固定话术', () => {
  assert.equal(isToolCancelText(NEW), true);
  assert.equal(isToolCancelText(OLD), true);
  assert.equal(isToolCancelText(`<tool_use_error>${NEW}</tool_use_error>`), true);
  // 命令自己的输出里提到这句话、Awen 自己的拦截说明、普通报错：都不算
  assert.equal(isToolCancelText(`grep 结果：\n${NEW}`), false);
  assert.equal(isToolCancelText(awenDenyReason('只允许修改工作目录内的文件：/x')), false);
  assert.equal(isToolCancelText('Exit code 1'), false);
  assert.equal(isToolCancelText(undefined), false);
});

test('工人停在取消上：之后没再调用工具才算；Awen 自己停的不算', () => {
  const t = new CancelTracker();
  assert.equal(t.onToolResult('ok', false, false), false);
  assert.equal(t.stuck, false);
  // 读内存轮询结果、查 Unity 进程的只读命令被取消
  assert.equal(t.onToolResult(NEW, true, false), true);
  assert.equal(t.stuck, true);
  assert.equal(t.count, 1);
  // 之后又调用了工具（重试成功 / report_status）：不再算停在取消上
  t.onToolResult('Unity pid 1234', false, false);
  assert.equal(t.stuck, false);
  // 不是报错的结果、用户点了停止（Awen 停的）：都不算
  assert.equal(t.onToolResult(NEW, false, false), false);
  assert.equal(t.onToolResult(NEW, true, true), false);
  assert.equal(t.stuck, false);
  assert.equal(t.count, 1);
});

test('Awen 自己拦命令时写明是谁拦的，不冒充用户拒绝', () => {
  const r = awenDenyReason('排队等了 30 分钟还没轮到，这次没有启动 Unity。原因：可用内存只剩 2.1GB（低于 4.0GB）。可以先做别的，稍后再试。');
  assert.match(r, /^Awen 的自动规则拦下了这条命令/);
  assert.match(r, /不是用户拒绝/);
  assert.match(r, /不用停下等用户/);
  assert.match(r, /稍后再试/);
  assert.doesNotMatch(r, /。。/);
});

test('只读命令（读内存轮询结果、查 Unity 进程）不会被当成启动 Unity 去排队', () => {
  for (const c of [
    'cat /tmp/mem_poll.log | tail -3; ps aux | grep -i unity | grep -v grep',
    'tail -n 5 ~/mem-watch.txt && pgrep -fl Unity',
    'cat mem.txt; tasklist | findstr /i Unity',
    'tasklist /FI "IMAGENAME eq Unity.exe"',
    'powershell -NoProfile -Command "Get-Process Unity -ErrorAction SilentlyContinue | Select Id,WorkingSet64"',
    'vm_stat | head -5; ps -axo pid,rss,command | grep "Unity.app/Contents/MacOS/Unity"',
    'if pgrep -f "Unity -batchmode" >/dev/null; then echo running; else echo none; fi',
    'for p in $(pgrep -f Unity); do ps -o rss= -p $p; done',
    'wmic process where "name=\'Unity.exe\'" get ProcessId,WorkingSetSize',
  ]) assert.equal(isUnityLaunch(c), false, c);
});
