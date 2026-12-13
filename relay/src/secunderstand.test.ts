// 秘书怎么理解用户的话（secunderstand.ts）+ 用户纠正过的初始秘书规则（lessonmigrate.ts 的 SECRETARY_SEEDS）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSecretaryPrompt, type SecretaryPromptInput } from './secretary';
import { LESSONS, LessonStore, SECRETARY_SCOPE, projectScope as P } from './lessons';
import { SECRETARY_SEEDS, migrateLessons, seedSecretaryRules } from './lessonmigrate';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'secunderstand-'));
const base = (trigger: SecretaryPromptInput['trigger']): SecretaryPromptInput => ({
  trigger, now: 1_800_000_000_000, tz: 'Asia/Shanghai', nonce: 'n', chat: [], userAfter: 0, memory: '', tasks: [], workersOf: () => 0,
  looseWaiting: [], projects: [], machines: [], notes: [], inbox: [], brainTools: true,
});

test('用户轮带“理解用户的话”：复述范围、范围词不窄化、指代先查记录、偏好主动照办、纠正要记', () => {
  const s = buildSecretaryPrompt(base('user'));
  assert.match(s, /## 理解用户的话/);
  assert.match(s, /我理解为/);
  assert.match(s, /所有 \/ 统一 \/ 全部/);
  assert.match(s, /不能凭事项名对号入座/);
  assert.match(s, /用 relay_to_task 让它直接接着做/);
  assert.match(s, /record_lesson 记下以后怎么理解/);
});

test('后台协调轮、汇报轮不带这一节', () => {
  assert.doesNotMatch(buildSecretaryPrompt(base('relay')), /理解用户的话/);
  assert.doesNotMatch(buildSecretaryPrompt({ ...base('report'), report: '## 这次要汇报的事项\n（没有）' }), /理解用户的话/);
});

test('初始秘书规则：每条不超长，彼此不会被当成同一条合并', () => {
  const s = new LessonStore(tmp());
  s.add('acc', P('errand'), 'errand', { rule: '项目规则', by: 'lead' });
  assert.equal(seedSecretaryRules(s, 'acc'), 0, '只有 errand、没和 Remote Claude 关联的不算我们的账号');
  s.link('acc', { key: P('Remote Claude'), name: 'Remote Claude' }, { key: P('errand'), name: 'errand' });
  assert.equal(seedSecretaryRules(s, 'acc'), SECRETARY_SEEDS.length);
  const rules = s.scope('acc', SECRETARY_SCOPE)!.rules;
  assert.equal(rules.length, SECRETARY_SEEDS.length);
  for (const r of SECRETARY_SEEDS) assert.ok(r.rule.length <= LESSONS.ruleMax, r.rule);
  assert.ok(rules.every((r) => r.by === 'user' && r.hits === 1));
});

test('初始秘书规则：只加进我们自己的账号（errand 和 Remote Claude 关联的）；重复跑不加计数；用户删过 / 改写过的不再加回来', () => {
  const s = new LessonStore(tmp());
  s.add('other', P('Game'), 'Game', { rule: '项目规则', by: 'lead' });
  s.add('acc', P('Remote Claude'), 'Remote Claude', { rule: '台式机的规则', by: 'lead' });
  s.add('acc', P('errand'), 'errand', { rule: 'mac 上的规则', by: 'lead' });
  migrateLessons(s, ['acc', 'other']);
  assert.equal(s.scope('other', SECRETARY_SCOPE), undefined);
  const first = s.scope('acc', SECRETARY_SCOPE)!.rules.map((r) => `${r.id}:${r.hits}`);
  assert.equal(first.length, SECRETARY_SEEDS.length);
  migrateLessons(s, ['acc']);
  assert.deepEqual(s.scope('acc', SECRETARY_SCOPE)!.rules.map((r) => `${r.id}:${r.hits}`), first);
  // 删一条、改写一条：重启后都不回来 / 不重复
  const [a, b] = s.scope('acc', SECRETARY_SCOPE)!.rules;
  s.removeById('acc', a.id);
  s.update('acc', b.id, { rule: b.rule.replace('不窄化成其中一处', '不要只理解成其中一处') });
  const s2 = new LessonStore((s as unknown as { dir: string }).dir.replace(/[\\/]lessons$/, ''));
  migrateLessons(s2, ['acc']);
  assert.equal(s2.scope('acc', SECRETARY_SCOPE)!.rules.length, SECRETARY_SEEDS.length - 1);
});
