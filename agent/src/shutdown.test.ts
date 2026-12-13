// shutdown.ts：退出收尾的顺序、只做一次、某一步卡住 / 出错也照样退出
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShutdown, type ShutdownDeps } from './shutdown';

function deps(over: Partial<ShutdownDeps> = {}) {
  const steps: string[] = [];
  const d: ShutdownDeps = {
    interrupt: (why) => (steps.push(`interrupt:${why}`), 2),
    closeTerminals: () => void steps.push('terminals'),
    sayBye: async (why) => void steps.push(`bye:${why}`),
    killChildren: async () => (steps.push('kill'), [1, 2]),
    exit: (code) => void steps.push(`exit:${code}`),
    log: () => {},
    ...over,
  };
  return { d, steps };
}

test('顺序：停工人 → 关终端 → 告诉服务器 → 结束子进程树 → 退出；多次调用只做一次', async () => {
  const { d, steps } = deps();
  const shutdown = makeShutdown(d);
  const a = shutdown('桌面 App 退出');
  const b = shutdown('收到退出信号（SIGINT）');
  assert.equal(a, b);
  await a;
  assert.deepEqual(steps, ['interrupt:桌面 App 退出', 'terminals', 'bye:桌面 App 退出', 'kill', 'exit:0']);
});

test('更新 / 重启：不再打断工人（前面已经打断过）', async () => {
  const { d, steps } = deps();
  await makeShutdown(d)('更新 / 重启电脑端', { interrupt: false });
  assert.deepEqual(steps, ['terminals', 'bye:更新 / 重启电脑端', 'kill', 'exit:0']);
});

test('某一步出错 / 卡住：照样往下走、最后退出', async () => {
  const { d, steps } = deps({
    interrupt: () => {
      throw new Error('坏了');
    },
    sayBye: () => new Promise(() => {}), // 一直不断开
    killChildren: () => Promise.reject(new Error('列不出进程')),
  });
  const t0 = Date.now();
  await makeShutdown(d, { byeMs: 200, killMs: 200 })('x');
  assert.ok(Date.now() - t0 < 1500);
  assert.deepEqual(steps, ['terminals', 'exit:0']);
});
