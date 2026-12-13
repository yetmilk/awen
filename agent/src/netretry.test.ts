// 网络类失败重试：npx tsx --test src/netretry.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTransientNetError, withNetRetry } from './netretry';

const noSleep = { sleep: async () => {} };

test('识别网络类错误', () => {
  assert.ok(isTransientNetError('Connection closed by 28.0.0.139 port 443\nfatal: Could not read from remote repository.'));
  assert.ok(isTransientNetError('fatal: unable to access \'https://github.com/x/y.git/\': Failed to connect to github.com port 443'));
  assert.ok(isTransientNetError('kex_exchange_identification: read: Connection reset by peer'));
  assert.ok(isTransientNetError('error: RPC failed; curl 56 Recv failure'));
});

test('非网络错误不重试', () => {
  assert.ok(!isTransientNetError(' ! [rejected]        main -> main (fetch first)'));
  assert.ok(!isTransientNetError('Updates were rejected because the tip of your current branch is behind (non-fast-forward)'));
  assert.ok(!isTransientNetError('git@github.com: Permission denied (publickey).'));
  assert.ok(!isTransientNetError('CONFLICT (content): Merge conflict in relay/src/server.ts'));
});

test('网络失败重试后成功', async () => {
  let n = 0;
  const r = await withNetRetry(async () => {
    if (++n < 3) throw new Error('Connection closed by 1.2.3.4 port 443');
    return 'ok';
  }, noSleep);
  assert.equal(r, 'ok');
  assert.equal(n, 3);
});

test('重试用完：抛出并注明重试次数', async () => {
  let n = 0;
  await assert.rejects(
    withNetRetry(async () => {
      n++;
      throw new Error('Connection closed by 1.2.3.4 port 443');
    }, noSleep),
    /已重试 2 次/,
  );
  assert.equal(n, 3);
});

test('非网络错误立刻抛出', async () => {
  let n = 0;
  await assert.rejects(
    withNetRetry(async () => {
      n++;
      throw new Error('! [rejected] main -> main (non-fast-forward)');
    }, noSleep),
    (e: Error) => !/已重试/.test(e.message),
  );
  assert.equal(n, 1);
});

test('退避时间按顺序', async () => {
  const waits: number[] = [];
  await assert.rejects(withNetRetry(async () => { throw new Error('Could not resolve host: github.com'); }, { sleep: async (ms) => { waits.push(ms); } }));
  assert.deepEqual(waits, [2000, 6000]);
});
