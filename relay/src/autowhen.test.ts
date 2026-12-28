// npx tsx --test src/autowhen.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AUTO_NOW_GAP_MS, AUTO_WHEN_DEFAULT, AUTO_WHEN_RULE, AutoWhenStore, autoNowWait, autoWhenNote, parseAutoWhen } from './autowhen';
import { addLines } from './awendefaults';
import { escalatedText } from './restartnow';

test('设置：默认值、改了存盘、重新加载还在', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autowhen-'));
  const a = new AutoWhenStore(dir);
  assert.equal(a.get('acc'), AUTO_WHEN_DEFAULT);
  assert.equal(a.batch('acc'), 90);
  a.setBatch('acc', 0);
  assert.equal(new AutoWhenStore(dir).batch('acc'), 0);
  assert.equal(a.batch('other'), 90);
  assert.throws(() => a.setBatch('acc', 301));
  a.set('acc', 'idle');
  assert.equal(new AutoWhenStore(dir).get('acc'), 'idle');
  assert.equal(new AutoWhenStore(dir).get('other'), AUTO_WHEN_DEFAULT);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('参数校验和给 Awen 看的话', () => {
  assert.equal(parseAutoWhen('now'), 'now');
  assert.equal(parseAutoWhen('立即'), undefined);
  assert.match(autoWhenNote('idle'), /idle/);
  assert.match(autoWhenNote('off'), /不自动更新/);
});

test('立即重启的自动更新：两次之间至少隔一段（防失控），等空闲的不限', () => {
  const now = 10 * AUTO_NOW_GAP_MS;
  assert.equal(autoNowWait('now', undefined, now), false);
  assert.equal(autoNowWait('now', now - 60_000, now), true);
  assert.equal(autoNowWait('now', now - AUTO_NOW_GAP_MS, now), false);
  assert.equal(autoNowWait('idle', now - 60_000, now), false);
});

test('默认条目：规矩里已经有同一句的不再加', () => {
  const doc = '# 通用\n- 更新或重启电脑端不用等空闲，直接做。\n';
  assert.equal(addLines(doc, [AUTO_WHEN_RULE]), doc);
  assert.ok(addLines('# 通用\n- 别的\n', [AUTO_WHEN_RULE]).includes(AUTO_WHEN_RULE));
});

test('改成立即时结果如实说：新版先拉最新再重启，旧版说清可能还落后', () => {
  assert.match(escalatedText('MacBook Pro', 'self_update', true), /先再拉一次最新代码，拉好再重启/);
  assert.match(escalatedText('MacBook Pro', 'self_update', false), /之前拉下来的代码.*还会落后/);
});
