import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CODEX_REPORT_SCHEMA, finalRemember } from './codexrun';

test('Codex 结论里的 remember 变成要记进规矩的事件', () => {
  const out = JSON.stringify({ status: 'done', message: '好了', remember: [{ text: '以后 wf 相关改动只跑轻量测试', scope: 'project' }, { text: '所有项目先说结论', scope: 'global' }, { text: ' ', scope: 'project' }] });
  assert.deepEqual(finalRemember(out), [
    { kind: 'remember', text: '以后 wf 相关改动只跑轻量测试' },
    { kind: 'remember', text: '所有项目先说结论', scope: 'global' },
  ]);
  assert.deepEqual(finalRemember('{"status":"done","message":"x"}'), []);
  assert.deepEqual(finalRemember('不是 JSON'), []);
});

test('严格模式：remember 在 required 里', () => {
  assert.ok((CODEX_REPORT_SCHEMA.required as readonly string[]).includes('remember'));
  assert.ok('remember' in CODEX_REPORT_SCHEMA.properties);
});
