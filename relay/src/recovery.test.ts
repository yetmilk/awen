import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AUTO_RESUME_TEXT } from '../../shared/protocol';
import { Store } from './store';

function session(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-recovery-'));
  const store = new Store(dir, 'a');
  const { id } = store.create('a', 'p', '任务');
  t.after(() => {
    store.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, store, id };
}

function retry(store: Store, id: string) {
  store.append(id, { kind: 'user', source: 'auto-resume', text: AUTO_RESUME_TEXT });
  return store.recoveryInput(id, AUTO_RESUME_TEXT, 'auto-resume')!;
}

test('长轮次重启后保留完整要求、已做进度和执行结果，不带工具输出', t => {
  const { dir, store, id } = session(t);
  store.append(id, { kind: 'report', status: 'done', text: '上轮验收完成' });
  const text = '按原方案整理文件' + '详情'.repeat(1500) + '不要删除原件';
  store.append(id, { kind: 'user', text, source: 'secretary' });
  store.append(id, { kind: 'text', text: '前两份已复制' });
  for (let i = 0; i < 420; i++) store.append(id, { kind: 'tool', name: 'Read', id: String(i), input: {} });
  store.append(id, { kind: 'tool_result', id: '419', ok: false, output: '不应转发' });
  retry(store, id);
  store.flush();
  const restored = new Store(dir, 'a');
  const r = retry(restored, id);
  restored.flush();
  assert.equal(r.source, 'secretary');
  assert.ok(r.text.endsWith(text));
  assert.match(r.text, /上轮验收完成.*前两份已复制.*"ok":false/s);
  assert.doesNotMatch(r.text, /不应转发/);
  assert.equal(r.text.split(AUTO_RESUME_TEXT).length, 2);
});

test('只按来源继承系统授权，手动继续和新插话都不能沿用旧授权', t => {
  const { store, id } = session(t);
  store.append(id, { kind: 'user', text: '执行操作', source: 'user-confirmed' });
  assert.equal(retry(store, id).source, 'user-confirmed');
  store.append(id, { kind: 'user', text: '继续', retryAfterError: true });
  const manual = store.recoveryInput(id, '继续')!;
  assert.equal(manual.source, undefined);
  assert.ok(manual.text.endsWith('执行操作'));
  assert.equal(retry(store, id).source, undefined);
  store.append(id, { kind: 'user', text: '只检查结果', now: true });
  const r = retry(store, id);
  assert.equal(r.source, undefined);
  assert.ok(r.text.endsWith('只检查结果'));
});

test('普通继续、后台任务提醒和没有原指令的重试不改写', t => {
  const { store, id } = session(t);
  assert.equal(retry(store, id), undefined);
  store.append(id, { kind: 'user', text: '继续' });
  assert.equal(store.recoveryInput(id, '继续'), undefined);
  store.append(id, { kind: 'user', text: '检查后台任务', source: 'auto-resume' });
  assert.equal(store.recoveryInput(id, '检查后台任务', 'auto-resume'), undefined);
});
