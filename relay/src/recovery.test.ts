import { needsSlim, slimSummary } from './slim';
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

test('仅同一原生线程的已完成轮可省，完整恢复包仍保留', t => {
  const {store, id} = session(t);
  store.append(id, {kind:'user', text:'过去要求'});
  store.append(id, {kind:'init', claudeSessionId:'one'});
  store.append(id, {kind:'result', ok:true, summary:'上轮完成'});
  store.append(id, {kind:'user', text:'本轮原话'});
  store.append(id, {kind:'text', text:'正在验证'});
  const r = retry(store, id);
  assert.match(r.text, /过去要求/);
  assert.doesNotMatch(r.resumeText!, /过去要求/);
  assert.match(r.resumeText!, /本轮原话/);
  assert.match(r.resumeText!, /正在验证/);
  store.append(id, {kind:'init', claudeSessionId:'two'});
  assert.equal(retry(store, id).resumeText, undefined);
});

test('大窗口低水位只在安全轮界交接，原生压缩或新线程生效后不重复', t => {
  const { store, id } = session(t);
  const s = store.sessions.get(id)!;
  const context = (tokens: number) => store.append(id, { kind: 'context', tokens, max: 1048576, percent: Math.round(tokens / 10485.76) });
  store.append(id, { kind: 'user', text: '只按定稿做一页' });
  store.append(id, { kind: 'init', claudeSessionId: 'old' });
  store.append(id, { kind: 'status', state: 'running' });
  context(410000);
  assert.ok(!needsSlim(s));
  for (let i = 0; i < 300; i++) store.append(id, { kind: 'tool_result', id: String(i), ok: true, output: '不带原始输出' });
  store.append(id, { kind: 'deliver', items: [{ kind: 'image', name: 'slides/1.png' }] });
  store.append(id, { kind: 'report', status: 'needs_decision', text: '下一页怎么排', tests: '已核对' });
  store.append(id, { kind: 'result', ok: true, summary: '下一页怎么排' });
  store.append(id, { kind: 'status', state: 'idle' });
  store.append(id, { kind: 'user', text: '当前消息' });
  assert.ok(needsSlim(s));
  const summary = (goal: string) => slimSummary({ goal }, s, store.after(id, 0));
  assert.match(summary('晋升 PPT')!, /晋升 PPT.*只按定稿做一页.*下一页怎么排.*已核对.*slides\/1.png/);
  assert.doesNotMatch(summary('晋升 PPT')!, /当前消息|不带原始输出/);
  assert.equal(summary('长'.repeat(40000)), undefined);
  store.append(id, { kind: 'compression', before: 410000, after: 40000 });
  assert.ok(!needsSlim(s));
  context(134999); assert.ok(!needsSlim(s));
  context(135000); assert.ok(needsSlim(s));
  store.append(id, { kind: 'init', claudeSessionId: 'new' });
  assert.ok(!needsSlim(s));
});
