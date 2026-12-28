import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { UASK, UserAsks, answerText, askOf, pushOf } from './userasks';

const NOW = 1_800_000_000_000;
const ev = (o: Record<string, unknown> = {}) => ({ kind: 'user_ask' as const, id: 'demoapp-auth', ask: 'auth' as const, title: 'DemoApp 要你点一次授权', code: 'E18D-8FF3', url: 'https://demoapp.example/auth', expiresInSec: 420, ...o });

test('登记：清洗字段，有时效的算出过期时间；没标题的不收', () => {
  const a = askOf(ev(), 's1', 't1', NOW);
  assert.ok(!('error' in a));
  if ('error' in a) return;
  assert.equal(a.kind, 'auth');
  assert.equal(a.expiresAt, NOW + 420_000);
  assert.equal(a.state, 'open');
  assert.equal(a.taskId, 't1');
  const bad = askOf(ev({ title: '  ' }), 's1', undefined, NOW);
  assert.ok('error' in bad);
  const noUrl = askOf(ev({ url: 'javascript:alert(1)' }), 's1', undefined, NOW);
  assert.ok(!('error' in noUrl) && !noUrl.url, '只收 http(s) 链接');
});

test('表：处理一条消一条；同 id 再登记是更新；一个会话最多挂几件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uask-'));
  const s = new UserAsks(dir);
  const a = askOf(ev(), 's1', 't1', NOW) as ReturnType<typeof askOf> & { id: string };
  s.add('acc', a as never);
  s.add('acc', { ...(a as never as object), title: '新标题' } as never);
  assert.equal(s.list('acc').length, 1);
  assert.equal(s.list('acc')[0].title, '新标题');
  assert.equal(new UserAsks(dir).list('acc').length, 1, '存盘了，重启后还在');
  for (let i = 0; i < UASK.perSession + 2; i++) s.add('acc', askOf(ev({ id: 'x' + i }), 's1', 't1', NOW + i) as never);
  assert.equal(s.list('acc').filter(x => x.sessionId === 's1').length, UASK.perSession);
  const gone = s.remove('acc', x => x.id === 'x6');
  assert.equal(gone.length, 1);
  assert.ok(!s.get('acc', 'x6'));
});

test('到点：快过期再提醒一次（只一次），过期标出来，过期太久拿掉', () => {
  const s = new UserAsks(null);
  s.add('acc', askOf(ev(), 's1', 't1', NOW) as never);
  const exp = NOW + 420_000;
  assert.equal(s.tick('acc', exp - UASK.remindBeforeMs - 1000).remind.length, 0);
  assert.equal(s.tick('acc', exp - UASK.remindBeforeMs + 1000).remind.length, 1);
  assert.equal(s.tick('acc', exp - 1000).remind.length, 0, '只再提醒一次');
  const r = s.tick('acc', exp + 1);
  assert.equal(r.expired.length, 1);
  assert.equal(s.list('acc')[0].state, 'expired');
  assert.equal(s.tick('acc', exp + 2).expired.length, 0);
  assert.equal(s.tick('acc', exp + UASK.expiredKeepMs).dropped.length, 1);
  assert.equal(s.list('acc').length, 0);
});

test('发给执行 AI 的话、推送文字', () => {
  const a = askOf(ev(), 's1', 't1', NOW);
  if ('error' in a) throw new Error();
  assert.match(answerText(a, 'choice', '我已授权'), /「DemoApp 要你点一次授权」：我已授权/);
  assert.match(answerText(a, 'retry'), /过期了.*再发起一次/);
  assert.match(answerText(a, 'dismiss'), /不用了/);
  const p = pushOf(a, '星岛 DemoApp 端', NOW);
  assert.equal(p.title, 'DemoApp 要你点一次授权');
  assert.match(p.body, /「星岛 DemoApp 端」要你授权 · 码 E18D-8FF3 · 7 分钟后过期/);
  assert.match(pushOf(a, undefined, NOW + 300_000, true).title, /^快过期了/);
});
