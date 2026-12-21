import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.RELAY_SECRET ||= 'test-secret';
const { AwenTimings, timingLine } = await import('./awentiming');

test('一轮的分段：排队、拼输入、附件、电脑端、网络来回，写日志和 jsonl', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awentiming-'));
  let now = 10_000;
  const lines: string[] = [];
  const t = new AwenTimings(dir, () => now, (l) => lines.push(l));
  t.begin('round-aaaaaaaa', { acc: 'u1', kind: 'user', model: 'opus', machine: 'MacBook' });
  t.note('round-aaaaaaaa', { buildMs: 40, promptChars: 23_000, msgs: 2, arriveAt: 8_700 });
  now = 10_050;
  t.sent('round-aaaaaaaa');
  now = 25_000;
  const rec = t.end('round-aaaaaaaa', {
    ok: true,
    model: 'claude-opus-5-5',
    timing: { engine: 'claude', recvAt: 10_170, totalMs: 14_800, initMs: 1800, firstOutMs: 3200, modelCalls: 4, modelMs: 8100, toolCalls: 3, toolMs: 2000, tools: [{ name: 'post_message', n: 1, ms: 1600 }, { name: 'read_task', n: 2, ms: 400 }], junk: 'x' },
  })!;
  assert.equal(rec.e2eMs, 25_000 - 8_700);
  assert.equal(rec.queueMs, 10_000 - 8_700);
  assert.equal(rec.attachMs, 50);
  assert.equal(rec.dispatchMs, 120);
  assert.equal(rec.netMs, 25_000 - 10_050 - 14_800);
  assert.equal((rec.agent as unknown as Record<string, unknown>).junk, undefined, '电脑端发来的不认得的字段丢掉');
  assert.match(lines[0], /^\[timing\] awen r=round-aa u1 user claude-opus-5-5@MacBook 端到端 16\.3s｜排队 1\.3s｜拼输入 40ms 2\.3万字 2 条消息/);
  assert.match(lines[0], /模型 4 次 8\.1s/);
  assert.match(lines[0], /post_message 1\.6s, read_task×2 400ms/);
  const saved = fs.readFileSync(path.join(dir, 'awen.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].roundId, 'round-aaaaaaaa');
  assert.equal(t.size, 0);
});

test('判断轮：从排队起算；电脑端没回分段（超时）也记一行', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awentiming-'));
  let now = 5_000;
  const lines: string[] = [];
  const t = new AwenTimings(dir, () => now, (l) => lines.push(l));
  t.begin('r2', { acc: 'u1', kind: 'manager', model: 'sonnet', taskId: 'task-123456789' }, 3_000);
  t.sent('r2');
  now = 9_000;
  const rec = t.end('r2', { ok: false, error: '超时或断线' })!;
  assert.equal(rec.queueMs, 2_000);
  assert.equal(rec.e2eMs, 6_000);
  assert.equal(rec.agent, undefined);
  assert.match(lines[0], /manager\(task-123\)/);
  assert.match(lines[0], /电脑端没回分段/);
  assert.match(lines[0], /失败：超时或断线$/);
  assert.equal(t.end('r2', { ok: true }), undefined, '结束过的不再记');
});

test('timingLine 不带消息内容', () => {
  const l = timingLine({ at: '', roundId: 'abc', acc: 'a', kind: 'voice', ok: true, e2eMs: 100, queueMs: 0 });
  assert.match(l, /voice/);
});
